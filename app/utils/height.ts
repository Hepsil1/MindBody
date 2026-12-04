/**
 * Height (зріст) — a third variant axis next to size and colour. One size can come in
 * several heights (XS-S for 148–160 cm, 158–170 cm or 168–180 cm), and stock is kept
 * per colour × size × height. A height is stored as its range text ("148-160"), the same
 * way a size is stored as "XS-S": it reads everywhere (cart, order, e-mail, admin) with
 * no lookup. Products without heights behave exactly as before.
 */
export const DEFAULT_HEIGHTS = ["148-160", "158-170", "168-180"];

/** "148-160" → "148–160 см" (what the shopper sees) */
export function formatHeight(code: string | null | undefined, unit = "см"): string {
    if (!code) return "";
    return `${String(code).replace(/\s*-\s*/g, "–")} ${unit}`;
}

/** A height needs a clean, short value; ranges like "148-160" or a single "170". */
export function normalizeHeight(raw: string): string | null {
    const m = raw
        .trim()
        .replace(/см$/i, "")
        .replace(/[–—]/g, "-")
        .replace(/\s+/g, "")
        .match(/^(\d{2,3})(?:-(\d{2,3}))?$/);
    if (!m) return null;
    if (m[2] && Number(m[2]) < Number(m[1])) return null;
    return m[2] ? `${m[1]}-${m[2]}` : m[1];
}

/** "XS-S" + "158-170" → "XS-S / 158-170"; no height → "XS-S" */
export function sizeWithHeight(size: string | null | undefined, height: string | null | undefined) {
    return [size, height ? formatHeight(height) : ""].filter(Boolean).join(" · ");
}
