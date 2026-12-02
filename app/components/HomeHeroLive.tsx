import { useEffect, useMemo, useRef, useState } from "react";
import HeroLabLive, { type LiveMode, type LiveModel } from "./HeroLabLive";
import { useI18n } from "../i18n";
import "../styles/single-look.css";
import "../styles/home-hero-live.css";
import { buildAvifSrcset } from "../utils/responsive-image";

export type HomeLabModel = Omit<LiveModel, "href" | "title" | "sub">;
export interface HomeLabSlide {
    sid: string;
    /** /hero/lab/<sid>__c — plate, cut-outs, outfit and silhouette layers */
    maskDir: string;
    /** the finished photograph of the slide (/hero/masters/v4_<sid>): shown while the layers load */
    poster: string;
    /** tiny blurred data-URI of the poster, inlined in the page (see heroLab.server.ts) */
    posterLqip?: string;
    studioBg?: string;
    models: HomeLabModel[];
}

/** The effect on her outfit: a line of light runs down her and switches the fabric on. */
const HOME_FX: LiveMode = "scan";

/**
 * The home hero with the "lab" effect on the outfit. Same hero as before (stage
 * photo, centre logo, one CTA, slide dashes that advance every 7 s); the models
 * are the interaction: hover / tap one and the light plays on her outfit, a
 * second tap opens the collection. No captions, prices or product links: the
 * slides are campaign shots, not products.
 */
export default function HomeHeroLive({ slides }: { slides: HomeLabSlide[] }) {
    const { t } = useI18n();
    const [idx, setIdx] = useState(0);
    const [cycle, setCycle] = useState(0);
    const [paused, setPaused] = useState(false);
    /** the slide that is leaving: kept on top, as the finished photograph, while it fades over the new one */
    const [prev, setPrev] = useState<number | null>(null);
    const switching = useRef(false);
    /** this slide's layers are decoded: only then does the 7 s dash start and the effect play */
    const [ready, setReady] = useState(false);
    const swap = useRef<number>(0);
    const count = slides.length;
    const slide = slides[Math.min(idx, count - 1)];

    const models = useMemo<LiveModel[]>(
        () => slide.models.map((m) => ({ ...m, href: "/shop/yoga", title: "MIND BODY", sub: "" })),
        [slide],
    );

    /** per slide: the finished photograph has been fetched (so a switch never shows a bare wall) */
    const posters = useRef<Record<string, Promise<void>>>({});

    // Once THIS slide is ready (so nothing competes with its own layers on a slow line), fetch the
    // others: their finished photograph first, then every layer.
    useEffect(() => {
        if (!ready) return;
        const imgs: HTMLImageElement[] = [];
        slides.forEach((s, i) => {
            if (i === idx) return;
            if (!posters.current[s.sid]) {
                posters.current[s.sid] = new Promise<void>((resolve) => {
                    const im = new Image();
                    im.sizes = "(max-width: 768px) 300vw, 100vw";
                    im.srcset = buildAvifSrcset(s.poster);
                    im.onload = () => resolve();
                    im.onerror = () => resolve();
                    imgs.push(im);
                });
            }
            const files = [
                `plate-1600.webp`,
                ...s.models.flatMap((_, k) => [`cut${k}.webp`, `fab${k}.webp`]),
            ];
            for (const f of files) {
                const im = new Image();
                im.decoding = "async";
                im.src = `${s.maskDir}/${f}`;
                imgs.push(im);
            }
        });
        return () => {
            imgs.length = 0;
        };
    }, [slides, idx, ready]);

    useEffect(() => () => window.clearTimeout(swap.current), []);

    const go = (i: number) => {
        if (i === idx || switching.current) return;
        switching.current = true;
        // the old picture stays on screen until the next one's photograph is in
        const next = posters.current[slides[i].sid] ?? Promise.resolve();
        const patience = new Promise<void>((r) => window.setTimeout(r, 2500));
        void Promise.race([next, patience]).then(() => {
            setPrev(idx);
            setReady(false);
            setIdx(i);
            setCycle((c) => c + 1);
            window.clearTimeout(swap.current);
            swap.current = window.setTimeout(() => {
                setPrev(null);
                switching.current = false;
            }, 560);
        });
    };

    const timeline =
        count > 1 ? (
            <div
                className="slook__timeline"
                role="tablist"
                aria-label={t("Навігація по образах")}
                onMouseEnter={() => setPaused(true)}
                onMouseLeave={() => setPaused(false)}
            >
                {slides.map((s, i) => (
                    <button
                        key={s.sid}
                        type="button"
                        role="tab"
                        aria-selected={i === idx}
                        aria-label={`${i + 1} / ${count}`}
                        className={`slook__timeline-btn ${i === idx ? "is-active" : ""}`}
                        onClick={() => go(i)}
                    >
                        <span className="slook__timeline-line">
                            {i === idx && ready && (
                                <span
                                    key={`${idx}-${cycle}`}
                                    className="slook__timeline-fill"
                                    onAnimationEnd={() => go((idx + 1) % count)}
                                />
                            )}
                        </span>
                    </button>
                ))}
            </div>
        ) : null;

    return (
        <div id="hero" className={`home-hero-live ${paused ? "is-paused" : ""}`}>
            {prev !== null && slides[prev] && (
                <div className="home-hero-live__out" aria-hidden="true">
                    <HeroLabLive
                        key={`out-${slides[prev].sid}`}
                        maskDir={slides[prev].maskDir}
                        poster={slides[prev].poster}
                        posterLqip={slides[prev].posterLqip}
                        studioBg={slides[prev].studioBg}
                        models={slides[prev].models.map((m) => ({
                            ...m,
                            href: "/shop/yoga",
                            title: "MIND BODY",
                            sub: "",
                        }))}
                        mode={HOME_FX}
                    />
                </div>
            )}
            <HeroLabLive
                key={slide.sid}
                maskDir={slide.maskDir}
                poster={slide.poster}
                posterLqip={slide.posterLqip}
                onReady={() => setReady(true)}
                studioBg={slide.studioBg}
                models={models}
                mode={HOME_FX}
                overlayExtra={timeline}
            />
        </div>
    );
}
