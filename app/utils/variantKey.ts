/**
 * Keys of the admin variant grid: "<colour>_<size>" or, for a product sold in several
 * heights, "<colour>_<size>_<height>". A colour may itself contain "_" only as a legacy
 * accident; the colour is everything before the FIRST "_" (existing behaviour). Heights
 * ("148-160") never contain "_", so the height is whatever matches a known height at the end.
 */
export function invKey(color: string, size: string, height?: string | null): string {
    return height ? `${color}_${size}_${height}` : `${color}_${size}`;
}

export function parseInvKey(
    key: string,
    heights: readonly string[],
): { color: string; size: string; height: string | null } {
    const i = key.indexOf("_");
    const color = key.slice(0, i);
    const rest = key.slice(i + 1);
    for (const h of heights) {
        if (rest.endsWith(`_${h}`)) {
            return { color, size: rest.slice(0, rest.length - h.length - 1), height: h };
        }
    }
    return { color, size: rest, height: null };
}
