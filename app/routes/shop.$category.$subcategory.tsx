import { type LoaderFunctionArgs, type MetaFunction, redirect } from "react-router";
import { localeFromParam, localeFromParamSafe, localizePath, OG_LOCALE } from "../i18n/config";
import { getT } from "../i18n";
import { isValidSubcategory, slugToLabel } from "../utils/categoryMap";
import { loadShopData } from "../utils/shopProducts.server";
import { DEFAULT_SITE_URL } from "../utils/site-url";
import ShopCategory from "./shop.$category";

/**
 * /shop/:category/:subcategory — nested route giving each subcategory its
 * own canonical, title, BreadcrumbList (3 levels) and CollectionPage
 * JSON-LD. Reuses the parent route's UI; only the loader (filtering) and
 * meta differ.
 *
 * Invalid combinations (e.g. /shop/yoga/pole-sets — pole-sets exists only
 * for dance) 301-redirect to /shop/:category. The whitelist lives in
 * app/utils/categoryMap.ts → CATEGORY_BY_SHOP_PAGE.
 */
export async function loader(args: LoaderFunctionArgs) {
    const locale = localeFromParam(args.params.lang);
    const { category, subcategory } = args.params;
    if (!category || !subcategory) {
        throw redirect(localizePath("/shop/yoga", locale), 301);
    }
    if (!isValidSubcategory(category, subcategory)) {
        // Unknown sub for this shop: send the user (and search bots) back to
        // the parent listing. 301 preserves any existing link equity.
        throw redirect(localizePath(`/shop/${category}`, locale), 301);
    }

    // Filter at the SQL level — Product.category has an index so this is a
    // free narrowing. Previously we called the parent loader (fetching the
    // entire category) and filtered in JS, wasting a query trip.
    const data = await loadShopData(category, { subcategoryFilter: subcategory }, locale);
    return { ...data, subcategory };
}

export const meta: MetaFunction<typeof loader> = ({ data, location, params }) => {
    const locale = localeFromParamSafe(params.lang);
    const t = getT(locale);
    const shopPage = data?.shopPage;
    const subcategory = data?.subcategory ?? "";
    const category = data?.category ?? "";
    const siteUrl = data?.siteUrl || DEFAULT_SITE_URL;
    const products = data?.products ?? [];
    // ?fabric / ?sleeve / sort variants are facets of the clean subcategory
    // URL — keep them out of the index (canonical already points home).
    const isFiltered = Boolean(location?.search && location.search.length > 1);

    const shopLabel = shopPage?.title || category.toUpperCase();
    const subLabel = t(slugToLabel(subcategory));
    const title = `${subLabel} — ${shopLabel} | MIND BODY`;
    const description = t(
        "{subLabel} у колекції {shopLabel} MIND BODY. Спортивний одяг українського виробництва.",
        { subLabel, shopLabel },
    );
    const canonicalUrl = `${siteUrl}${localizePath(`/shop/${category}/${subcategory}`, locale)}`;
    // Ready 1200x630 JPEG for link previews (the collection hero is a tall WebP).
    const ogImage = `${siteUrl}/og-default.jpg`;

    const listItems = products.slice(0, 10).map((p, idx) => ({
        "@type": "ListItem",
        position: idx + 1,
        url: `${siteUrl}/product/${p.id}`,
        name: p.name,
    }));

    return [
        { title },
        { name: "description", content: description },
        ...(isFiltered ? [{ name: "robots", content: "noindex, follow" }] : []),
        { tagName: "link", rel: "canonical", href: canonicalUrl },
        { property: "og:url", content: canonicalUrl },
        { property: "og:title", content: title },
        { property: "og:description", content: description },
        { property: "og:type", content: "website" },
        { property: "og:image", content: ogImage },
        { property: "og:image:width", content: "1200" },
        { property: "og:image:height", content: "630" },
        { property: "og:image:type", content: "image/jpeg" },
        { property: "og:locale", content: OG_LOCALE[locale] },
        { name: "twitter:card", content: "summary_large_image" },
        { name: "twitter:title", content: title },
        { name: "twitter:description", content: description },
        { name: "twitter:image", content: ogImage },
        // 3-level breadcrumb — Home → SHOP_CATEGORY → SUBCATEGORY.
        {
            "script:ld+json": {
                "@context": "https://schema.org",
                "@type": "BreadcrumbList",
                itemListElement: [
                    { "@type": "ListItem", position: 1, name: t("Головна"), item: siteUrl },
                    {
                        "@type": "ListItem",
                        position: 2,
                        name: shopLabel,
                        item: `${siteUrl}/shop/${category}`,
                    },
                    { "@type": "ListItem", position: 3, name: subLabel, item: canonicalUrl },
                ],
            },
        },
        // CollectionPage JSON-LD scoped to this subcategory — numberOfItems
        // and ItemList only count the filtered products, not the entire shop.
        {
            "script:ld+json": {
                "@context": "https://schema.org",
                "@type": "CollectionPage",
                name: `${subLabel} — ${shopLabel}`,
                url: canonicalUrl,
                description,
                isPartOf: { "@type": "WebSite", url: siteUrl, name: "MIND BODY" },
                inLanguage: locale === "uk" ? "uk-UA" : locale === "en" ? "en-US" : "ru-RU",
                mainEntity: {
                    "@type": "ItemList",
                    numberOfItems: products.length,
                    itemListElement: listItems,
                },
            },
        },
    ];
};

export function headers() {
    return {
        // No long HTML cache — a stale document survives a deploy that deleted
        // its JS chunks and then can't hydrate. Always revalidate.
        "Cache-Control": "no-cache",
    };
}

// Reuse the entire listing UI from the parent route — sidebar, filters,
// product grid. The parent component reads useParams() and pre-selects the
// subcategory filter when present (see shop.$category.tsx initial state).
export default ShopCategory;
