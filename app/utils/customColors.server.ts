/**
 * Owner-defined colours. A custom colour's code is its CSS hex ("#1f6f8b") and
 * its name lives in FilterConfig.colors next to the built-in ones, so there is
 * no schema change. This module (1) collects every custom name across all
 * FilterConfig rows for the root loader, and (2) lets the product editor add a
 * new custom colour to the global config without touching anything else.
 */
import { prisma } from "../db.server";
import { cachedFetch, invalidateCache } from "./cache.server";
import { isCustomColorCode } from "./colors";
import { DEFAULT_FILTER_CONFIG } from "./filters";

const KEY = "custom-color-labels";

export async function getCustomColorLabels(): Promise<Record<string, string>> {
    return cachedFetch(KEY, 30_000, async () => {
        const out: Record<string, string> = {};
        try {
            const rows = await prisma.filterConfig.findMany({ select: { config: true } });
            for (const r of rows) {
                try {
                    const colors = (JSON.parse(r.config) as { colors?: Record<string, string> })
                        .colors;
                    for (const [code, label] of Object.entries(colors ?? {})) {
                        if (isCustomColorCode(code) && typeof label === "string" && label.trim()) {
                            out[code.toLowerCase()] ??= label.trim();
                        }
                    }
                } catch {
                    /* a malformed row is skipped, never fatal */
                }
            }
        } catch (e) {
            console.error("custom colour labels failed:", e);
        }
        return out;
    });
}

export function invalidateCustomColorLabels() {
    invalidateCache(KEY);
}

/**
 * Add colours the owner just created in the product form to the GLOBAL filter
 * config (merge only: sizes, prices and other colours are untouched; a colour she renamed gets the new name).
 * Returns the codes that were actually added.
 */
export async function addCustomColorsToGlobal(wanted: Record<string, string>): Promise<string[]> {
    const entries = Object.entries(wanted).filter(
        ([code, name]) => isCustomColorCode(code) && typeof name === "string" && name.trim(),
    );
    if (!entries.length) return [];
    const row = await prisma.filterConfig.findUnique({ where: { id: "global" } });
    // no global row yet → start from the defaults, never from an empty colour list
    let cfg: Record<string, unknown> = { ...DEFAULT_FILTER_CONFIG };
    if (row) {
        try {
            cfg = JSON.parse(row.config) as Record<string, unknown>;
        } catch {
            return []; // never overwrite a config we cannot read
        }
    }
    const colors = { ...((cfg.colors as Record<string, string> | undefined) ?? {}) };
    const added: string[] = [];
    for (const [code, name] of entries) {
        const k = code.toLowerCase();
        const next = name.trim().slice(0, 40);
        if (colors[k] !== next) {
            colors[k] = next; // new colour, or the owner renamed it
            added.push(k);
        }
    }
    if (!added.length) return [];
    const next = JSON.stringify({ ...cfg, colors });
    await prisma.filterConfig.upsert({
        where: { id: "global" },
        update: { config: next },
        create: { id: "global", config: next },
    });
    invalidateCustomColorLabels();
    return added;
}
