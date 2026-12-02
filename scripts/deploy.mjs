#!/usr/bin/env node
/**
 * One-command deploy:  npm run deploy:coolify
 *
 *   1. refuses to run with uncommitted tracked changes or when HEAD is not
 *      pushed to origin/main (Coolify builds the git commit, not the working
 *      tree — a deploy of an unpushed commit would silently ship old code);
 *   2. asks Coolify to deploy and polls until it finishes;
 *   3. smoke-checks the live site.
 *
 * Reads COOLIFY_URL / COOLIFY_APP_UUID / COOLIFY_TOKEN from the environment
 * or from .env in the repo root (parsed here, never `source`d — the token
 * contains a `|`). Nothing is printed except status lines.
 */
import { execSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sh = (c) => execSync(c, { cwd: root, encoding: "utf8" }).trim();

function readEnv() {
    const env = { ...process.env };
    for (const f of [path.join(root, ".env")]) {
        if (!existsSync(f)) continue;
        for (const line of readFileSync(f, "utf8").split(/\r?\n/)) {
            const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
            if (m && env[m[1]] === undefined) env[m[1]] = m[2].replace(/^["']|["']$/g, "");
        }
    }
    return env;
}

const env = readEnv();
const { COOLIFY_URL, COOLIFY_APP_UUID, COOLIFY_TOKEN } = env;
const SITE = env.DEPLOY_SITE_URL || "https://mindbody-sportwear.com";
if (!COOLIFY_URL || !COOLIFY_APP_UUID || !COOLIFY_TOKEN) {
    console.error("Missing COOLIFY_URL / COOLIFY_APP_UUID / COOLIFY_TOKEN (set them in .env).");
    process.exit(1);
}
const auth = { Authorization: `Bearer ${COOLIFY_TOKEN}` };

// 1. guard: what Coolify will build must be what you think it is
const dirty = sh("git status --porcelain --untracked-files=no");
if (dirty) {
    console.error("Uncommitted tracked changes — commit them first:\n" + dirty);
    process.exit(1);
}
sh("git fetch -q origin main");
const head = sh("git rev-parse HEAD");
const remote = sh("git rev-parse origin/main");
if (head !== remote) {
    console.error(
        `HEAD (${head.slice(0, 7)}) is not origin/main (${remote.slice(0, 7)}). ` +
            "Push to main first (git push origin HEAD:main), then re-run.",
    );
    process.exit(1);
}

// 2. deploy + poll
const started = Date.now();
const res = await fetch(`${COOLIFY_URL}/api/v1/deploy?uuid=${COOLIFY_APP_UUID}`, {
    method: "POST",
    headers: auth,
});
const body = await res.json().catch(() => ({}));
const uuid = body?.deployments?.[0]?.deployment_uuid;
if (!res.ok || !uuid) {
    console.error("Coolify refused the deploy:", res.status, JSON.stringify(body).slice(0, 200));
    process.exit(1);
}
console.log(`Deploy ${uuid} queued for ${head.slice(0, 7)}`);

let status = "";
for (let i = 0; i < 120; i++) {
    await new Promise((r) => setTimeout(r, 15000));
    const d = await fetch(`${COOLIFY_URL}/api/v1/deployments/${uuid}`, { headers: auth })
        .then((r) => r.json())
        .catch(() => ({}));
    if (d.status && d.status !== status) {
        status = d.status;
        console.log(`${Math.round((Date.now() - started) / 1000)}s  ${status}`);
    }
    if (/finished|failed|cancelled/.test(status)) break;
}
if (!/finished/.test(status)) {
    console.error(`Deploy did not finish cleanly (status: ${status || "unknown"}).`);
    process.exit(1);
}

// 3. smoke check the live site
const home = await fetch(SITE + "/", { redirect: "follow" });
const html = await home.text();
const css = [...html.matchAll(/href="([^"]+\.css)"/g)].length;
if (!home.ok || !html.includes("</html>") || css === 0) {
    console.error(`Smoke check FAILED: / → ${home.status}, css links: ${css}`);
    process.exit(1);
}
console.log(
    `Live: ${SITE}/ → ${home.status}, ${css} stylesheet(s). Done in ${Math.round((Date.now() - started) / 1000)}s.`,
);
