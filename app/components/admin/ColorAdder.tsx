import { useMemo, useState } from "react";
import { searchColors, type ColorHit } from "../../utils/color-search";

/**
 * «Додати колір»: type a colour the way it comes to mind — blue, синій, бірюзовий,
 * #1f6f8b, rgb(31,111,139) — and pick it from the list, or pick any shade by eye
 * with the round picker. The list shows the swatch, the Ukrainian name shoppers
 * will see, and the English / Russian name, so it is easy to find in any language.
 */
export function ColorAdder({ onPick }: { onPick: (hit: ColorHit) => void }) {
    const [q, setQ] = useState("");
    const [open, setOpen] = useState(false);
    const [active, setActive] = useState(0);
    const hits = useMemo(() => searchColors(q, 8), [q]);

    const choose = (h: ColorHit | undefined) => {
        if (!h) return;
        onPick(h);
        setQ("");
        setOpen(false);
        setActive(0);
    };

    return (
        <div style={{ position: "relative", display: "flex", gap: 8, alignItems: "center" }}>
            <input
                type="color"
                aria-label="Вибрати відтінок на палітрі"
                title="Вибрати відтінок на палітрі"
                value={hits[0]?.hex ?? "#888888"}
                onChange={(e) => {
                    setQ(e.target.value);
                    setOpen(true);
                    setActive(0);
                }}
                style={{
                    width: 42,
                    height: 38,
                    padding: 0,
                    border: "1px solid rgba(255,255,255,0.2)",
                    borderRadius: 8,
                    background: "transparent",
                    cursor: "pointer",
                    flexShrink: 0,
                }}
            />
            <div style={{ position: "relative", flex: 1, minWidth: 200 }}>
                <input
                    role="combobox"
                    aria-expanded={open && hits.length > 0}
                    aria-controls="color-adder-list"
                    aria-label="Додати колір"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="Додати колір: blue, рожевий, бирюзовый, #1f6f8b …"
                    value={q}
                    onChange={(e) => {
                        setQ(e.target.value);
                        setOpen(true);
                        setActive(0);
                    }}
                    onFocus={() => setOpen(true)}
                    onBlur={() => window.setTimeout(() => setOpen(false), 120)}
                    onKeyDown={(e) => {
                        if (e.key === "ArrowDown") {
                            e.preventDefault();
                            setOpen(true);
                            setActive((a) => Math.min(a + 1, hits.length - 1));
                        } else if (e.key === "ArrowUp") {
                            e.preventDefault();
                            setActive((a) => Math.max(a - 1, 0));
                        } else if (e.key === "Enter") {
                            e.preventDefault();
                            choose(hits[active]);
                        } else if (e.key === "Escape") {
                            setOpen(false);
                        }
                    }}
                    style={{
                        width: "100%",
                        background: "#0f1216",
                        border: "1px solid rgba(255,255,255,0.14)",
                        color: "#fff",
                        borderRadius: 8,
                        padding: "10px 14px",
                        fontSize: 13,
                        outline: "none",
                    }}
                />
                {open && q.trim() !== "" && (
                    <ul
                        id="color-adder-list"
                        role="listbox"
                        style={{
                            position: "absolute",
                            zIndex: 30,
                            left: 0,
                            right: 0,
                            top: "calc(100% + 4px)",
                            margin: 0,
                            padding: 4,
                            listStyle: "none",
                            background: "#12161c",
                            border: "1px solid rgba(255,255,255,0.14)",
                            borderRadius: 10,
                            boxShadow: "0 12px 32px rgba(0,0,0,0.5)",
                            maxHeight: 320,
                            overflowY: "auto",
                        }}
                    >
                        {hits.length === 0 && (
                            <li style={{ padding: "10px 12px", fontSize: 13, color: "#94a3b8" }}>
                                Не знайшли такий колір. Спробуйте англійською, російською або
                                введіть код (#1f6f8b), або виберіть відтінок на палітрі зліва.
                            </li>
                        )}
                        {hits.map((h, i) => (
                            <li
                                key={`${h.code}-${i}`}
                                role="option"
                                aria-selected={i === active}
                                onMouseDown={(e) => {
                                    e.preventDefault();
                                    choose(h);
                                }}
                                onMouseEnter={() => setActive(i)}
                                style={{
                                    display: "flex",
                                    alignItems: "center",
                                    gap: 10,
                                    padding: "7px 10px",
                                    borderRadius: 8,
                                    cursor: "pointer",
                                    background: i === active ? "rgba(94,234,212,0.12)" : "none",
                                }}
                            >
                                <span
                                    style={{
                                        width: 22,
                                        height: 22,
                                        borderRadius: "50%",
                                        background: h.hex,
                                        border: "1px solid rgba(255,255,255,0.3)",
                                        flexShrink: 0,
                                    }}
                                />
                                <span style={{ color: "#fff", fontSize: 14, fontWeight: 600 }}>
                                    {h.label}
                                </span>
                                <span style={{ color: "#64748b", fontSize: 12 }}>{h.hint}</span>
                                {h.palette && (
                                    <span
                                        style={{
                                            marginLeft: "auto",
                                            fontSize: 10,
                                            color: "#5eead4",
                                            textTransform: "uppercase",
                                            letterSpacing: 0.4,
                                        }}
                                    >
                                        колір магазину
                                    </span>
                                )}
                            </li>
                        ))}
                    </ul>
                )}
            </div>
        </div>
    );
}
