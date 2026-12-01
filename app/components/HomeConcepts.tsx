// Home concept previews E, G, H, I, J (?concept=…). Each block is built ONLY
// from real catalogue data handed in by the home loader: categories, active
// products (name, price, colours, photos), the products the brand films show
// and the owner-editable brand features. Nothing here invents a fact.
// Delete with home-concepts*.css once the owner has chosen.
import { useState, type ComponentProps, type CSSProperties } from "react";
import ProductCard from "./ProductCard";
import { LLink, useI18n, useMoney } from "../i18n";
import { getColorHex, getColorLabel } from "../utils/colors";
import { buildAvifSrcset, buildWebpSrcset } from "../utils/responsive-image";

type Product = ComponentProps<typeof ProductCard>["product"] & {
    shopPage?: string;
    slug?: string | null;
    name: string;
    price: number;
    image: string;
    image2?: string | null;
};
interface Category {
    id: string;
    title: string;
    subtitle: string | null;
    image: string;
    imagePos?: string;
    link: string;
}
interface Look {
    product?: Product;
}
interface Props {
    concept: string;
    categories: Category[];
    products: Product[];
    looks: Look[];
    features: Array<{ title: string; desc: string }>;
    igFollowers: string;
}

const pageOf = (c: Category) => c.link.split("/").filter(Boolean).pop() || "";
const hrefOf = (p: Product, color?: string) =>
    (p.slug ? `/p/${p.slug}` : `/product/${p.id}`) +
    (color ? `?color=${encodeURIComponent(color)}` : "");
const pos = (c: Category) => (c.imagePos ? c.imagePos.split(" ").slice(0, 2).join(" ") : "50% 30%");
/** Same AVIF → WebP → master ladder the product and category cards use, so a
    concept block never downloads a full-size original for a small slot. */
function Pic({
    src,
    sizes,
    alt = "",
    eager = false,
    position,
}: {
    src: string;
    sizes: string;
    alt?: string;
    eager?: boolean;
    position?: string;
}) {
    return (
        <picture>
            <source srcSet={buildAvifSrcset(src)} sizes={sizes} type="image/avif" />
            <source srcSet={buildWebpSrcset(src)} sizes={sizes} type="image/webp" />
            <img
                src={src}
                alt={alt}
                loading={eager ? "eager" : "lazy"}
                decoding="async"
                style={position ? { objectPosition: position } : undefined}
            />
        </picture>
    );
}

function ColourChips({ product }: { product: Product }) {
    const { t } = useI18n();
    return (
        <div className="cxn-chips">
            {(product.colors || []).map((c) => (
                <LLink to={hrefOf(product, c)} key={c}>
                    <i style={{ background: getColorHex(c) }} />
                    {t(getColorLabel(c))}
                </LLink>
            ))}
        </div>
    );
}

export default function HomeConcepts({
    concept,
    categories,
    products,
    looks,
    features,
    igFollowers,
}: Props) {
    const { t } = useI18n();
    const money = useMoney();
    const [tab, setTab] = useState<"her" | "kids">("her");

    const byPage = (slug: string) => products.filter((p) => p.shopPage === slug);
    // uk/ru plural: 1 модель, 2-4 моделі, 5-20 моделей, 21 модель...
    const plural = (n: number, one: string, few: string, many: string) => {
        const d = n % 10;
        const h = n % 100;
        const word =
            d === 1 && h !== 11 ? one : d >= 2 && d <= 4 && (h < 12 || h > 14) ? few : many;
        return `${n} ${word}`;
    };
    const models = (n: number) => plural(n, t("модель"), t("моделі"), t("моделей"));
    const colourCount = (n: number) => plural(n, t("колір"), t("кольори"), t("кольорів"));

    /* ── E · «Кампанія» — one big picture, then its four products ── */
    if (concept === "e") {
        const live = categories.filter((c) => byPage(pageOf(c)).length >= 3);
        // smaller collections that still have something to buy
        const rest = categories.filter((c) => !live.includes(c) && byPage(pageOf(c)).length > 0);
        return (
            <div className="cxn cxn-camp">
                {live.map((c, i) => (
                    <article className={`cxn-camp__set${i % 2 ? " is-right" : ""}`} key={c.id}>
                        <LLink to={c.link} className="cxn-camp__hero">
                            <Pic src={c.image} sizes="100vw" position={pos(c)} />
                            <span className="cxn-camp__copy">
                                <small>
                                    {String(i + 1).padStart(2, "0")} ·{" "}
                                    {models(byPage(pageOf(c)).length)}
                                </small>
                                <b>{c.title}</b>
                                <i>{c.subtitle}</i>
                                <u>{t("Переглянути")} →</u>
                            </span>
                        </LLink>
                        <div className="cxn-camp__row container">
                            {byPage(pageOf(c))
                                .slice(0, 4)
                                .map((p) => (
                                    <ProductCard
                                        key={p.id}
                                        product={p}
                                        imageSizes="(max-width: 1024px) 62vw, 24vw"
                                    />
                                ))}
                        </div>
                    </article>
                ))}
                {rest.length > 0 && (
                    <div className="cxn-camp__rest container">
                        {rest.map((c) => (
                            <LLink to={c.link} key={c.id} className="cxn-camp__mini">
                                <Pic src={c.image} sizes="120px" position={pos(c)} />
                                <b>{c.title}</b>
                                <i>
                                    {c.subtitle} · {models(byPage(pageOf(c)).length)}
                                </i>
                            </LLink>
                        ))}
                    </div>
                )}
            </div>
        );
    }

    /* ── G · «Колір» — the same cut in your colour ── */
    if (concept === "g") {
        const map = new Map<string, Product[]>();
        for (const p of products)
            for (const c of p.colors || []) map.set(c, [...(map.get(c) || []), p]);
        const colours = [...map.entries()].sort((a, b) => b[1].length - a[1].length).slice(0, 6);
        const used = new Set<string>();
        return (
            <div className="cxn cxn-col">
                <div className="cxn-head container">
                    <h2>
                        {t("Обирайте за")} <em>{t("кольором")}</em>
                    </h2>
                    <p>
                        {models(products.length)} · {colourCount(map.size)}
                    </p>
                </div>
                <div className="cxn-col__strip">
                    {colours.map(([c, list]) => {
                        // a different model on every tile where possible
                        const p = list.find((x) => !used.has(x.id)) || list[0];
                        used.add(p.id);
                        const hex = getColorHex(c);
                        return (
                            <LLink
                                to={hrefOf(p, c)}
                                className="cxn-col__tile"
                                key={c}
                                style={{ "--c": hex } as CSSProperties}
                            >
                                <Pic
                                    src={p.colorImages?.[c]?.[0] || p.image}
                                    sizes="(max-width: 1024px) 46vw, 17vw"
                                />
                                <span className="cxn-col__bar">
                                    <span className="cxn-col__dot" />
                                    <b>{t(getColorLabel(c))}</b>
                                    <i>
                                        {models(list.length)} · {t("від")}{" "}
                                        {money(Math.min(...list.map((x) => x.price)))}
                                    </i>
                                </span>
                            </LLink>
                        );
                    })}
                </div>
            </div>
        );
    }

    /* ── H · «Комбінезон» — one hero garment with its passport ── */
    if (concept === "h") {
        const suits = products.filter((p) => /омбінезон|jumpsuit|комбинезон/i.test(p.name));
        const hero =
            looks.find((l) => l.product)?.product ||
            [...suits].sort((a, b) => (b.colors?.length || 0) - (a.colors?.length || 0))[0] ||
            products[0];
        if (!hero) return null;
        const allColours = new Set(suits.flatMap((p) => p.colors || []));
        return (
            <div className="cxn cxn-suit container">
                <LLink to={hrefOf(hero)} className="cxn-suit__a">
                    <Pic src={hero.image} sizes="(max-width: 1024px) 58vw, 34vw" alt={hero.name} />
                </LLink>
                {hero.image2 && (
                    <LLink to={hrefOf(hero)} className="cxn-suit__b">
                        <Pic src={hero.image2} sizes="(max-width: 1024px) 38vw, 20vw" />
                    </LLink>
                )}
                <div className="cxn-suit__info">
                    <p className="cxn-kicker">{t("З першого екрана")}</p>
                    <h2>
                        {t("Комбінезон,")} <em>{t("у якому хочеться рухатись")}</em>
                    </h2>
                    <p className="cxn-suit__name">
                        {hero.name} · <b>{money(hero.price)}</b>
                    </p>
                    <ColourChips product={hero} />
                    <dl className="cxn-suit__spec">
                        {features.map((f, i) => (
                            <div key={i}>
                                <dt>
                                    <span>{String(i + 1).padStart(2, "0")}</span>
                                    {t(f.title)}
                                </dt>
                                <dd>{t(f.desc)}</dd>
                            </div>
                        ))}
                    </dl>
                    <div className="cxn-suit__proof">
                        <span>
                            <b>{suits.length}</b>
                            {t("моделей комбінезонів")}
                        </span>
                        <span>
                            <b>{allColours.size}</b>
                            {t("кольорів")}
                        </span>
                        <span>
                            <b>{igFollowers}</b>
                            {t("підписників")}
                        </span>
                    </div>
                    <div className="cxn-suit__cta">
                        <LLink to={hrefOf(hero)} className="cxn-btn">
                            {t("Обрати комбінезон")}
                        </LLink>
                        <LLink to="/shop/yoga" className="cxn-link">
                            {t("Усі комбінезони")} →
                        </LLink>
                    </div>
                </div>
            </div>
        );
    }

    /* ── I · «Крупним планом» — three models shown large ── */
    if (concept === "i") {
        // one model from each collection that has something to buy
        const sets = categories
            .map((c) => ({ c, product: byPage(pageOf(c))[0] }))
            .filter((x): x is { c: Category; product: Product } => !!x.product)
            .slice(0, 3);
        return (
            <div className="cxn cxn-look container">
                <div className="cxn-head">
                    <h2>
                        {t("Три моделі")} <em>{t("крупним планом")}</em>
                    </h2>
                    <p>{t("По одній моделі з кожної колекції.")}</p>
                </div>
                {sets.map((l, i) => {
                    const more = [
                        l.product.image2,
                        ...Object.values(l.product.colorImages || {}).map((x) => x[0]),
                    ]
                        .filter((x): x is string => !!x && x !== l.product.image)
                        .filter((x, k, arr) => arr.indexOf(x) === k)
                        .slice(0, 3);
                    return (
                        <article
                            className={`cxn-look__set${i % 2 ? " is-flip" : ""}`}
                            key={l.product.id}
                        >
                            <LLink to={hrefOf(l.product)} className="cxn-look__shot">
                                <Pic
                                    src={l.product.image}
                                    sizes="(max-width: 1024px) 100vw, 46vw"
                                    alt={l.product.name}
                                />
                            </LLink>
                            <div className="cxn-look__panel">
                                <span className="cxn-look__no">
                                    {String(i + 1).padStart(2, "0")}
                                </span>
                                <p className="cxn-kicker">
                                    {l.c.title} · {colourCount((l.product.colors || []).length)}
                                </p>
                                <h3>{l.product.name}</h3>
                                <p className="cxn-look__price">{money(l.product.price)}</p>
                                <ColourChips product={l.product} />
                                {more.length > 0 && (
                                    <div className="cxn-look__thumbs">
                                        {more.map((src) => (
                                            <Pic src={src} sizes="130px" key={src} />
                                        ))}
                                    </div>
                                )}
                                <LLink to={hrefOf(l.product)} className="cxn-btn">
                                    {t("Купити цю модель")}
                                </LLink>
                            </div>
                        </article>
                    );
                })}
            </div>
        );
    }

    /* ── J · «Для неї · для доньки» — two audiences, one shelf ── */
    if (concept === "j") {
        const kidsCat = categories.find((c) => pageOf(c) === "kids");
        const herCat = categories.find((c) => pageOf(c) === "yoga") || categories[0];
        const kids = byPage("kids");
        const her = products.filter((p) => p.shopPage !== "kids");
        const shelf = (tab === "her" ? her : kids).slice(0, 4);
        if (!kidsCat || !herCat) return null;
        return (
            <div className="cxn cxn-duo">
                <div className="cxn-duo__pair">
                    {[
                        { c: herCat, label: t("Для неї"), n: her.length, k: "her" as const },
                        { c: kidsCat, label: t("Для доньки"), n: kids.length, k: "kids" as const },
                    ].map((x) => (
                        <LLink to={x.c.link} className="cxn-duo__half" key={x.k}>
                            <Pic src={x.c.image} sizes="50vw" position={pos(x.c)} />
                            <span className="cxn-duo__cap">
                                <b>{x.label}</b>
                                <i>
                                    {models(x.n)} · {t("Переглянути")} →
                                </i>
                            </span>
                        </LLink>
                    ))}
                </div>
                <div className="cxn-duo__shelf container">
                    <div className="cxn-duo__tabs" role="tablist">
                        <button
                            type="button"
                            role="tab"
                            aria-selected={tab === "her"}
                            className={tab === "her" ? "is-on" : ""}
                            onClick={() => setTab("her")}
                        >
                            {t("Для неї")}
                        </button>
                        <button
                            type="button"
                            role="tab"
                            aria-selected={tab === "kids"}
                            className={tab === "kids" ? "is-on" : ""}
                            onClick={() => setTab("kids")}
                        >
                            {t("Для доньки")}
                        </button>
                        <LLink to={tab === "her" ? herCat.link : kidsCat.link} className="cxn-link">
                            {t("Переглянути всі")} →
                        </LLink>
                    </div>
                    <div className="cxn-duo__row">
                        {shelf.map((p) => (
                            <ProductCard
                                key={p.id}
                                product={p}
                                imageSizes="(max-width: 1024px) 62vw, 24vw"
                            />
                        ))}
                    </div>
                </div>
            </div>
        );
    }

    return null;
}
