/**
 * Custom production server — replaces the default `react-router-serve`
 * CLI so we can drop one tiny middleware in front: silent 404s for
 * known-noise requests.
 *
 * Why this exists:
 *   The default server logs every "No routes matched" stack trace to
 *   stderr. Two patterns drown the real errors in noise:
 *     1. Security scanners hammering /.env, /.env.backup, /wp-admin, etc.
 *     2. Browsers that cached a pre-deploy index.html and request the
 *        previous build's hashed JS/CSS chunks (which no longer exist).
 *   Neither is actionable. Both should 404 without writing to error.log.
 *
 * Everything else mirrors @react-router/serve's CLI: compression, morgan
 * access logs, the same three static layers (immutable assets, public
 * path passthrough, /public/* short-cache), and createRequestHandler
 * from @react-router/express.
 *
 * IMPORTANT — NODE_ENV ordering:
 *   ESM hoists static imports above any executable code, so React /
 *   React Router would observe NODE_ENV=undefined at load time and
 *   ship dev builds with broken internals (dispatcher.getOwner is not
 *   a function, etc.). We fix this with **dynamic imports** below —
 *   the assignment runs first, then we import everything else.
 *   PM2's ecosystem.config.cjs also sets NODE_ENV=production in the
 *   env block; this guard is belt-and-suspenders for anyone who runs
 *   `node ./server.js` directly.
 */

// MUST come before any other imports — see header comment.
process.env.NODE_ENV = process.env.NODE_ENV ?? "production";

const path = await import("node:path");
const url = await import("node:url");
const crypto = await import("node:crypto");
const { AsyncLocalStorage } = await import("node:async_hooks");
const { default: compression } = await import("compression");
const { default: express } = await import("express");
const { default: morgan } = await import("morgan");
const { default: sourceMapSupport } = await import("source-map-support");
const { createRequestHandler } = await import("@react-router/express");

sourceMapSupport.install();

// ────────────────────────────────────────────────────────────────────
// Request-ID propagation
//
// The bundled app code reads requestId via app/utils/requestContext.server.ts
// which looks at globalThis.__requestALS. We own the storage here so it
// stays a single instance shared with the bundle (no double-allocation).
// ────────────────────────────────────────────────────────────────────
globalThis.__requestALS = new AsyncLocalStorage();

const port = Number(process.env.PORT) || 3000;
const buildPath = path.default.resolve("./build/server/index.js");
const buildModule = await import(url.default.pathToFileURL(buildPath).href);
const build = buildModule;

const app = express();

// ────────────────────────────────────────────────────────────────────
// Quiet-404 filter — runs before EVERY other middleware so noise
// requests don't waste compression or routing work either.
// ────────────────────────────────────────────────────────────────────

/**
 * Pathname patterns we silently 404. Add new entries here when log
 * noise spikes from a new bot family or a new stale-chunk pattern.
 */
const QUIET_404_PATTERNS = [
    // Secret-file scanners
    /^\/\.env(\.|$)/i,
    /^\/\.git(\/|$)/i,
    /^\/\.aws(\/|$)/i,
    /^\/\.ssh(\/|$)/i,
    /^\/\.htpasswd$/i,
    /^\/\.htaccess$/i,
    // IDE / deploy-tool config probes (VS Code SFTP plugin, etc.)
    /^\/\.vscode(\/|$)/i,
    /^\/\.idea(\/|$)/i,
    /^\/\.vite(\/|$)/i,
    /^\/sftp-config\.json$/i,
    /^\/\.ftpconfig$/i,
    // WordPress / phpMyAdmin probes
    /^\/wp-(admin|content|includes|login)/i,
    /^\/xmlrpc\.php$/i,
    /^\/phpmyadmin/i,
    /^\/pma\//i,
    /^\/administrator\//i,
    // Stale hashed assets from previous deploys. The asset name pattern
    // is `<name>-<8+ alnum hash>.<ext>`; when the hash changes after a
    // deploy, old clients still request the previous one for a while.
    // The static middleware further down handles current assets; this
    // pattern only fires when the file genuinely no longer exists, so
    // we 404 silently instead of letting React Router log the miss.
    /^\/assets\/.*-[A-Za-z0-9_-]{6,}\.(js|css|map)$/,
];

function isQuietNoise(pathname) {
    return QUIET_404_PATTERNS.some((re) => re.test(pathname));
}

// ────────────────────────────────────────────────────────────────────
// Everything below mirrors @react-router/serve's default setup.
// The quiet-404 filter lives AFTER the static layers so existing
// asset files (current build hashes) get served normally — it only
// catches genuine misses (bot probes + stale chunks from prior deploys).
// ────────────────────────────────────────────────────────────────────

app.disable("x-powered-by");
app.use(compression());

// Request-ID middleware: generate (or honour upstream) X-Request-ID and
// run the rest of the request inside AsyncLocalStorage so any logger
// call from the bundle can pick it up via getRequestId(). Echo on the
// response so clients/Cloudflare can correlate when reporting issues.
app.use((req, res, next) => {
    const incoming = req.headers["x-request-id"];
    const requestId =
        typeof incoming === "string" && incoming.length > 0 && incoming.length <= 128
            ? incoming
            : crypto.randomUUID();
    res.set("X-Request-ID", requestId);
    globalThis.__requestALS.run({ requestId }, next);
});

// The bundled `mime@1.6.0` (via send/express.static) has no entry for AVIF, so
// it falls back to application/octet-stream — wrong for the /uploads, /brand,
// /generalpics responsive variants (and the preloaded LCP hero). Vite copies
// public/ INTO build/client, so the build-dir layer below serves those files —
// the helper must run on EVERY static layer, not just the public one.
const setStaticTypes = (res, filePath) => {
    if (filePath.endsWith(".avif")) res.setHeader("Content-Type", "image/avif");
};

// Three static layers — same ordering and options as @react-router/serve.
// build.publicPath defaults to "/", build.assetsBuildDirectory points at
// `build/client` after a production build.
app.use(
    path.default.posix.join(build.publicPath, "assets"),
    express.static(path.default.join(build.assetsBuildDirectory, "assets"), {
        immutable: true,
        maxAge: "1y",
        setHeaders: setStaticTypes,
    }),
);
app.use(
    build.publicPath,
    express.static(build.assetsBuildDirectory, { setHeaders: setStaticTypes }),
);
app.use(express.static("public", { maxAge: "1h", setHeaders: setStaticTypes }));

// A srcset lists every width (-400w … -1600w). Photos uploaded before the
// upload code wrote all of them lack the wider files, and <picture> does not
// fall back after a 404 — so answer a missing /uploads variant with the master
// of the same photo instead of a broken image.
const uploadsRoot = path.default.resolve("public", "uploads");
app.get(/^\/uploads\/(.+)-(?:400|800|1200|1600|2400)w\.(webp|avif)$/, (req, res, next) => {
    const master = path.default.resolve(uploadsRoot, `${req.params[0]}.${req.params[1]}`);
    if (!master.startsWith(uploadsRoot + path.default.sep)) return next();
    if (master.endsWith(".avif")) res.type("image/avif");
    res.sendFile(master, { maxAge: "1h" }, (err) => {
        if (err) next();
    });
});

// Quiet-404 filter — runs AFTER static so we only catch real misses:
// bot probes (/.env, /wp-admin, etc.) and stale chunk requests from
// pre-deploy browser caches. Current build hashes are served by the
// static middleware above and never reach this filter.
app.use((req, res, next) => {
    if (isQuietNoise(req.path)) {
        // Short TTL on the 404 so a future deploy that brings the asset
        // path back into use isn't poisoned by a multi-hour edge cache.
        // 60 seconds is enough to absorb tight bot-scan loops without
        // making recovery from an accidental match (like the one we just
        // hit) require a Cloudflare purge.
        res.set("Cache-Control", "public, max-age=60");
        res.status(404).end();
        return;
    }
    next();
});

// Morgan must come AFTER quiet-404 so its `skip` doesn't try to log
// noise requests we already silenced. We append `:requestId` to the
// standard `tiny` format so access lines look like:
//   GET /shop/sport 200 - 12.345 ms 8c3a1d04-...
// matching the requestId stamped on every pino log line from the bundle.
morgan.token("requestId", (_req, res) => res.getHeader("X-Request-ID"));
app.use(
    morgan(":method :url :status :res[content-length] - :response-time ms :requestId", {
        skip: (req) => isQuietNoise(req.path),
    }),
);

app.all(
    "*",
    createRequestHandler({
        build,
        mode: process.env.NODE_ENV,
    }),
);

const server = app.listen(port, () => {
    console.log(`[mindbody] http://localhost:${port}`);
});

for (const signal of ["SIGTERM", "SIGINT"]) {
    process.once(signal, () => server.close((err) => err && console.error(err)));
}
