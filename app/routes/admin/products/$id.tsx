import { type LoaderFunctionArgs, type ActionFunctionArgs } from "react-router";
import {
    useLoaderData,
    useFetcher,
    useNavigate,
    useLocation,
    useBlocker,
    Link,
    isRouteErrorResponse,
} from "react-router";
import { useState, useEffect, useMemo, useRef } from "react";
import { prisma } from "../../../db.server";
import { requireAdmin } from "../../../utils/admin-guard.server";
import { parseAndMergeFilterConfig } from "../../../utils/filters";
import {
    ALLOWED_CATEGORY_SLUGS,
    isValidSubcategory,
    slugToLabel,
} from "../../../utils/categoryMap";
import {
    fabricsFor,
    sleevesFor,
    fabricLabel,
    sleeveLabel,
    SHOP_SLUGS,
} from "../../../utils/taxonomy";
import { useTaxonomy, useVocab } from "../../../utils/site-settings";
import { loadActiveTaxonomy } from "../../../utils/taxonomy-config.server";
import { slugify } from "../../../utils/slugify";
import { invKey, parseInvKey } from "../../../utils/variantKey";
import { DEFAULT_HEIGHTS, formatHeight, normalizeHeight } from "../../../utils/height";
import { ColorAdder } from "../../../components/admin/ColorAdder";
import type { ColorHit } from "../../../utils/color-search";
import { COLOR_LABELS, getColorHex, getColorLabel, isCustomColorCode } from "../../../utils/colors";
import { SHOP_PAGE_OPTIONS } from "../../../utils/shop-pages";
import { publishChecklist, publishBlockers } from "../../../utils/productQuality";
import { fetchTranslationsMap, saveTranslations } from "../../../utils/translations.server";
import productEditStyles from "../../../styles/admin-product-edit.css?url";

export function links() {
    return [{ rel: "stylesheet", href: productEditStyles }];
}

// --- Types ---
interface FilterConfigData {
    categories: Record<string, string>; // slug -> label
    colors: Record<string, string>; // slug -> label
    sizes: string[];
    heights?: string[];
}

interface ProductForm {
    name: string;
    description: string;
    // i18n — stored in Product.translations JSON ({"en":{...},"ru":{...}});
    // empty string = "no translation, show Ukrainian".
    nameEn: string;
    descriptionEn: string;
    nameRu: string;
    descriptionRu: string;
    price: string;
    comparePrice: string;
    sku: string;
    status: "active" | "draft" | "archived";
    stock: string; // Total stock (calculated or manual)
    category: string;
    fabric: string; // sport | cotton | "" — see taxonomy.ts
    sleeve: string; // long | short | sleeveless | velo | ""
    shopPageSlug: string;
    images: string[];
    colors: string[];
    sizes: string[];
    /** heights (зріст) this product is sold in; empty = no height step */
    heights: string[];
    inventory: Record<string, number>; // "color_size[_height]" -> quantity
    familyId: string;
    showInCatalog: boolean;
    /**
     * Per-image colour binding: imageUrl -> colour code ("" = shared/all
     * colours). The buyer-facing shape is the inverse — Product.colorImages
     * stores {color: [urls]} so the PDP can flip the gallery in O(1) — but
     * "what colour is THIS photo" is the natural mental model when tagging,
     * so the form keeps the per-image map and serialization inverts it.
     */
    imageColors: Record<string, string>;
}

const emptyForm: ProductForm = {
    name: "",
    description: "",
    nameEn: "",
    descriptionEn: "",
    nameRu: "",
    descriptionRu: "",
    price: "",
    comparePrice: "",
    sku: "",
    status: "draft",
    stock: "0",
    category: "",
    fabric: "",
    sleeve: "",
    shopPageSlug: SHOP_SLUGS[0], // Default — first real shop (yoga)
    images: [],
    colors: [],
    sizes: [],
    heights: [],
    inventory: {},
    familyId: "",
    showInCatalog: true,
    imageColors: {},
};

// Defensive JSON parser that preserves the fallback's type.
function parseJsonAdmin<T>(str: string | null | undefined, fallback: T): T {
    if (!str) return fallback;
    try {
        return JSON.parse(str) as T;
    } catch {
        return fallback;
    }
}

interface InventoryEntry {
    color?: string;
    size?: string;
    height?: string | null;
    stock: number;
}

// --- Loader ---
export async function loader({ params, request }: LoaderFunctionArgs) {
    // Defense-in-depth: guard the loader directly, not just via the parent _layout.
    const denied = await requireAdmin(request);
    if (denied) return denied;

    const isNew = params.id === "new" || !params.id;
    let product = null;
    const filterConfigs: Record<string, FilterConfigData> = {};
    let shopPages: { slug: string; title: string }[] = [];

    try {
        // 1. Fetch FilterConfigs
        const configResult = await prisma.filterConfig.findMany({
            select: { id: true, config: true },
        });
        for (const row of configResult) {
            filterConfigs[row.id] = parseAndMergeFilterConfig(row.config);
        }
        if (!filterConfigs["global"]) {
            filterConfigs["global"] = parseAndMergeFilterConfig(null);
        }

        // 2. Fetch ShopPages (with fallback to SHOP_PAGE_OPTIONS if ShopPage table is empty)
        const pagesResult = await prisma.shopPage.findMany({
            select: { slug: true, title: true },
        });
        const pageTitleBySlug = new Map(pagesResult.map((p) => [p.slug, p.title]));
        shopPages = SHOP_PAGE_OPTIONS.map((opt) => ({
            slug: opt.slug,
            title: pageTitleBySlug.get(opt.slug) || opt.title,
        }));

        // 3. Fetch Product if not new
        if (!isNew && params.id) {
            const p = await prisma.product.findUnique({ where: { id: params.id } });
            // translations live outside the generated client (raw SQL) — a
            // missing column / failed read degrades to empty fields.
            const trMap = await fetchTranslationsMap("Product", p ? [p.id] : []);
            const tr = p ? (trMap[p.id] ?? {}) : {};

            // colorImages — same raw-SQL pattern (column ships in migration
            // 20260612130000; until applied this read degrades to "no
            // per-colour photos"). DB stores {color:[urls]}, the form wants
            // {url:color} — invert here.
            const imageColors: Record<string, string> = {};
            if (p) {
                try {
                    const rows = await prisma.$queryRaw<Array<{ colorImages: string | null }>>`
                        SELECT "colorImages" FROM "Product" WHERE "id" = ${p.id} LIMIT 1
                    `;
                    const byColor = parseJsonAdmin<Record<string, string[]>>(
                        rows[0]?.colorImages,
                        {},
                    );
                    for (const [color, urls] of Object.entries(byColor)) {
                        if (!Array.isArray(urls)) continue;
                        for (const url of urls) {
                            if (typeof url === "string") imageColors[url] = color;
                        }
                    }
                } catch {
                    // pre-migration DB — leave the map empty
                }
            }
            if (p) {
                const inventoryList = parseJsonAdmin<InventoryEntry[]>(p.inventory, []);
                // Convert list back to map
                const inventoryMap: Record<string, number> = {};
                if (Array.isArray(inventoryList)) {
                    inventoryList.forEach((item) => {
                        inventoryMap[invKey(`${item.color}`, `${item.size}`, item.height)] =
                            item.stock;
                    });
                }

                // ProductForm requires non-null strings for several fields where
                // Prisma exposes them as `string | null`. Coerce here so the
                // contract is enforced at the boundary.
                const status: ProductForm["status"] =
                    p.status === "active" || p.status === "draft" || p.status === "archived"
                        ? p.status
                        : "draft";

                product = {
                    ...p,
                    name: p.name,
                    description: p.description ?? "",
                    nameEn: tr.en?.name ?? "",
                    descriptionEn: tr.en?.description ?? "",
                    nameRu: tr.ru?.name ?? "",
                    descriptionRu: tr.ru?.description ?? "",
                    sku: p.sku ?? "",
                    category: p.category ?? "",
                    fabric: p.fabric ?? "",
                    sleeve: p.sleeve ?? "",
                    shopPageSlug: p.shopPageSlug ?? "",
                    status,
                    price: String(p.price),
                    comparePrice: p.comparePrice ? String(p.comparePrice) : "",
                    stock: String(p.stock),
                    images: parseJsonAdmin<string[]>(p.images, []),
                    colors: parseJsonAdmin<string[]>(p.colors, []),
                    sizes: parseJsonAdmin<string[]>(p.sizes, []),
                    heights: parseJsonAdmin<string[]>(p.heights, []),
                    inventory: inventoryMap,
                    imageColors,
                    familyId: p.familyId ?? "",
                    showInCatalog: p.showInCatalog ?? true,
                };
            }

            let familySiblings: Array<{
                id: string;
                name: string;
                sku: string | null;
                colors: string | null;
                showInCatalog: boolean;
                status: string;
            }> = [];
            if (p?.familyId) {
                familySiblings = await prisma.product.findMany({
                    where: { familyId: p.familyId, id: { not: p.id } },
                    select: {
                        id: true,
                        name: true,
                        sku: true,
                        colors: true,
                        showInCatalog: true,
                        status: true,
                    },
                    orderBy: { sku: "asc" },
                });
            }
            return { product, filterConfigs, shopPages, isNew, familySiblings };
        }

        if (isNew) {
            const url = new URL(request.url);
            const copyFromId = url.searchParams.get("copyFrom");
            if (copyFromId) {
                const base = await prisma.product.findUnique({ where: { id: copyFromId } });
                if (base) {
                    const trMap = await fetchTranslationsMap("Product", [base.id]);
                    const tr = trMap[base.id] ?? {};
                    const baseFamily = base.familyId || slugify(base.name);
                    product = {
                        ...emptyForm,
                        name: base.name,
                        description: base.description ?? "",
                        nameEn: tr.en?.name ?? "",
                        descriptionEn: tr.en?.description ?? "",
                        nameRu: tr.ru?.name ?? "",
                        descriptionRu: tr.ru?.description ?? "",
                        category: base.category ?? "",
                        fabric: base.fabric ?? "",
                        sleeve: base.sleeve ?? "",
                        shopPageSlug: base.shopPageSlug ?? SHOP_SLUGS[0],
                        price: String(base.price),
                        comparePrice: base.comparePrice ? String(base.comparePrice) : "",
                        familyId: baseFamily,
                        showInCatalog: false,
                        status: "draft",
                        sizes: parseJsonAdmin<string[]>(base.sizes, []),
                        heights: parseJsonAdmin<string[]>(base.heights, []),
                    };
                    const familySiblings = await prisma.product.findMany({
                        where: { familyId: baseFamily },
                        select: {
                            id: true,
                            name: true,
                            sku: true,
                            colors: true,
                            showInCatalog: true,
                            status: true,
                        },
                        orderBy: { sku: "asc" },
                    });
                    return { product, filterConfigs, shopPages, isNew, familySiblings };
                }
            }
        }
    } catch (e) {
        console.error("Loader failed:", e);
    }

    // Don't silently render the blank "new" form for an existing id whose load
    // failed or returned nothing — saving that would overwrite the real product
    // with defaults. Surface a 404 (handled by the ErrorBoundary) instead.
    if (!isNew && !product) {
        throw new Response("Product not found", { status: 404 });
    }
    return { product, filterConfigs, shopPages, isNew, familySiblings: [] };
}

// --- Action ---
export async function action({ request, params }: ActionFunctionArgs) {
    const denied = await requireAdmin(request);
    if (denied) return denied;
    // Validate fabric/sleeve against the ACTIVE (admin-edited) taxonomy, not the
    // hardcoded default — a custom category's fabrics would otherwise be stripped.
    await loadActiveTaxonomy();
    try {
        const formData = await request.formData();
        const intent = formData.get("intent");

        if (intent === "save_product") {
            const isNew = params.id === "new" || !params.id;
            const id = isNew ? generateUUID() : (params.id as string);

            // --- Parse raw fields ---
            const name = ((formData.get("name") as string) || "").trim();
            const description = ((formData.get("description") as string) || "").trim() || null;
            const priceNum = Number(formData.get("price"));
            const comparePriceStr = ((formData.get("comparePrice") as string) || "").trim();
            const comparePriceNum = comparePriceStr ? Number(comparePriceStr) : NaN;
            const sku = ((formData.get("sku") as string) || "").trim() || null;
            const statusRaw = (formData.get("status") as string) || "draft";
            const category = (formData.get("category") as string) || null;
            const shopPageSlug = (formData.get("shopPageSlug") as string) || null;
            const familyId = ((formData.get("familyId") as string) || "").trim() || null;
            const showInCatalog = formData.get("showInCatalog") !== "false";

            // Arrays (defensive parse — never trust the client blob).
            const imagesArr = parseJsonAdmin<string[]>(formData.get("images") as string, []);
            const colorsArr = parseJsonAdmin<string[]>(formData.get("colors") as string, []);
            const sizesArr = parseJsonAdmin<string[]>(formData.get("sizes") as string, []);
            const heightsArr = parseJsonAdmin<string[]>(formData.get("heights") as string, []);
            const cleanImages = Array.isArray(imagesArr)
                ? imagesArr.filter((x) => typeof x === "string" && x.length > 0)
                : [];
            const cleanColors = Array.isArray(colorsArr)
                ? colorsArr.filter((x) => typeof x === "string")
                : [];
            const cleanHeights = (Array.isArray(heightsArr) ? heightsArr : [])
                .map((h) => (typeof h === "string" ? normalizeHeight(h) : null))
                .filter((h): h is string => !!h);
            const cleanSizes = Array.isArray(sizesArr)
                ? sizesArr.filter((x) => typeof x === "string")
                : [];

            // --- Validate: never let an admin save a broken/invisible product.
            // Each silent default the form used to apply (₴0 price, blank name,
            // no shop/category/images) produced a row that renders wrong or is
            // invisible on the storefront (loadShopData filters by shopPageSlug
            // + status='active'). Block the save with a clear message instead.
            const PRODUCT_STATUSES = ["active", "draft", "archived"];
            const problems: string[] = [];
            if (!name) problems.push("вкажіть назву");
            if (!Number.isFinite(priceNum) || priceNum <= 0)
                problems.push("ціна має бути більшою за 0");
            // Sanity ceiling — a mistyped price (an extra few zeros) would
            // otherwise save silently and wreck the cart total / JSON-LD.
            // ₴5M is far above any real activewear item.
            if (Number.isFinite(priceNum) && priceNum > 5_000_000)
                problems.push("ціна виглядає помилковою");
            if (Number.isFinite(comparePriceNum) && comparePriceNum > 5_000_000)
                problems.push("стара ціна виглядає помилковою");
            if (!shopPageSlug || !SHOP_SLUGS.includes(shopPageSlug))
                problems.push("оберіть розділ магазину");
            if (!category) problems.push("оберіть категорію");
            if (cleanImages.length === 0) problems.push("додайте хоча б одне зображення");
            if (cleanImages.length > 20) problems.push("забагато зображень (максимум 20)");

            // Category must be a known slug (no Cyrillic labels) AND valid for
            // the chosen shop — the (shop, category) pair gate the fabric/sleeve
            // logic below already applies, now enforced for the category too.
            if (category && !ALLOWED_CATEGORY_SLUGS.has(category)) {
                return {
                    error: `Невідома категорія "${category}". Оберіть значення зі списку — у БД зберігається slug (longsleeve, tops…), не український ярлик.`,
                };
            }
            if (category && shopPageSlug && !isValidSubcategory(shopPageSlug, category)) {
                problems.push("обрана категорія недоступна для цього розділу");
            }
            if (problems.length > 0) {
                return { error: `Не вдалося зберегти: ${problems.join(", ")}.` };
            }

            // SKU uniqueness — a duplicate article breaks order-line identity
            // and the inventory-movement journal (both key on SKU). Checked
            // only when an SKU is provided (it's optional).
            if (sku) {
                const dupe = await prisma.product.findFirst({
                    where: { sku, id: { not: id } },
                    select: { name: true },
                });
                if (dupe) {
                    return {
                        error: `Артикул (SKU) «${sku}» вже належить товару «${dupe.name}». Вкажіть унікальний.`,
                    };
                }
            }

            const status = PRODUCT_STATUSES.includes(statusRaw) ? statusRaw : "draft";
            const price = priceNum;
            // "Стара ціна" is only a real sale when strictly greater than price;
            // otherwise null so the storefront doesn't show a phantom discount.
            const comparePrice =
                Number.isFinite(comparePriceNum) && comparePriceNum > priceNum
                    ? comparePriceNum
                    : null;

            // Deeper taxonomy (Level 3/4). Only persist a value valid for the
            // chosen (shop, subcategory) per TAXONOMY; else null.
            const fabricRaw = (formData.get("fabric") as string) || "";
            const sleeveRaw = (formData.get("sleeve") as string) || "";
            const fabric =
                shopPageSlug &&
                category &&
                (fabricsFor(shopPageSlug, category) as string[]).includes(fabricRaw)
                    ? fabricRaw
                    : null;
            const sleeve =
                shopPageSlug &&
                category &&
                (sleevesFor(shopPageSlug, category) as string[]).includes(sleeveRaw)
                    ? sleeveRaw
                    : null;

            // --- Reconcile inventory with the submitted colors/sizes so a
            // deselected color/size can't leave an orphan variant. The PDP
            // rebuilds buyable colors/sizes from in-stock variants and ignores
            // Product.colors/sizes when any variant exists, so an orphan would
            // resurrect a "removed" option as buyable on the live store.
            const inventoryArr = parseJsonAdmin<InventoryEntry[]>(
                formData.get("inventory") as string,
                [],
            );
            const cleanInventory = (Array.isArray(inventoryArr) ? inventoryArr : []).filter(
                (v) =>
                    (!v.color || cleanColors.includes(v.color)) &&
                    (!v.size || cleanSizes.includes(v.size)) &&
                    // a row carries a height only while the product is sold in heights,
                    // and then every row must (otherwise it is an orphan of an old setup)
                    (cleanHeights.length > 0
                        ? !!v.height && cleanHeights.includes(v.height)
                        : !v.height),
            );
            const hasVariants = cleanInventory.length > 0;
            const variantStock = cleanInventory.reduce((n, v) => n + (Number(v.stock) || 0), 0);
            // Stock derives from variants when they exist (single source of
            // truth); otherwise the manual field (variant-less simple products).
            const stock = hasVariants
                ? variantStock
                : parseInt(formData.get("stock") as string) || 0;

            // Publication quality gate — a product can only go LIVE when it's
            // complete (stock, and fabric/sleeve when the category offers them).
            // Drafts/archived may be incomplete. Server is the source of truth;
            // the form mirrors this to disable the button + show a checklist.
            if (status === "active") {
                const blockers = publishBlockers({
                    price,
                    imagesCount: cleanImages.length,
                    category: category ?? "",
                    shopPageSlug: shopPageSlug ?? "",
                    stock,
                    fabric: fabric ?? "",
                    sleeve: sleeve ?? "",
                });
                if (blockers.length > 0) {
                    return {
                        error: `Не можна опублікувати: ${blockers.join(", ")}. Збережіть як чернетку або заповніть ці поля.`,
                    };
                }
            }

            // Re-serialize the cleaned arrays so the DB matches what we validated.
            const images = JSON.stringify(cleanImages);
            const colors = JSON.stringify(cleanColors);
            const sizes = JSON.stringify(cleanSizes);
            const heights = JSON.stringify(cleanHeights);
            const inventory = JSON.stringify(cleanInventory);

            // SEO slug — auto-generate from the name (preserve any existing one
            // via COALESCE in the UPSERT) so /p/<slug> and the sitemap work.
            const slug = await ensureUniqueSlug(name, id as string);

            try {
                // slug is assigned once and preserved across later edits (stable
                // SEO URL); a legacy/null slug gets the freshly generated value.
                const existing = await prisma.product.findUnique({
                    where: { id },
                    select: { slug: true },
                });
                const fields = {
                    name,
                    description,
                    price,
                    comparePrice,
                    sku,
                    status,
                    stock,
                    category,
                    shopPageSlug,
                    images,
                    colors,
                    sizes,
                    heights,
                    inventory,
                    fabric,
                    sleeve,
                    familyId,
                    showInCatalog,
                };
                await prisma.product.upsert({
                    where: { id },
                    create: { id, ...fields, slug },
                    update: { ...fields, slug: existing?.slug ?? slug },
                });

                // i18n: persist EN/RU name+description into the raw-SQL
                // translations column. Best-effort — a pre-migration DB (no
                // column yet) must not fail the whole save.
                try {
                    const trVal = (k: string) =>
                        ((formData.get(k) as string) || "").trim() || undefined;
                    await saveTranslations("Product", id, {
                        en: { name: trVal("nameEn"), description: trVal("descriptionEn") },
                        ru: { name: trVal("nameRu"), description: trVal("descriptionRu") },
                    });
                } catch (e) {
                    console.error("Product translations save failed (non-fatal):", e);
                }

                // Own colours created in the form: their names go into the global
                // filter config (merge only) so cards/cart/checkout can show them.
                try {
                    const wanted = parseJsonAdmin<Record<string, string>>(
                        formData.get("customColors") as string,
                        {},
                    );
                    const mine = Object.fromEntries(
                        Object.entries(wanted ?? {}).filter(([code]) => cleanColors.includes(code)),
                    );
                    const { addCustomColorsToGlobal } =
                        await import("../../../utils/customColors.server");
                    await addCustomColorsToGlobal(mine);
                } catch (e) {
                    console.error("Custom colour save failed (non-fatal):", e);
                }

                // Per-colour galleries — invert the form's {url: color} map to
                // the storefront's {color: [urls]} shape, keeping the images'
                // display order and dropping anything that references a
                // removed image/colour. Raw-SQL + best-effort: the column
                // ships in migration 20260612130000; a pre-migration DB must
                // not fail the whole product save.
                try {
                    const imageColorsMap = parseJsonAdmin<Record<string, string>>(
                        formData.get("imageColors") as string,
                        {},
                    );
                    const byColor: Record<string, string[]> = {};
                    for (const img of cleanImages) {
                        const color = imageColorsMap[img];
                        if (color && cleanColors.includes(color)) {
                            (byColor[color] ??= []).push(img);
                        }
                    }
                    const colorImagesJson = JSON.stringify(byColor);
                    await prisma.$executeRaw`
                        UPDATE "Product" SET "colorImages" = ${colorImagesJson} WHERE "id" = ${id}
                    `;
                } catch (e) {
                    console.error("Product colorImages save failed (non-fatal):", e);
                }

                // Back-in-stock emails: fire-and-forget so the admin save never
                // waits on Resend. No-op unless the product is live and the
                // subscribed size/colour now has stock.
                if (status === "active" && stock > 0) {
                    void import("../../../services/stockSubscription.server").then(
                        ({ notifyBackInStock }) => notifyBackInStock(id as string),
                    );
                }

                return { success: true };
            } catch (e) {
                console.error("Save failed:", e);
                return { error: "Не вдалося зберегти товар. Спробуйте ще раз." };
            } finally {
                // Invalidate caches so storefront shows fresh data
                const { invalidateAll } = await import("../../../utils/cache.server");
                invalidateAll();
            }
        }

        return null;
    } catch (e) {
        console.error("Action error:", e);
        // Don't leak raw error/stack to the client.
        return { error: "Сталася серверна помилка. Спробуйте ще раз." };
    }
}

// --- Photo upload (browser side) ---
type UploadResult = { imageUrl: string } | { error: string };

/** Upload one photo; retries once on a dropped connection or a 5xx (a deploy). */
async function uploadPhoto(file: File): Promise<UploadResult> {
    let lastError = "Не вдалося завантажити фото. Перевірте інтернет і спробуйте ще раз.";
    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            const fd = new FormData();
            fd.append("file", file);
            const res = await fetch("/admin/api/upload", {
                method: "POST",
                body: fd,
                signal: AbortSignal.timeout(180_000),
            });
            const data = (await res.json().catch(() => null)) as {
                imageUrl?: string;
                error?: string;
            } | null;
            if (res.ok && data?.imageUrl) return { imageUrl: data.imageUrl };
            if (data?.error) lastError = data.error;
            if (res.status < 500) return { error: lastError };
        } catch {
            // network error / timeout — retry once
        }
        await new Promise((r) => setTimeout(r, 1500));
    }
    return { error: lastError };
}

// --- Icons ---
const UploadIcon = () => (
    <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        width="24"
        height="24"
    >
        <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4" />
        <polyline points="17 8 12 3 7 8" />
        <line x1="12" y1="3" x2="12" y2="15" />
    </svg>
);

const TrashIcon = () => (
    <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        width="14"
        height="14"
    >
        <polyline points="3 6 5 6 21 6" />
        <path d="M19 6v14a2 2 0 01-2 2H7a2 2 0 01-2-2V6m3 0V4a2 2 0 012-2h4a2 2 0 012 2v2" />
    </svg>
);

const ArrowLeftIcon = () => (
    <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        width="20"
        height="20"
    >
        <line x1="19" y1="12" x2="5" y2="12" />
        <polyline points="12 19 5 12 12 5" />
    </svg>
);

// --- Custom UUID fallback ---
function generateUUID() {
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, function (c) {
        const r = (Math.random() * 16) | 0,
            v = c === "x" ? r : (r & 0x3) | 0x8;
        return v.toString(16);
    });
}

// Build a unique Product.slug from the (Cyrillic) name, transliterated to
// Latin, appending -2/-3… on collision. Excludes the product's own id so
// re-saving an existing product doesn't collide with itself.
async function ensureUniqueSlug(name: string, id: string): Promise<string> {
    const base = slugify(name) || "tovar";
    let candidate = base;
    for (let n = 2; n < 200; n++) {
        const clash = await prisma.product.findFirst({
            where: { slug: candidate, id: { not: id } },
            select: { id: true },
        });
        if (!clash) return candidate;
        candidate = `${base}-${n}`;
    }
    return `${base}-${id.slice(0, 8)}`;
}

// --- Error Boundary ---
// The owner is non-technical — never dump a raw message/stack (it leaks server
// paths and is meaningless to them). Show a calm, localized message + a way
// back. The full error is kept in console.error for triage, and the stack is
// only rendered in dev (gated by import.meta.env.DEV) so prod stays clean.
export function ErrorBoundary({ error }: { error: unknown }) {
    console.error("ErrorBoundary caught error in AdminProductEdit:", error);

    const is404 = isRouteErrorResponse(error) && error.status === 404;

    return (
        <div
            style={{
                minHeight: "100vh",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                padding: "24px",
                background: "var(--bg-page, #0f1115)",
                color: "#e2e8f0",
                fontFamily: "system-ui, sans-serif",
            }}
        >
            <div
                style={{
                    maxWidth: "440px",
                    textAlign: "center",
                    background: "var(--bg-card, #161b22)",
                    border: "1px solid rgba(255,255,255,0.08)",
                    borderRadius: "16px",
                    padding: "40px 32px",
                }}
            >
                <h1 style={{ fontSize: "22px", margin: "0 0 12px" }}>
                    {is404 ? "Товар не знайдено" : "Щось пішло не так"}
                </h1>
                <p style={{ color: "#94a3b8", fontSize: "14px", margin: "0 0 24px" }}>
                    {is404
                        ? "Можливо, товар було видалено або посилання застаріле."
                        : "Не вдалося завантажити сторінку редагування товару. Спробуйте ще раз або поверніться до списку."}
                </p>
                <Link
                    to="/admin/products"
                    style={{
                        display: "inline-block",
                        padding: "10px 20px",
                        borderRadius: "10px",
                        background: "var(--accent-primary, #5eead4)",
                        color: "#06231f",
                        fontWeight: 600,
                        textDecoration: "none",
                    }}
                >
                    До списку товарів
                </Link>
                {import.meta.env.DEV && error instanceof Error && error.stack && (
                    <pre
                        style={{
                            textAlign: "left",
                            background: "#1c1f26",
                            padding: "16px",
                            borderRadius: "8px",
                            overflowX: "auto",
                            marginTop: "24px",
                            color: "#f1f5f9",
                            fontSize: "12px",
                        }}
                    >
                        {error.stack}
                    </pre>
                )}
            </div>
        </div>
    );
}

// --- Component ---
/**
 * One route component serves /new and /:id. React keeps a component's state
 * when only its props/loader data change, so going from one product to
 * another (a sibling colour, "add another colour") kept the PREVIOUS
 * product's form and saving wrote it over the new one. Keying on the URL
 * gives each product its own form.
 */
export default function AdminProductRoute() {
    const location = useLocation();
    return <AdminProductEdit key={location.pathname + location.search} />;
}

function AdminProductEdit() {
    const {
        product,
        filterConfigs,
        shopPages,
        isNew,
        familySiblings = [],
    } = useLoaderData<typeof loader>();
    const fetcher = useFetcher();
    const navigate = useNavigate();
    // Active taxonomy (root loader → DB config) so admin-added categories +
    // their fabric/sleeve options appear here immediately.
    const taxonomy = useTaxonomy();
    // Editable fabric/sleeve labels (admin-renamed + custom codes).
    const vocab = useVocab();

    // Initial State
    const [formData, setFormData] = useState<ProductForm>(() => {
        if (product) {
            const status: "active" | "draft" | "archived" =
                product.status === "active" || product.status === "archived"
                    ? product.status
                    : "draft";
            return {
                ...product,
                status,
            };
        }
        return {
            ...emptyForm,
            shopPageSlug: shopPages[0]?.slug || SHOP_SLUGS[0],
        };
    });

    const filterConfig = filterConfigs[formData.shopPageSlug] || filterConfigs["global"];
    // Quantity for the "fill all variants" helper (replaces a window.prompt).
    const [fillQty, setFillQty] = useState("10");
    const productId =
        !isNew && product && "id" in product && typeof product.id === "string" ? product.id : null;

    // Photo upload queue (the upload handler is further down).
    const [uploadQueue, setUploadQueue] = useState<File[]>([]);
    const [uploadTotal, setUploadTotal] = useState(0);
    const uploadInFlight = useRef(false);
    const uploading = uploadQueue.length > 0;

    // --- Unsaved-changes guard --------------------------------------------
    // Warn before the operator navigates away (sidebar / back / swipe-back) and
    // silently loses edits. `stock` is excluded from the dirty check — it's
    // derived from the variant grid by an effect, so a freshly-loaded product
    // would otherwise read as dirty.
    // Capture the initial form once via state (not a ref — reading a ref during
    // render is unsafe); it never updates, so it's a stable baseline.
    const [initialSnapshot] = useState(formData);
    const isDirty = useMemo(
        () =>
            JSON.stringify({ ...formData, stock: "" }) !==
            JSON.stringify({ ...initialSnapshot, stock: "" }),
        [formData, initialSnapshot],
    );
    const blocker = useBlocker(
        ({ currentLocation, nextLocation }) =>
            (isDirty || uploading) &&
            !fetcher.data?.success &&
            currentLocation.pathname !== nextLocation.pathname,
    );
    useEffect(() => {
        if (blocker.state !== "blocked") return;
        if (window.confirm("Є незбережені зміни. Залишити сторінку без збереження?")) {
            blocker.proceed();
        } else {
            blocker.reset();
        }
    }, [blocker]);

    // Upload Handler — several photos can be picked at once; they go one by one
    // through plain fetch() to /admin/api/upload. A failed upload (dropped
    // connection, 502 during a deploy) becomes a message and the rest of the
    // form stays exactly as typed.
    const handleImageUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
        const files = Array.from(e.target.files ?? []);
        // Clear the input so the SAME files can be re-picked after an error.
        e.target.value = "";
        if (files.length === 0) return;
        // Client-side pre-checks mirror the server limits for instant feedback.
        const accepted: File[] = [];
        let heic = 0;
        let rejected = 0;
        for (const file of files) {
            const isImage =
                file.type.startsWith("image/") ||
                (!file.type && /\.(jpe?g|png|webp|avif|gif|tiff?)$/i.test(file.name));
            if (/\.(heic|heif)$/i.test(file.name) || /hei[cf]/i.test(file.type)) heic++;
            else if (!isImage || file.size > 15 * 1024 * 1024) rejected++;
            else accepted.push(file);
        }
        if (heic > 0) {
            void import("sonner").then(({ toast }) =>
                toast.error(
                    `HEIC з iPhone не підтримується (${heic} шт.). Камера → Формати → «Найбільш сумісний», або надішліть фото як JPG.`,
                ),
            );
        }
        if (rejected > 0) {
            void import("sonner").then(({ toast }) =>
                toast.error(`Пропущено ${rejected} файл(ів): не зображення або більше 15 МБ`),
            );
        }
        if (accepted.length > 0) {
            setUploadQueue((q) => [...q, ...accepted]);
            setUploadTotal((t) => t + accepted.length);
        }
    };
    useEffect(() => {
        const next = uploadQueue[0];
        if (!next) {
            if (uploadTotal) setUploadTotal(0);
            return;
        }
        if (uploadInFlight.current) return;
        uploadInFlight.current = true;
        void uploadPhoto(next).then(async (result) => {
            if ("imageUrl" in result) {
                const url = result.imageUrl;
                // De-duplicated: guards against strict-mode double-invoke.
                setFormData((prev) =>
                    prev.images.includes(url) ? prev : { ...prev, images: [...prev.images, url] },
                );
            } else {
                const { toast } = await import("sonner");
                toast.error(`${next.name}: ${result.error}`);
            }
            uploadInFlight.current = false;
            setUploadQueue((q) => q.slice(1));
        });
    }, [uploadQueue, uploadTotal]);
    const uploadDone = uploadTotal - uploadQueue.length;

    // Save Handler
    // Client-side mirror of the server's required-field gate, so the Save
    // button can disable and explain why instead of a round-trip that just
    // bounces an error back. The server re-validates regardless (source of truth).
    const priceNum = Number(formData.price);
    const missingFields: string[] = [];
    if (!formData.name.trim()) missingFields.push("назву");
    if (!Number.isFinite(priceNum) || priceNum <= 0) missingFields.push("ціну більше 0");
    if (!formData.shopPageSlug) missingFields.push("розділ");
    if (!formData.category) missingFields.push("категорію");
    if (formData.images.length === 0) missingFields.push("фото");

    // Publish-readiness: a product can be saved as a draft incomplete, but going
    // LIVE (active) requires the full checklist (mirrors the server gate).
    const publishChecks = publishChecklist({
        price: priceNum,
        imagesCount: formData.images.length,
        category: formData.category,
        shopPageSlug: formData.shopPageSlug,
        stock: Number(formData.stock) || 0,
        fabric: formData.fabric,
        sleeve: formData.sleeve,
    });
    const publishIssues = publishChecks.filter((c) => !c.ok).map((c) => c.label);
    const wantsActive = formData.status === "active";
    const canSave =
        !uploading && missingFields.length === 0 && (!wantsActive || publishIssues.length === 0);
    const saveBlockMessage = canSave
        ? undefined
        : uploading
          ? `Завантажуємо фото (${Math.min(uploadDone + 1, uploadTotal)} з ${uploadTotal}) — зачекайте, щоб не загубити їх`
          : missingFields.length > 0
            ? `Заповніть: ${missingFields.join(", ")}`
            : `Для публікації: ${publishIssues.join(", ").toLowerCase()}`;

    // Own colours made in this form ("#rrggbb" → name); saved with the product.
    const [customAdded, setCustomAdded] = useState<Record<string, string>>({});
    const [newHeight, setNewHeight] = useState("");
    const [heightInputError, setHeightInputError] = useState<string | null>(null);
    const addHeight = () => {
        const h = normalizeHeight(newHeight);
        if (!h) return setHeightInputError("Формат: 148-160 або 170");
        setFormData((p) => {
            if (p.heights.includes(h)) return p;
            // same rule as toggling the first height on: per-size stock cannot be carried over
            const inventory =
                p.heights.length === 0
                    ? Object.fromEntries(
                          Object.entries(p.inventory).filter(
                              ([key]) => parseInvKey(key, [h]).height !== null,
                          ),
                      )
                    : p.inventory;
            return { ...p, heights: [...p.heights, h], inventory };
        });
        setNewHeight("");
        setHeightInputError(null);
    };

    /** a colour chosen in «Додати колір»: a shop-palette colour is just switched on; any other
     *  becomes an own colour (its code is the hex) and its name is saved with the product. */
    const pickColor = (hit: ColorHit) => {
        if (!hit.palette) {
            setCustomAdded((p) => ({
                ...p,
                [hit.code]: p[hit.code] ?? filterConfig?.colors?.[hit.code] ?? hit.label,
            }));
        }
        setFormData((p) =>
            p.colors.includes(hit.code) ? p : { ...p, colors: [...p.colors, hit.code] },
        );
    };

    const handleSave = () => {
        if (!canSave) return;
        const data = new FormData();
        data.append("intent", "save_product");
        data.append("customColors", JSON.stringify(customAdded));

        // Append all simple fields
        Object.entries(formData).forEach(([key, value]) => {
            if (key === "inventory") {
                // Convert Map to List for storage. Keys are `${color}_${size}`
                // and colors/sizes may themselves contain "_" (e.g.
                // light_blue_M) — split on the FIRST underscore only.
                const inventoryList = Object.entries(value).map(([id, stock]) => {
                    const { color, size, height } = parseInvKey(id, formData.heights);
                    return height ? { color, size, height, stock } : { color, size, stock };
                });
                data.append(key, JSON.stringify(inventoryList));
            } else if (key === "imageColors") {
                // Plain object — String(value) would send "[object Object]".
                data.append(key, JSON.stringify(value));
            } else if (Array.isArray(value)) {
                data.append(key, JSON.stringify(value));
            } else {
                data.append(key, String(value));
            }
        });

        fetcher.submit(data, { method: "post" });
    };

    // Redirect on success or toast the error. sonner is imported lazily (the
    // codebase gotcha: a static import binds a different module instance and
    // toasts silently no-op).
    useEffect(() => {
        if (fetcher.data?.success) {
            void import("sonner").then(({ toast }) => toast.success("Товар збережено"));
            navigate("/admin/products");
        } else if (fetcher.data?.error) {
            void import("sonner").then(({ toast }) => toast.error(String(fetcher.data.error)));
        }
    }, [fetcher.data, navigate]);

    // Helpers
    const toggleArrayItem = (field: "colors" | "sizes" | "heights", item: string) => {
        setFormData((prev) => {
            const current = prev[field];
            const removing = current.includes(item);
            const newArray = removing ? current.filter((i) => i !== item) : [...current, item];
            // Prune any inventory variants that reference the removed value so a
            // deselected color/size can't leave an orphan row (which the PDP
            // would otherwise resurrect as a buyable option).
            let inventory = prev.inventory;
            if (removing) {
                inventory = Object.fromEntries(
                    Object.entries(prev.inventory).filter(([key]) => {
                        // `${color}_${size}[_${height}]` — colour is before the FIRST "_"
                        // so a colour/size containing "_" (light_blue_M) isn't corrupted.
                        const v = parseInvKey(key, prev.heights);
                        if (field === "colors") return v.color !== item;
                        if (field === "sizes") return v.size !== item;
                        return v.height !== item;
                    }),
                );
            } else if (field === "heights" && prev.heights.length === 0) {
                // The product starts being sold in heights: stock that was counted per
                // size alone cannot be assigned to a height, so it must be entered anew.
                inventory = Object.fromEntries(
                    Object.entries(prev.inventory).filter(
                        ([key]) => parseInvKey(key, [item]).height !== null,
                    ),
                );
            }
            return { ...prev, [field]: newArray, inventory };
        });
    };

    // Mirror total stock from the variant grid. Only when variants exist (so a
    // variant-less product keeps its manual stock), but with NO `> 0` guard so
    // zeroing every variant actually sets stock to 0 — "sold out" is reachable.
    const hasVariants = formData.colors.length > 0 && formData.sizes.length > 0;
    useEffect(() => {
        if (!hasVariants) return;
        const total = Object.values(formData.inventory).reduce((a, b) => a + b, 0);
        setFormData((p) => (String(total) === p.stock ? p : { ...p, stock: String(total) }));
    }, [formData.inventory, hasVariants]);

    const globalApplyStock = (qty: number) => {
        const newInventory = { ...formData.inventory };
        formData.colors.forEach((c) => {
            formData.sizes.forEach((s) => {
                if (formData.heights.length > 0) {
                    formData.heights.forEach((h) => {
                        newInventory[invKey(c, s, h)] = qty;
                    });
                } else {
                    newInventory[invKey(c, s)] = qty;
                }
            });
        });
        setFormData((p) => ({ ...p, inventory: newInventory }));
    };

    return (
        <div className="admin-wrapper">
            <div className="admin-container">
                {/* Header */}
                <div className="admin-header">
                    <div>
                        <Link to="/admin/products" className="admin-back-link">
                            <ArrowLeftIcon />
                            До списку товарів
                        </Link>
                        <h1 className="page-title">
                            {isNew ? "Новий товар" : formData.name || "Редагування"}
                        </h1>
                        <p className="page-subtitle">
                            {isNew
                                ? "Створіть ідеальний товар для вашого магазину"
                                : `SKU: ${formData.sku || "---"}`}
                        </p>
                        {productId && (
                            <Link
                                to={`/admin/inventory?productId=${productId}`}
                                style={{
                                    display: "inline-block",
                                    marginTop: "8px",
                                    fontSize: "13px",
                                    color: "var(--ad-primary)",
                                    textDecoration: "none",
                                }}
                            >
                                Історія складу →
                            </Link>
                        )}
                    </div>
                    <div style={{ textAlign: "right" }}>
                        <button
                            className="btn-save"
                            onClick={handleSave}
                            disabled={fetcher.state !== "idle" || !canSave}
                            title={saveBlockMessage}
                        >
                            {fetcher.state !== "idle" ? "Збереження..." : "Зберегти зміни"}
                        </button>
                        {saveBlockMessage && (
                            <p
                                style={{
                                    margin: "8px 0 0",
                                    fontSize: "12px",
                                    color: "#f59e0b",
                                }}
                            >
                                {saveBlockMessage}
                            </p>
                        )}
                    </div>
                </div>

                <div className="admin-layout-grid">
                    {/* Left Column: Main Info */}
                    <div style={{ display: "flex", flexDirection: "column", gap: "24px" }}>
                        <div className="ad-card">
                            <h3 className="ad-card-title">
                                <span
                                    className="ad-card-ico"
                                    style={{
                                        background: "rgba(94,234,212,0.14)",
                                        color: "#5eead4",
                                    }}
                                >
                                    <svg
                                        viewBox="0 0 24 24"
                                        fill="none"
                                        stroke="currentColor"
                                        strokeWidth="2"
                                    >
                                        <line x1="8" y1="6" x2="21" y2="6" />
                                        <line x1="8" y1="12" x2="21" y2="12" />
                                        <line x1="8" y1="18" x2="21" y2="18" />
                                        <line x1="3" y1="6" x2="3.01" y2="6" />
                                        <line x1="3" y1="12" x2="3.01" y2="12" />
                                        <line x1="3" y1="18" x2="3.01" y2="18" />
                                    </svg>
                                </span>
                                Загальна інформація
                            </h3>

                            <div className="ad-field-grid">
                                <div className="form-group" style={{ marginBottom: 0 }}>
                                    <label className="form-label">Розділ магазину</label>
                                    <select
                                        className="form-select"
                                        value={formData.shopPageSlug}
                                        onChange={(e) =>
                                            // Changing the shop invalidates the old
                                            // category/fabric/sleeve — reset them so the
                                            // visible state matches what will be saved.
                                            setFormData((p) => ({
                                                ...p,
                                                shopPageSlug: e.target.value,
                                                category: "",
                                                fabric: "",
                                                sleeve: "",
                                            }))
                                        }
                                    >
                                        {shopPages.map((page) => (
                                            <option key={page.slug} value={page.slug}>
                                                {page.title}
                                            </option>
                                        ))}
                                    </select>
                                </div>
                                <div className="form-group" style={{ marginBottom: 0 }}>
                                    <label className="form-label">Категорія</label>
                                    <select
                                        className="form-select"
                                        value={formData.category}
                                        onChange={(e) =>
                                            // Reset deeper taxonomy when the category changes.
                                            setFormData((p) => ({
                                                ...p,
                                                category: e.target.value,
                                                fabric: "",
                                                sleeve: "",
                                            }))
                                        }
                                    >
                                        <option value="">Оберіть категорію</option>
                                        {/* Options come from the taxonomy for the chosen
                                            shop (single source of truth) — never a
                                            cross-shop FilterConfig blob. */}
                                        {(() => {
                                            const subs = Object.entries(
                                                taxonomy[formData.shopPageSlug] ?? {},
                                            );
                                            const known = new Set(subs.map(([s]) => s));
                                            const opts = subs.map(([slug, def]) => (
                                                <option key={slug} value={slug}>
                                                    {def.label}
                                                </option>
                                            ));
                                            // Keep a saved legacy/orphan category visible so
                                            // the admin sees it and can re-file it.
                                            if (
                                                formData.category &&
                                                !known.has(formData.category)
                                            ) {
                                                opts.unshift(
                                                    <option
                                                        key={formData.category}
                                                        value={formData.category}
                                                    >
                                                        {slugToLabel(formData.category)} (поза
                                                        каталогом)
                                                    </option>,
                                                );
                                            }
                                            return opts;
                                        })()}
                                    </select>
                                </div>
                            </div>

                            {/* Deeper taxonomy: fabric (sport/cotton) + sleeve.
                                Shown only when the chosen category offers them
                                (see app/utils/taxonomy.ts). */}
                            {(() => {
                                const fabrics =
                                    taxonomy[formData.shopPageSlug]?.[formData.category]?.fabrics ??
                                    [];
                                const sleeves =
                                    taxonomy[formData.shopPageSlug]?.[formData.category]?.sleeves ??
                                    [];
                                if (!fabrics.length && !sleeves.length) return null;
                                return (
                                    <div className="ad-field-grid">
                                        {fabrics.length > 0 && (
                                            <div className="form-group" style={{ marginBottom: 0 }}>
                                                <label className="form-label">Тканина</label>
                                                <select
                                                    className="form-select"
                                                    value={formData.fabric}
                                                    onChange={(e) =>
                                                        setFormData((p) => ({
                                                            ...p,
                                                            fabric: e.target.value,
                                                        }))
                                                    }
                                                >
                                                    <option value="">—</option>
                                                    {fabrics.map((f) => (
                                                        <option key={f} value={f}>
                                                            {vocab.fabricLabels[f] ??
                                                                fabricLabel(f)}
                                                        </option>
                                                    ))}
                                                </select>
                                            </div>
                                        )}
                                        {sleeves.length > 0 && (
                                            <div className="form-group" style={{ marginBottom: 0 }}>
                                                <label className="form-label">Рукав</label>
                                                <select
                                                    className="form-select"
                                                    value={formData.sleeve}
                                                    onChange={(e) =>
                                                        setFormData((p) => ({
                                                            ...p,
                                                            sleeve: e.target.value,
                                                        }))
                                                    }
                                                >
                                                    <option value="">—</option>
                                                    {sleeves.map((s) => (
                                                        <option key={s} value={s}>
                                                            {vocab.sleeveLabels[s] ??
                                                                sleeveLabel(s)}
                                                        </option>
                                                    ))}
                                                </select>
                                            </div>
                                        )}
                                    </div>
                                );
                            })()}

                            <div className="form-group">
                                <label className="form-label">Назва товару</label>
                                <input
                                    type="text"
                                    className="form-input"
                                    placeholder="Напр. Спортивний топ Aura"
                                    value={formData.name}
                                    onChange={(e) =>
                                        setFormData((p) => ({ ...p, name: e.target.value }))
                                    }
                                    style={{ fontSize: "16px", fontWeight: 500 }}
                                />
                            </div>

                            <div className="form-group">
                                <label className="form-label">Опис</label>
                                <textarea
                                    className="form-textarea"
                                    placeholder="Детальний описи товару, склад, особливості..."
                                    value={formData.description}
                                    onChange={(e) =>
                                        setFormData((p) => ({ ...p, description: e.target.value }))
                                    }
                                />
                            </div>

                            {/* i18n: EN/RU варіанти. Порожнє поле = на сайті
                                показується українська версія. */}
                            <div className="form-group">
                                <label className="form-label">Назва (EN)</label>
                                <input
                                    type="text"
                                    className="form-input"
                                    placeholder="Product name in English"
                                    value={formData.nameEn}
                                    onChange={(e) =>
                                        setFormData((p) => ({ ...p, nameEn: e.target.value }))
                                    }
                                />
                            </div>
                            <div className="form-group">
                                <label className="form-label">Опис (EN)</label>
                                <textarea
                                    className="form-textarea"
                                    placeholder="Description in English"
                                    value={formData.descriptionEn}
                                    onChange={(e) =>
                                        setFormData((p) => ({
                                            ...p,
                                            descriptionEn: e.target.value,
                                        }))
                                    }
                                />
                            </div>
                            <div className="form-group">
                                <label className="form-label">Назва (RU)</label>
                                <input
                                    type="text"
                                    className="form-input"
                                    placeholder="Название на русском"
                                    value={formData.nameRu}
                                    onChange={(e) =>
                                        setFormData((p) => ({ ...p, nameRu: e.target.value }))
                                    }
                                />
                            </div>
                            <div className="form-group">
                                <label className="form-label">Опис (RU)</label>
                                <textarea
                                    className="form-textarea"
                                    placeholder="Описание на русском"
                                    value={formData.descriptionRu}
                                    onChange={(e) =>
                                        setFormData((p) => ({
                                            ...p,
                                            descriptionRu: e.target.value,
                                        }))
                                    }
                                />
                            </div>
                        </div>

                        <div className="ad-card">
                            <div
                                style={{
                                    display: "flex",
                                    justifyContent: "space-between",
                                    alignItems: "center",
                                    marginBottom: "24px",
                                    borderBottom: "1px solid var(--ad-border)",
                                    paddingBottom: "16px",
                                }}
                            >
                                <h3 className="ad-card-title" style={{ margin: 0 }}>
                                    <span
                                        className="ad-card-ico"
                                        style={{
                                            background: "rgba(167,139,250,0.16)",
                                            color: "#a78bfa",
                                        }}
                                    >
                                        <svg
                                            viewBox="0 0 24 24"
                                            fill="none"
                                            stroke="currentColor"
                                            strokeWidth="2"
                                        >
                                            <polygon points="12 2 2 7 12 12 22 7 12 2" />
                                            <polyline points="2 17 12 22 22 17" />
                                            <polyline points="2 12 12 17 22 12" />
                                        </svg>
                                    </span>
                                    Варіанти та Склад
                                </h3>
                                <div
                                    style={{
                                        fontSize: "13px",
                                        padding: "6px 12px",
                                        background: "rgba(255,255,255,0.05)",
                                        borderRadius: "100px",
                                        color: "var(--ad-primary)",
                                    }}
                                >
                                    Загальна кількість: <b>{formData.stock} шт.</b>
                                </div>
                            </div>

                            <div className="form-group">
                                <label className="form-label">Доступні кольори (оберіть всі)</label>
                                <div className="color-grid">
                                    {(() => {
                                        const paletteColors: Record<string, string> = {
                                            ...Object.fromEntries(
                                                Object.entries(COLOR_LABELS).filter(
                                                    ([k]) => k !== "grey",
                                                ),
                                            ),
                                            ...(filterConfig?.colors ?? {}),
                                            ...customAdded,
                                        };
                                        const known = new Set(Object.keys(paletteColors));
                                        // UNION saved colors that aren't in this
                                        // page's palette so an off-palette saved
                                        // value still renders a removable swatch
                                        // (otherwise it can't be unchecked).
                                        const extras = formData.colors.filter((c) => !known.has(c));
                                        const entries: Array<[string, string]> = [
                                            ...Object.entries(paletteColors).map(
                                                ([k, l]) => [k, String(l)] as [string, string],
                                            ),
                                            ...extras.map(
                                                (c) =>
                                                    [
                                                        c,
                                                        isCustomColorCode(c)
                                                            ? getColorLabel(c)
                                                            : `${getColorLabel(c)} (поза каталогом)`,
                                                    ] as [string, string],
                                            ),
                                        ];
                                        return entries.map(([key, label]) => (
                                            <div
                                                key={key}
                                                onClick={() => toggleArrayItem("colors", key)}
                                                className={`color-option ${formData.colors.includes(key) ? "active" : ""}`}
                                                style={{
                                                    background:
                                                        key === "other"
                                                            ? "linear-gradient(45deg, #eee, #999)"
                                                            : getColorHex(key),
                                                }}
                                                title={label}
                                            >
                                                {formData.colors.includes(key) && (
                                                    <div className="check-mark">✓</div>
                                                )}
                                            </div>
                                        ));
                                    })()}
                                </div>
                                <div style={{ marginTop: 12 }}>
                                    <ColorAdder onPick={pickColor} />
                                </div>
                                {formData.colors.some((c) => isCustomColorCode(c)) && (
                                    <div
                                        style={{
                                            display: "flex",
                                            flexWrap: "wrap",
                                            gap: 8,
                                            marginTop: 12,
                                        }}
                                    >
                                        {formData.colors
                                            .filter((c) => isCustomColorCode(c))
                                            .map((c) => (
                                                <span
                                                    key={c}
                                                    style={{
                                                        display: "inline-flex",
                                                        alignItems: "center",
                                                        gap: 8,
                                                        padding: "4px 8px 4px 6px",
                                                        borderRadius: 999,
                                                        border: "1px solid rgba(255,255,255,0.14)",
                                                    }}
                                                >
                                                    <span
                                                        style={{
                                                            width: 18,
                                                            height: 18,
                                                            borderRadius: "50%",
                                                            background: c,
                                                            border: "1px solid rgba(255,255,255,0.3)",
                                                        }}
                                                    />
                                                    <input
                                                        className="form-input"
                                                        aria-label={`Назва кольору ${c}`}
                                                        title="Назву можна змінити — її бачать покупці"
                                                        maxLength={40}
                                                        value={
                                                            customAdded[c] ??
                                                            filterConfig?.colors?.[c] ??
                                                            getColorLabel(c)
                                                        }
                                                        onChange={(e) =>
                                                            setCustomAdded((p) => ({
                                                                ...p,
                                                                [c]: e.target.value,
                                                            }))
                                                        }
                                                        style={{ width: 150, padding: "4px 8px" }}
                                                    />
                                                    <button
                                                        type="button"
                                                        aria-label="Прибрати колір з товару"
                                                        title="Прибрати з цього товару"
                                                        onClick={() => toggleArrayItem("colors", c)}
                                                        style={{
                                                            background: "none",
                                                            border: "none",
                                                            color: "#ef4444",
                                                            cursor: "pointer",
                                                            fontSize: 13,
                                                        }}
                                                    >
                                                        ✕
                                                    </button>
                                                </span>
                                            ))}
                                    </div>
                                )}
                            </div>

                            <div className="form-group">
                                <label className="form-label">Доступні розміри</label>
                                <div className="size-grid">
                                    {(() => {
                                        const paletteSizes = filterConfig?.sizes || [];
                                        const known = new Set(paletteSizes);
                                        // UNION saved sizes off this page's palette
                                        // so they stay visible and removable.
                                        const extras = formData.sizes.filter((s) => !known.has(s));
                                        return [...paletteSizes, ...extras].map((size: string) => (
                                            <div
                                                key={size}
                                                onClick={() => toggleArrayItem("sizes", size)}
                                                className={`size-option ${formData.sizes.includes(size) ? "active" : ""}`}
                                                title={
                                                    known.has(size)
                                                        ? undefined
                                                        : `${size} (поза каталогом)`
                                                }
                                            >
                                                {size}
                                            </div>
                                        ));
                                    })()}
                                </div>
                            </div>

                            <div className="form-group">
                                <label className="form-label">
                                    Доступний зріст (якщо один розмір — на різний зріст)
                                </label>
                                <div className="size-grid">
                                    {(() => {
                                        const palette = filterConfig?.heights ?? DEFAULT_HEIGHTS;
                                        const known = new Set(palette);
                                        const extras = formData.heights.filter(
                                            (h) => !known.has(h),
                                        );
                                        return [...palette, ...extras].map((h: string) => (
                                            <div
                                                key={h}
                                                onClick={() => toggleArrayItem("heights", h)}
                                                className={`size-option ${formData.heights.includes(h) ? "active" : ""}`}
                                            >
                                                {formatHeight(h)}
                                            </div>
                                        ));
                                    })()}
                                </div>
                                <div
                                    style={{
                                        display: "flex",
                                        flexWrap: "wrap",
                                        gap: 8,
                                        alignItems: "center",
                                        marginTop: 10,
                                    }}
                                >
                                    <input
                                        className="form-input"
                                        value={newHeight}
                                        onChange={(e) => {
                                            setNewHeight(e.target.value);
                                            setHeightInputError(null);
                                        }}
                                        onKeyDown={(e) => {
                                            if (e.key === "Enter") {
                                                e.preventDefault();
                                                addHeight();
                                            }
                                        }}
                                        aria-label="Свій зріст"
                                        placeholder="Свій зріст: 140-152"
                                        maxLength={9}
                                        style={{ width: 170 }}
                                    />
                                    <button
                                        type="button"
                                        onClick={addHeight}
                                        style={{
                                            fontSize: "12px",
                                            color: "var(--ad-primary)",
                                            background: "transparent",
                                            border: "none",
                                            cursor: "pointer",
                                            fontWeight: 600,
                                            whiteSpace: "nowrap",
                                        }}
                                    >
                                        + Додати зріст
                                    </button>
                                    {heightInputError && (
                                        <span style={{ fontSize: 12, color: "#fbbf24" }}>
                                            {heightInputError}
                                        </span>
                                    )}
                                </div>
                                {formData.heights.length > 0 ? (
                                    <p
                                        style={{
                                            margin: "10px 0 0",
                                            fontSize: 12,
                                            color: "#94a3b8",
                                        }}
                                    >
                                        Залишок рахується окремо для кожного поєднання колір ×
                                        розмір × зріст. Покупець спочатку обирає розмір, потім
                                        зріст.
                                    </p>
                                ) : (
                                    <p
                                        style={{
                                            margin: "10px 0 0",
                                            fontSize: 12,
                                            color: "#64748b",
                                        }}
                                    >
                                        Не обрано — зріст не питатимемо, залишок рахується як
                                        раніше.
                                    </p>
                                )}
                            </div>

                            {formData.colors.length > 0 && formData.sizes.length > 0 ? (
                                <div className="inv-table-wrapper">
                                    <div className="inv-header">
                                        <span style={{ fontSize: "13px", fontWeight: 600 }}>
                                            Керування залишками
                                        </span>
                                        <div
                                            style={{
                                                display: "flex",
                                                alignItems: "center",
                                                gap: "8px",
                                            }}
                                        >
                                            <input
                                                type="number"
                                                min="0"
                                                value={fillQty}
                                                onChange={(e) => setFillQty(e.target.value)}
                                                aria-label="Кількість для всіх варіантів"
                                                className="inv-input"
                                                style={{ width: "64px" }}
                                            />
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    const n = parseInt(fillQty, 10);
                                                    if (!Number.isNaN(n)) globalApplyStock(n);
                                                }}
                                                style={{
                                                    fontSize: "12px",
                                                    color: "var(--ad-primary)",
                                                    background: "transparent",
                                                    border: "none",
                                                    cursor: "pointer",
                                                    fontWeight: 600,
                                                    whiteSpace: "nowrap",
                                                }}
                                            >
                                                ЗАПОВНИТИ ВСІ
                                            </button>
                                        </div>
                                    </div>
                                    <div style={{ maxHeight: "300px", overflowY: "auto" }}>
                                        <table className="inv-table">
                                            <tbody>
                                                {formData.colors.map((color) =>
                                                    formData.sizes.flatMap((size) =>
                                                        (formData.heights.length > 0
                                                            ? formData.heights
                                                            : [""]
                                                        ).map((height) => {
                                                            const key = invKey(color, size, height);
                                                            return (
                                                                <tr key={key}>
                                                                    <td
                                                                        style={{
                                                                            display: "flex",
                                                                            alignItems: "center",
                                                                            gap: "10px",
                                                                        }}
                                                                    >
                                                                        <div
                                                                            style={{
                                                                                width: "12px",
                                                                                height: "12px",
                                                                                borderRadius: "50%",
                                                                                background:
                                                                                    getColorHex(
                                                                                        color,
                                                                                    ),
                                                                                border: "1px solid rgba(255,255,255,0.2)",
                                                                            }}
                                                                        ></div>
                                                                        <span
                                                                            style={{
                                                                                fontWeight: 500,
                                                                            }}
                                                                        >
                                                                            {filterConfig?.colors?.[
                                                                                color
                                                                            ] ||
                                                                                getColorLabel(
                                                                                    color,
                                                                                )}{" "}
                                                                            / {size}
                                                                            {height
                                                                                ? ` / ${formatHeight(height)}`
                                                                                : ""}
                                                                        </span>
                                                                    </td>
                                                                    <td
                                                                        style={{
                                                                            width: "100px",
                                                                            textAlign: "right",
                                                                        }}
                                                                    >
                                                                        <input
                                                                            type="number"
                                                                            className="inv-input"
                                                                            value={
                                                                                formData.inventory[
                                                                                    key
                                                                                ] || 0
                                                                            }
                                                                            onChange={(e) =>
                                                                                setFormData(
                                                                                    (p) => ({
                                                                                        ...p,
                                                                                        inventory: {
                                                                                            ...p.inventory,
                                                                                            [key]:
                                                                                                parseInt(
                                                                                                    e
                                                                                                        .target
                                                                                                        .value,
                                                                                                ) ||
                                                                                                0,
                                                                                        },
                                                                                    }),
                                                                                )
                                                                            }
                                                                        />
                                                                    </td>
                                                                </tr>
                                                            );
                                                        }),
                                                    ),
                                                )}
                                            </tbody>
                                        </table>
                                    </div>
                                </div>
                            ) : (
                                <div
                                    style={{
                                        padding: "20px",
                                        background: "rgba(255,255,255,0.02)",
                                        borderRadius: "8px",
                                        marginTop: "16px",
                                        fontSize: "13px",
                                        color: "var(--ad-text-muted)",
                                    }}
                                >
                                    <p style={{ margin: "0 0 12px" }}>
                                        Оберіть хоча б один колір та розмір для матриці варіантів,
                                        або вкажіть загальний залишок для товару без варіантів:
                                    </p>
                                    <div className="form-group" style={{ marginBottom: 0 }}>
                                        <label className="form-label">
                                            Загальний залишок (шт.)
                                        </label>
                                        <input
                                            type="number"
                                            min="0"
                                            className="form-input"
                                            style={{ maxWidth: "160px" }}
                                            value={formData.stock}
                                            onChange={(e) =>
                                                setFormData((p) => ({
                                                    ...p,
                                                    stock: String(
                                                        Math.max(
                                                            0,
                                                            parseInt(e.target.value, 10) || 0,
                                                        ),
                                                    ),
                                                }))
                                            }
                                        />
                                    </div>
                                </div>
                            )}
                        </div>
                    </div>

                    {/* Right Column: Sidebar */}
                    <div style={{ display: "flex", flexDirection: "column", gap: "24px" }}>
                        <div className="ad-card">
                            <h3 className="ad-card-title">
                                <span
                                    className="ad-card-ico"
                                    style={{
                                        background: "rgba(96,165,250,0.16)",
                                        color: "#60a5fa",
                                    }}
                                >
                                    <svg
                                        viewBox="0 0 24 24"
                                        fill="none"
                                        stroke="currentColor"
                                        strokeWidth="2"
                                    >
                                        <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                                        <circle cx="12" cy="12" r="3" />
                                    </svg>
                                </span>
                                Статус публікації
                            </h3>
                            <div className="form-group">
                                <select
                                    className="form-select"
                                    value={formData.status}
                                    onChange={(e) =>
                                        setFormData((p) => ({
                                            ...p,
                                            status: e.target.value as ProductForm["status"],
                                        }))
                                    }
                                    style={{
                                        color:
                                            formData.status === "active"
                                                ? "var(--ad-primary)"
                                                : "inherit",
                                        fontWeight: formData.status === "active" ? "600" : "400",
                                        border:
                                            formData.status === "active"
                                                ? "1px solid rgba(94, 234, 212, 0.3)"
                                                : "1px solid transparent",
                                    }}
                                >
                                    <option value="active">🟢 Опубліковано (Active)</option>
                                    <option value="draft">🟡 Чернетка (Draft)</option>
                                    <option value="archived">🔴 Архів (Archived)</option>
                                </select>
                            </div>
                            <div
                                style={{
                                    borderTop: "1px solid var(--ad-border)",
                                    paddingTop: "16px",
                                }}
                            >
                                <div
                                    style={{
                                        fontSize: "12px",
                                        fontWeight: 600,
                                        textTransform: "uppercase",
                                        letterSpacing: "0.05em",
                                        color: "var(--ad-text-muted)",
                                        marginBottom: "10px",
                                    }}
                                >
                                    Готовність до публікації
                                </div>
                                <ul
                                    style={{
                                        listStyle: "none",
                                        margin: 0,
                                        padding: 0,
                                        display: "flex",
                                        flexDirection: "column",
                                        gap: "6px",
                                    }}
                                >
                                    {publishChecks.map((c) => (
                                        <li
                                            key={c.label}
                                            style={{
                                                display: "flex",
                                                alignItems: "center",
                                                gap: "8px",
                                                fontSize: "13px",
                                                color: c.ok ? "var(--ad-text-main)" : "#f59e0b",
                                            }}
                                        >
                                            <span
                                                style={{
                                                    color: c.ok ? "#10b981" : "#f59e0b",
                                                    fontWeight: 700,
                                                }}
                                            >
                                                {c.ok ? "✓" : "✗"}
                                            </span>
                                            {c.label}
                                        </li>
                                    ))}
                                </ul>
                                {wantsActive && publishIssues.length > 0 && (
                                    <p
                                        style={{
                                            margin: "12px 0 0",
                                            fontSize: "12px",
                                            color: "#f59e0b",
                                        }}
                                    >
                                        Заповніть пункти вище, щоб опублікувати, або збережіть як
                                        чернетку.
                                    </p>
                                )}
                            </div>
                        </div>

                        <div className="ad-card">
                            <h3 className="ad-card-title">
                                <span
                                    className="ad-card-ico"
                                    style={{
                                        background: "rgba(94, 234, 212, 0.16)",
                                        color: "var(--ad-primary, #5eead4)",
                                    }}
                                >
                                    <svg
                                        viewBox="0 0 24 24"
                                        fill="none"
                                        stroke="currentColor"
                                        strokeWidth="2"
                                    >
                                        <rect x="3" y="3" width="7" height="7" />
                                        <rect x="14" y="3" width="7" height="7" />
                                        <rect x="14" y="14" width="7" height="7" />
                                        <rect x="3" y="14" width="7" height="7" />
                                    </svg>
                                </span>
                                Модель та кольори (Family)
                            </h3>

                            <div className="form-group">
                                <label className="form-label">
                                    Код моделі (Family ID)
                                    <span
                                        style={{
                                            fontSize: "11px",
                                            color: "var(--ad-text-muted)",
                                            marginLeft: "6px",
                                            fontWeight: 400,
                                        }}
                                    >
                                        (спільний для всіх кольорів моделі)
                                    </span>
                                </label>
                                <input
                                    type="text"
                                    className="form-input"
                                    placeholder="напр. butterfly або spokusa"
                                    value={formData.familyId}
                                    onChange={(e) =>
                                        setFormData((p) => ({ ...p, familyId: e.target.value }))
                                    }
                                />
                            </div>

                            <div className="form-group" style={{ marginBottom: 0 }}>
                                <label
                                    style={{
                                        display: "flex",
                                        alignItems: "center",
                                        gap: "10px",
                                        cursor: "pointer",
                                        fontSize: "13px",
                                        fontWeight: 500,
                                        userSelect: "none",
                                    }}
                                >
                                    <input
                                        type="checkbox"
                                        checked={formData.showInCatalog}
                                        onChange={(e) =>
                                            setFormData((p) => ({
                                                ...p,
                                                showInCatalog: e.target.checked,
                                            }))
                                        }
                                        style={{
                                            width: "16px",
                                            height: "16px",
                                            accentColor: "var(--ad-primary)",
                                        }}
                                    />
                                    Показувати цей колір у каталозі (/shop)
                                </label>
                                <p
                                    style={{
                                        fontSize: "11px",
                                        color: "var(--ad-text-muted)",
                                        margin: "4px 0 0 26px",
                                    }}
                                >
                                    Вимкніть, щоб покупець бачив цей колір тільки на сторінці моделі
                                    (через перемикач кольорів).
                                </p>
                            </div>

                            {/* Sibling colorways list & action */}
                            {!isNew && product && "id" in product && product.id && (
                                <div
                                    style={{
                                        marginTop: "16px",
                                        paddingTop: "14px",
                                        borderTop: "1px solid var(--ad-border)",
                                    }}
                                >
                                    {familySiblings.length > 0 && (
                                        <div style={{ marginBottom: "12px" }}>
                                            <div
                                                style={{
                                                    fontSize: "11px",
                                                    fontWeight: 600,
                                                    color: "var(--ad-text-muted)",
                                                    textTransform: "uppercase",
                                                    letterSpacing: "0.05em",
                                                    marginBottom: "8px",
                                                }}
                                            >
                                                Інші кольори моделі ({familySiblings.length}):
                                            </div>
                                            <div
                                                style={{
                                                    display: "flex",
                                                    flexDirection: "column",
                                                    gap: "6px",
                                                }}
                                            >
                                                {familySiblings.map((s) => (
                                                    <div
                                                        key={s.id}
                                                        style={{
                                                            display: "flex",
                                                            alignItems: "center",
                                                            justifyContent: "space-between",
                                                            padding: "6px 8px",
                                                            background: "rgba(255,255,255,0.03)",
                                                            borderRadius: "4px",
                                                            fontSize: "12px",
                                                        }}
                                                    >
                                                        <div>
                                                            <span>{s.sku || s.name}</span>
                                                            <span
                                                                style={{
                                                                    fontSize: "10px",
                                                                    marginLeft: "6px",
                                                                    color: s.showInCatalog
                                                                        ? "#10b981"
                                                                        : "var(--ad-text-muted)",
                                                                }}
                                                            >
                                                                {s.showInCatalog
                                                                    ? "● В каталозі"
                                                                    : "○ Тільки PDP"}
                                                            </span>
                                                        </div>
                                                        <Link
                                                            to={`/admin/products/${s.id}`}
                                                            style={{
                                                                fontSize: "11px",
                                                                color: "var(--ad-primary)",
                                                                textDecoration: "underline",
                                                            }}
                                                        >
                                                            Редагувати
                                                        </Link>
                                                    </div>
                                                ))}
                                            </div>
                                        </div>
                                    )}

                                    <Link
                                        to={`/admin/products/new?copyFrom=${productId}`}
                                        className="ad-btn-secondary"
                                        style={{
                                            display: "block",
                                            textAlign: "center",
                                            width: "100%",
                                            padding: "8px 12px",
                                            fontSize: "12px",
                                            textDecoration: "none",
                                            boxSizing: "border-box",
                                        }}
                                    >
                                        + Додати ще один колір до цієї моделі
                                    </Link>
                                </div>
                            )}
                        </div>

                        <div className="ad-card">
                            <h3 className="ad-card-title">
                                <span
                                    className="ad-card-ico"
                                    style={{
                                        background: "rgba(244,114,182,0.16)",
                                        color: "#f472b6",
                                    }}
                                >
                                    <svg
                                        viewBox="0 0 24 24"
                                        fill="none"
                                        stroke="currentColor"
                                        strokeWidth="2"
                                    >
                                        <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
                                        <circle cx="8.5" cy="8.5" r="1.5" />
                                        <polyline points="21 15 16 10 5 21" />
                                    </svg>
                                </span>
                                Фотографії
                            </h3>
                            <p
                                style={{
                                    margin: "0 0 12px",
                                    fontSize: "12px",
                                    color: "var(--ad-text-muted, #8a94a6)",
                                }}
                            >
                                Перше фото — обкладинка (картка + головне фото товару).
                            </p>
                            <div className="image-grid">
                                {formData.images.map((img, idx) => (
                                    <div
                                        key={img}
                                        className="image-item"
                                        style={{ position: "relative" }}
                                    >
                                        <img src={img} alt="" />
                                        {idx === 0 ? (
                                            <span
                                                style={{
                                                    position: "absolute",
                                                    top: 6,
                                                    left: 6,
                                                    background: "var(--ad-primary)",
                                                    color: "#06231f",
                                                    fontSize: 10,
                                                    fontWeight: 700,
                                                    padding: "2px 7px",
                                                    borderRadius: 6,
                                                    letterSpacing: ".04em",
                                                }}
                                            >
                                                ОБКЛАДИНКА
                                            </span>
                                        ) : (
                                            <button
                                                type="button"
                                                title="Зробити обкладинкою"
                                                onClick={() =>
                                                    setFormData((p) => ({
                                                        ...p,
                                                        images: [
                                                            img,
                                                            ...p.images.filter((x) => x !== img),
                                                        ],
                                                    }))
                                                }
                                                style={{
                                                    position: "absolute",
                                                    top: 6,
                                                    left: 6,
                                                    background: "rgba(0,0,0,0.6)",
                                                    color: "#fff",
                                                    border: "none",
                                                    fontSize: 10,
                                                    fontWeight: 600,
                                                    padding: "3px 7px",
                                                    borderRadius: 6,
                                                    cursor: "pointer",
                                                }}
                                            >
                                                ★ Обкладинка
                                            </button>
                                        )}
                                        <button
                                            className="delete-btn"
                                            onClick={() =>
                                                setFormData((p) => ({
                                                    ...p,
                                                    images: p.images.filter((_, i) => i !== idx),
                                                }))
                                            }
                                        >
                                            <TrashIcon />
                                        </button>
                                        {/* Colour binding: each photo can belong to ONE
                                            colour (its gallery on the PDP) or stay shared.
                                            Options follow the product's selected colours,
                                            so untagged products show only «Всі кольори». */}
                                        {formData.colors.length > 0 && (
                                            <select
                                                aria-label="Колір цього фото"
                                                value={formData.imageColors[img] ?? ""}
                                                onChange={(e) =>
                                                    setFormData((p) => {
                                                        const next = { ...p.imageColors };
                                                        if (e.target.value) {
                                                            next[img] = e.target.value;
                                                        } else {
                                                            delete next[img];
                                                        }
                                                        return { ...p, imageColors: next };
                                                    })
                                                }
                                                style={{
                                                    position: "absolute",
                                                    bottom: 6,
                                                    left: 6,
                                                    right: 6,
                                                    width: "calc(100% - 12px)",
                                                    background: "rgba(0,0,0,0.72)",
                                                    color: "#fff",
                                                    border: "1px solid rgba(255,255,255,0.25)",
                                                    borderRadius: 6,
                                                    fontSize: 11,
                                                    padding: "3px 6px",
                                                }}
                                            >
                                                <option value="">Всі кольори</option>
                                                {formData.colors.map((c) => (
                                                    <option key={c} value={c}>
                                                        {getColorLabel(c)}
                                                    </option>
                                                ))}
                                            </select>
                                        )}
                                    </div>
                                ))}

                                <label className="upload-box">
                                    <input
                                        type="file"
                                        accept="image/*"
                                        multiple
                                        hidden
                                        onChange={handleImageUpload}
                                    />
                                    {uploading ? (
                                        <>
                                            <div
                                                style={{
                                                    width: "20px",
                                                    height: "20px",
                                                    border: "2px solid rgba(255,255,255,0.2)",
                                                    borderTopColor: "#fff",
                                                    borderRadius: "50%",
                                                    animation: "spin 1s linear infinite",
                                                }}
                                            ></div>
                                            {uploadTotal > 1 && (
                                                <span
                                                    style={{ fontSize: "12px", marginTop: "8px" }}
                                                >
                                                    {Math.min(uploadDone + 1, uploadTotal)} /{" "}
                                                    {uploadTotal}
                                                </span>
                                            )}
                                        </>
                                    ) : (
                                        <>
                                            <UploadIcon />
                                            <span style={{ fontSize: "12px", marginTop: "8px" }}>
                                                Додати
                                            </span>
                                        </>
                                    )}
                                </label>
                            </div>
                        </div>

                        <div className="ad-card">
                            <h3 className="ad-card-title">
                                <span
                                    className="ad-card-ico"
                                    style={{
                                        background: "rgba(52,211,153,0.16)",
                                        color: "#34d399",
                                    }}
                                >
                                    <svg
                                        viewBox="0 0 24 24"
                                        fill="none"
                                        stroke="currentColor"
                                        strokeWidth="2"
                                    >
                                        <path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z" />
                                        <line x1="7" y1="7" x2="7.01" y2="7" />
                                    </svg>
                                </span>
                                Ціноутворення
                            </h3>
                            <div className="form-group">
                                <label className="form-label">Ціна (UAH)</label>
                                <input
                                    type="number"
                                    className="form-input"
                                    style={{
                                        fontSize: "20px",
                                        fontWeight: "bold",
                                        color: "var(--ad-primary)",
                                    }}
                                    value={formData.price}
                                    onChange={(e) =>
                                        setFormData((p) => ({ ...p, price: e.target.value }))
                                    }
                                />
                            </div>
                            <div className="form-group">
                                <label className="form-label">Стара ціна (акція)</label>
                                <input
                                    type="number"
                                    className="form-input"
                                    placeholder="----"
                                    value={formData.comparePrice}
                                    onChange={(e) =>
                                        setFormData((p) => ({ ...p, comparePrice: e.target.value }))
                                    }
                                />
                            </div>
                            <div className="form-group" style={{ marginBottom: 0 }}>
                                <label className="form-label">Артикул (SKU)</label>
                                <input
                                    type="text"
                                    className="form-input"
                                    value={formData.sku}
                                    onChange={(e) =>
                                        setFormData((p) => ({ ...p, sku: e.target.value }))
                                    }
                                />
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
}
