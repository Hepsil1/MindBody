/**
 * Home hero, animated: the layered scene of each home slide (public/hero/lab/<sid>__c/,
 * built by scratch/build_hero_lab_v6.py → v6_paths → v7_fabric → v8_edges) read from
 * disk, so HeroLabLive can play an effect on the outfit itself.
 *
 * `__c` = the original photograph (the studio wall is not recoloured), so what the
 * visitor sees is exactly the picture that was shown before the effect existed.
 * Any slide whose layers are missing makes the whole hero fall back to the plain
 * photographs (SingleLookHero) — a half-animated hero is worse than a still one.
 */
import { readFile } from "node:fs/promises";
import sharp from "sharp";
import path from "node:path";
import type { HomeLabModel, HomeLabSlide } from "../components/HomeHeroLive";
import type { HeroLook } from "./heroLooks.server";

const cache = new Map<string, Promise<HomeLabSlide | null>>();

/**
 * A 48x27 JPEG of the finished photograph, inlined as a data URI (~1 KB): it arrives with
 * the HTML, so even before the real picture lands the visitor sees the two groups of
 * models as soft shapes instead of an empty studio wall.
 */
async function placeholder(poster: string): Promise<string | undefined> {
    try {
        const file = path.join(process.cwd(), "public", `${poster}-400w.webp`);
        const buf = await sharp(file)
            .resize(48, 27, { fit: "fill" })
            .jpeg({ quality: 55 })
            .toBuffer();
        return `data:image/jpeg;base64,${buf.toString("base64")}`;
    } catch {
        return undefined;
    }
}

function load(look: HeroLook): Promise<HomeLabSlide | null> {
    const sid = look.imageDesktop.replace(/^\/hero\/masters\/v4_/, "");
    let p = cache.get(sid);
    if (!p) {
        const dir = path.join(process.cwd(), "public", "hero", "lab", `${sid}__c`);
        p = readFile(path.join(dir, "meta6.json"), "utf8")
            .then(async (raw) => {
                const meta = JSON.parse(raw) as { models?: HomeLabModel[] };
                if (!meta.models?.length) return null;
                return {
                    sid,
                    maskDir: `/hero/lab/${sid}__c`,
                    poster: look.imageDesktop,
                    posterLqip: await placeholder(look.imageDesktop),
                    studioBg: look.studioBg,
                    models: meta.models,
                };
            })
            .catch(() => null);
        cache.set(sid, p);
    }
    return p;
}

/** One entry per look, in order — or null when any of them has no layers. */
export async function getHomeLabSlides(looks: HeroLook[]): Promise<HomeLabSlide[] | null> {
    if (!looks.length) return null;
    const slides = await Promise.all(looks.map(load));
    return slides.every((s): s is HomeLabSlide => !!s) ? (slides as HomeLabSlide[]) : null;
}
