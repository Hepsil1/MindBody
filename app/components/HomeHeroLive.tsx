import { useEffect, useMemo, useRef, useState } from "react";
import HeroLabLive, { type LiveMode, type LiveModel } from "./HeroLabLive";
import { useI18n } from "../i18n";
import "../styles/single-look.css";
import "../styles/home-hero-live.css";

export type HomeLabModel = Omit<LiveModel, "href" | "title" | "sub">;
export interface HomeLabSlide {
    sid: string;
    /** /hero/lab/<sid>__c — plate, cut-outs, outfit and silhouette layers */
    maskDir: string;
    /** the finished photograph of the slide (/hero/masters/v4_<sid>): shown while the layers load */
    poster: string;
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
    const [fading, setFading] = useState(false);
    /** this slide's layers are decoded: only then does the 7 s dash start and the effect play */
    const [ready, setReady] = useState(false);
    const swap = useRef<number>(0);
    const count = slides.length;
    const slide = slides[Math.min(idx, count - 1)];

    const models = useMemo<LiveModel[]>(
        () => slide.models.map((m) => ({ ...m, href: "/shop/yoga", title: "MIND BODY", sub: "" })),
        [slide],
    );

    // the other slides' layers are fetched while this one plays, so the switch never shows an empty wall
    useEffect(() => {
        const imgs: HTMLImageElement[] = [];
        slides.forEach((s, i) => {
            if (i === idx) return;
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
    }, [slides, idx]);

    useEffect(() => () => window.clearTimeout(swap.current), []);

    const go = (i: number) => {
        if (i === idx) return;
        window.clearTimeout(swap.current);
        setFading(true);
        swap.current = window.setTimeout(() => {
            setReady(false);
            setIdx(i);
            setCycle((c) => c + 1);
            setFading(false);
        }, 260);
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
        <div
            id="hero"
            className={`home-hero-live ${fading ? "is-fading" : ""} ${paused ? "is-paused" : ""}`}
        >
            <HeroLabLive
                key={slide.sid}
                maskDir={slide.maskDir}
                poster={slide.poster}
                onReady={() => setReady(true)}
                studioBg={slide.studioBg}
                models={models}
                mode={HOME_FX}
                overlayExtra={timeline}
            />
        </div>
    );
}
