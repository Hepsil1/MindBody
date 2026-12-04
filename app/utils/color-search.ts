/**
 * Type-to-find colours for the admin: «blue», «синий», «бірюзовий», «#1f6f8b» or
 * «rgb(31,111,139)» all resolve to a colour. The shop's own palette (the codes
 * products already use, e.g. "blue" = the dark ink-blue Supplex) always comes
 * first; everything else is a standard CSS colour or a common fashion shade and
 * becomes an owner-defined colour whose code is its hex.
 */
import { COLOR_MAP, COLOR_LABELS } from "./colors";
import { CSS_COLOR_ROWS } from "./css-colors.data";

export interface ColorHit {
    /** what is stored in Product.colors: a palette code ("blue") or "#rrggbb" */
    code: string;
    hex: string;
    /** the name shoppers see (Ukrainian) */
    label: string;
    /** the same colour in English / Russian, for orientation */
    hint: string;
    /** true when it is one of the shop's built-in colours */
    palette: boolean;
}

const RU_PALETTE: Record<string, string> = {
    black: "чёрный",
    white: "белый",
    blue: "синий",
    pink: "розовый",
    green: "зелёный",
    gray: "серый",
    red: "красный",
    purple: "фиолетовый",
    yellow: "жёлтый",
    orange: "оранжевый",
    teal: "бирюзовый",
    brown: "коричневый",
    navy: "тёмно-синий",
    beige: "бежевый",
    marsala: "марсала",
    lavender: "лавандовый",
    mint: "мятный",
    cream: "кремовый",
};

const norm = (s: string) =>
    s
        .toLowerCase()
        .replace(/ё/g, "е")
        .replace(/ї/g, "и")
        .replace(/і/g, "и")
        .replace(/є/g, "е")
        .replace(/ґ/g, "г")
        .replace(/[\s\-_'’`]+/g, "");

/** "#abc" / "#aabbcc" / "aabbcc" / "rgb(1,2,3)" → "#rrggbb", or null */
export function parseColorInput(raw: string): string | null {
    const q = raw.trim();
    const h = q.match(/^#?([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if (h && (q.startsWith("#") || /[0-9]/.test(q))) {
        const v = h[1].length === 3 ? h[1].replace(/./g, (c) => c + c) : h[1];
        return `#${v.toLowerCase()}`;
    }
    const r = q.match(/^rgb\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})\s*\)$/i);
    if (r) {
        const [a, b, c] = [r[1], r[2], r[3]].map((n) => Math.min(255, Number(n)));
        return `#${[a, b, c].map((n) => n.toString(16).padStart(2, "0")).join("")}`;
    }
    return null;
}

interface Entry extends ColorHit {
    keys: string[];
}

const ENTRIES: Entry[] = [
    ...Object.keys(RU_PALETTE).map<Entry>((code) => ({
        code,
        hex: COLOR_MAP[code] ?? "#888888",
        label: COLOR_LABELS[code] ?? code,
        hint: `${code} · ${RU_PALETTE[code]}`,
        palette: true,
        keys: [code, COLOR_LABELS[code] ?? "", RU_PALETTE[code]].map(norm),
    })),
    ...CSS_COLOR_ROWS.map<Entry>(([en, hex, uk, ru, alias]) => ({
        code: hex,
        hex,
        label: uk.charAt(0).toUpperCase() + uk.slice(1),
        hint: `${en} · ${ru}`,
        palette: false,
        keys: [en, uk, ru, ...alias].map(norm),
    })),
];

function rgb(hex: string): [number, number, number] {
    return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
}

/** The closest named colour to any hex — used to name a colour the owner picked by eye. */
export function nearestColorName(hex: string): string {
    const [r, g, b] = rgb(hex);
    // CSS shades only: a palette name («Бірюзовий») would collide with the shop's own colour
    const pool = ENTRIES.filter((e) => !e.palette);
    let best = pool[0];
    let bestD = Infinity;
    for (const e of pool) {
        const [r2, g2, b2] = rgb(e.hex);
        const d = (r - r2) ** 2 + (g - g2) ** 2 + (b - b2) ** 2;
        if (d < bestD) {
            bestD = d;
            best = e;
        }
    }
    return best.label;
}

export function searchColors(query: string, limit = 8): ColorHit[] {
    const raw = query.trim();
    if (!raw) return [];
    const hex = parseColorInput(raw);
    if (hex) {
        const known = ENTRIES.find((e) => e.hex === hex);
        return [
            known
                ? { ...known }
                : { code: hex, hex, label: nearestColorName(hex), hint: hex, palette: false },
        ];
    }
    const q = norm(raw);
    const scored: Array<[number, Entry]> = [];
    for (const e of ENTRIES) {
        let best = 99;
        for (const k of e.keys) {
            if (!k) continue;
            if (k === q) best = Math.min(best, 0);
            else if (k.startsWith(q)) best = Math.min(best, 1);
            else if (k.includes(q)) best = Math.min(best, 2);
        }
        if (best < 99) scored.push([best * 2 + (e.palette ? 0 : 1), e]);
    }
    scored.sort((a, b) => a[0] - b[0]);
    return scored.slice(0, limit).map(([, e]) => ({
        code: e.code,
        hex: e.hex,
        label: e.label,
        hint: e.hint,
        palette: e.palette,
    }));
}
