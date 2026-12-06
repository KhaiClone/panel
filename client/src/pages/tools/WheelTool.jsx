// Name wheel: a spinning wheel that picks one name at random — giveaways,
// lucky draws, who goes next. The winner is drawn first with crypto randomness
// (./wheel.js) and the wheel is then turned to land on it, so the show cannot
// change the odds. Everything runs in the browser; the list, the options and
// the results are kept in localStorage.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "../../components/ui";
import CopyButton from "./CopyButton";
import { MAX_ENTRIES, dedupe, easeOut, parseEntries, randomInt, shuffle, sliceAt, targetRotation } from "./wheel";

const STORE_KEY = "tools.wheel";
const MUTED = { margin: 0, fontSize: 12.5, color: "var(--text-muted)" };
const DURATIONS = [3, 5, 8, 12, 20];
const DEFAULT_TEXT = ["Option A", "Option B", "Option C", "Option D", "Option E", "Option F"].join("\n");

// Slice colours. A canvas cannot read CSS tokens per slice, and a wheel needs
// many distinct, saturated colours that hold white text in both themes.
const PALETTE = ["#e11d48", "#f59e0b", "#10b981", "#3b82f6", "#8b5cf6", "#ec4899", "#14b8a6", "#f97316", "#6366f1", "#84cc16", "#06b6d4", "#d946ef"];
const colourOf = (i, n) => {
    let c = i % PALETTE.length;
    // The last slice touches the first: never the same colour side by side.
    if (n > 1 && i === n - 1 && c === 0) c = 1 + (i % (PALETTE.length - 1));
    return PALETTE[c];
};

const load = () => {
    try {
        return JSON.parse(localStorage.getItem(STORE_KEY) || "null") || {};
    } catch {
        return {};
    }
};

// ── Sound: tiny WebAudio blips, no files ────────────────────────────────────

let audio = null;
const ctxAudio = () => {
    try {
        audio ??= new (window.AudioContext || window.webkitAudioContext)();
        return audio;
    } catch {
        return null;
    }
};
const blip = (freq, at = 0, length = 0.03, volume = 0.05, type = "square") => {
    const a = ctxAudio();
    if (!a) return;
    const t = a.currentTime + at;
    const osc = a.createOscillator();
    const gain = a.createGain();
    osc.type = type;
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(volume, t);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + length);
    osc.connect(gain).connect(a.destination);
    osc.start(t);
    osc.stop(t + length + 0.02);
};
const tick = () => blip(1700, 0, 0.025, 0.04);
const fanfare = () => [523, 659, 784, 1047].forEach((f, i) => blip(f, i * 0.12, 0.25, 0.08, "triangle"));

// ── Drawing ─────────────────────────────────────────────────────────────────

/** The wheel at rest (rotation 0) on its own canvas, redrawn only when the names or size change. */
const drawWheel = (names, sizePx) => {
    const c = document.createElement("canvas");
    c.width = c.height = sizePx;
    const g = c.getContext("2d");
    const R = sizePx / 2;
    const n = names.length;
    g.translate(R, R);
    if (!n) {
        g.fillStyle = "#64748b";
        g.beginPath();
        g.arc(0, 0, R - 4, 0, Math.PI * 2);
        g.fill();
        return c;
    }
    const seg = (Math.PI * 2) / n;
    const fontPx = Math.max(0, Math.min(R * 0.085, ((R * seg) / 1.6) * 0.9));
    for (let i = 0; i < n; i++) {
        const a0 = -Math.PI / 2 + i * seg;
        g.beginPath();
        g.moveTo(0, 0);
        g.arc(0, 0, R - 4, a0, a0 + seg);
        g.closePath();
        g.fillStyle = colourOf(i, n);
        g.fill();
        if (n <= 120) {
            g.strokeStyle = "rgba(255,255,255,0.35)";
            g.lineWidth = Math.max(1, sizePx / 600);
            g.stroke();
        }
        // The name along the middle of its slice, read from the rim inwards.
        if (fontPx >= 7) {
            g.save();
            g.rotate(a0 + seg / 2);
            g.font = `600 ${fontPx}px system-ui, sans-serif`;
            g.textAlign = "right";
            g.textBaseline = "middle";
            g.fillStyle = "#ffffff";
            g.shadowColor = "rgba(0,0,0,0.35)";
            g.shadowBlur = fontPx / 4;
            const maxW = R * 0.68;
            let label = names[i];
            if (g.measureText(label).width > maxW) {
                while (label.length > 1 && g.measureText(`${label}…`).width > maxW) label = label.slice(0, -1);
                label = `${label}…`;
            }
            g.fillText(label, R - 4 - fontPx * 0.8, 0);
            g.restore();
        }
    }
    // Rim.
    g.beginPath();
    g.arc(0, 0, R - 4, 0, Math.PI * 2);
    g.lineWidth = Math.max(3, sizePx / 140);
    g.strokeStyle = "rgba(255,255,255,0.9)";
    g.stroke();
    return c;
};

// ── Confetti ────────────────────────────────────────────────────────────────

const confetti = (canvas) => {
    if (!canvas) return;
    const g = canvas.getContext("2d");
    const W = (canvas.width = canvas.offsetWidth);
    const H = (canvas.height = canvas.offsetHeight);
    const parts = Array.from({ length: 160 }, () => ({
        x: W / 2,
        y: H / 2,
        vx: (Math.random() - 0.5) * 14,
        vy: -Math.random() * 13 - 3,
        s: 5 + Math.random() * 5,
        r: Math.random() * Math.PI,
        vr: (Math.random() - 0.5) * 0.4,
        c: PALETTE[Math.floor(Math.random() * PALETTE.length)],
    }));
    const t0 = performance.now();
    const frame = (now) => {
        const t = (now - t0) / 1000;
        g.clearRect(0, 0, W, H);
        if (t > 3) return;
        for (const p of parts) {
            p.vy += 0.35;
            p.x += p.vx;
            p.y += p.vy;
            p.r += p.vr;
            g.save();
            g.translate(p.x, p.y);
            g.rotate(p.r);
            g.globalAlpha = Math.max(0, 1 - t / 3);
            g.fillStyle = p.c;
            g.fillRect(-p.s / 2, -p.s / 4, p.s, p.s / 2);
            g.restore();
        }
        requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
};

// ── The tool ────────────────────────────────────────────────────────────────

export default function WheelTool() {
    const saved = useRef(load()).current;
    const [text, setText] = useState(saved.text ?? DEFAULT_TEXT);
    const [results, setResults] = useState(Array.isArray(saved.results) ? saved.results : []);
    const [duration, setDuration] = useState(DURATIONS.includes(saved.duration) ? saved.duration : 5);
    const [autoRemove, setAutoRemove] = useState(!!saved.autoRemove);
    const [sound, setSound] = useState(saved.sound !== false);
    const [tab, setTab] = useState("entries");
    const [spinning, setSpinning] = useState(false);
    const [winner, setWinner] = useState(null); // { name, removed }
    const [size, setSize] = useState(480);
    const [fullscreen, setFullscreen] = useState(false);

    const names = useMemo(() => parseEntries(text), [text]);
    const stage = useRef(null);
    const canvas = useRef(null);
    const party = useRef(null);
    const rotation = useRef(0);
    const wheelImg = useRef(null);
    const spinningRef = useRef(false);
    const spinRef = useRef(() => {}); // the latest spin(), for calls made after a re-render
    const lastTick = useRef(0);

    useEffect(() => {
        localStorage.setItem(STORE_KEY, JSON.stringify({ text, results: results.slice(0, 200), duration, autoRemove, sound }));
    }, [text, results, duration, autoRemove, sound]);

    // The wheel fills its box, up to 640px.
    useEffect(() => {
        const el = stage.current;
        if (!el) return undefined;
        const ro = new ResizeObserver(([e]) => setSize(Math.max(240, Math.min(fullscreen ? 900 : 640, Math.floor(Math.min(e.contentRect.width, fullscreen ? e.contentRect.height - 40 : 9999))))));
        ro.observe(el);
        return () => ro.disconnect();
    }, [fullscreen]);

    useEffect(() => {
        const on = () => setFullscreen(document.fullscreenElement === stage.current);
        document.addEventListener("fullscreenchange", on);
        return () => document.removeEventListener("fullscreenchange", on);
    }, []);

    const draw = useCallback(() => {
        const c = canvas.current;
        if (!c || !wheelImg.current) return;
        const dpr = window.devicePixelRatio || 1;
        const px = Math.round(size * dpr);
        if (c.width !== px) c.width = c.height = px;
        const g = c.getContext("2d");
        const R = px / 2;
        g.clearRect(0, 0, px, px);
        g.save();
        g.translate(R, R);
        g.rotate(rotation.current);
        g.drawImage(wheelImg.current, -R, -R, px, px);
        g.restore();
        // Hub — press to spin.
        g.beginPath();
        g.arc(R, R, R * 0.13, 0, Math.PI * 2);
        g.fillStyle = "#ffffff";
        g.shadowColor = "rgba(0,0,0,0.3)";
        g.shadowBlur = R * 0.04;
        g.fill();
        g.shadowBlur = 0;
        g.fillStyle = "#0f172a";
        g.font = `700 ${R * 0.06}px system-ui, sans-serif`;
        g.textAlign = "center";
        g.textBaseline = "middle";
        g.fillText(spinningRef.current ? "…" : "SPIN", R, R);
        // Pointer at the top, pointing down into the wheel.
        const w = R * 0.07;
        g.beginPath();
        g.moveTo(R - w, 2);
        g.lineTo(R + w, 2);
        g.lineTo(R, w * 2.2);
        g.closePath();
        g.fillStyle = "#f8fafc";
        g.strokeStyle = "#0f172a";
        g.lineWidth = Math.max(2, R / 120);
        g.fill();
        g.stroke();
    }, [size]);

    useEffect(() => {
        const dpr = window.devicePixelRatio || 1;
        wheelImg.current = drawWheel(names, Math.round(size * dpr));
        draw();
    }, [names, size, draw]);

    const removeOne = (name) => {
        const lines = text.split(/\r?\n/);
        const i = lines.findIndex((l) => l.trim() === name);
        if (i >= 0) lines.splice(i, 1);
        setText(lines.join("\n"));
    };

    const spin = () => {
        if (spinningRef.current || !names.length) return;
        setWinner(null);
        const n = names.length;
        const index = randomInt(n);
        const start = rotation.current;
        const end = targetRotation(start, index, n, { turns: Math.max(3, Math.round(duration * 1.3)) });
        const ms = duration * 1000;
        const t0 = performance.now();
        let last = sliceAt(start, n);
        spinningRef.current = true;
        setSpinning(true);
        if (sound) ctxAudio()?.resume?.();
        const frame = (now) => {
            const t = Math.min(1, (now - t0) / ms);
            rotation.current = start + (end - start) * easeOut(t);
            const under = sliceAt(rotation.current, n);
            if (under !== last) {
                last = under;
                // One tick per slice, but not a buzz when hundreds of slices fly past.
                if (sound && now - lastTick.current > 35) {
                    lastTick.current = now;
                    tick();
                }
            }
            draw();
            if (t < 1) return requestAnimationFrame(frame);
            rotation.current = end % (Math.PI * 2);
            spinningRef.current = false;
            setSpinning(false);
            draw();
            const name = names[index];
            setResults((r) => [{ name, at: Date.now() }, ...r].slice(0, 200));
            if (autoRemove) removeOne(name);
            setWinner({ name, removed: autoRemove });
            if (sound) fanfare();
            confetti(party.current);
        };
        requestAnimationFrame(frame);
    };
    spinRef.current = spin;

    // Ctrl+Enter spins from anywhere on the page.
    useEffect(() => {
        const onKey = (e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                e.preventDefault();
                spin();
            }
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    });

    const toggleFullscreen = () => {
        if (document.fullscreenElement) document.exitFullscreen();
        else stage.current?.requestFullscreen?.();
    };

    const edit = (fn) => setText(fn(names).join("\n"));

    return (
        <div style={{ display: "flex", gap: 16, flexWrap: "wrap", alignItems: "flex-start" }}>
            <div className="card" style={{ flex: "1 1 460px", minWidth: 0, display: "flex", flexDirection: "column", gap: 12 }}>
                <div ref={stage} style={{ position: "relative", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 12, background: fullscreen ? "var(--bg)" : undefined, padding: fullscreen ? 20 : 0 }}>
                    <canvas
                        ref={canvas}
                        tabIndex={0}
                        role="button"
                        aria-label="Spin the wheel"
                        onClick={spin}
                        onKeyDown={(e) => (e.key === " " || e.key === "Enter") && (e.preventDefault(), spin())}
                        style={{ width: size, height: size, cursor: spinning || !names.length ? "default" : "pointer", outline: "none", borderRadius: "50%" }}
                    />
                    <canvas ref={party} style={{ position: "absolute", inset: 0, width: "100%", height: "100%", pointerEvents: "none" }} />
                    {winner && (
                        // Centred by a flex layer: .slide-up animates transform, which would wipe a translate(-50%) on the card.
                        <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", pointerEvents: "none" }}>
                        <div className="card slide-up" style={{ pointerEvents: "auto", minWidth: 280, maxWidth: "90%", textAlign: "center", boxShadow: "var(--shadow-popover)", display: "flex", flexDirection: "column", gap: 12 }}>
                            <p style={{ ...MUTED, fontSize: 13 }}>The wheel picked</p>
                            <div style={{ fontSize: 28, fontWeight: 700, overflowWrap: "anywhere" }}>{winner.name}</div>
                            {winner.removed && <p style={MUTED}>Taken off the wheel.</p>}
                            <div style={{ display: "flex", gap: 8, justifyContent: "center", flexWrap: "wrap" }}>
                                {!winner.removed && (
                                    <button type="button" className="btn-ghost btn-sm" onClick={() => {
                                        removeOne(winner.name);
                                        setWinner(null);
                                    }}>
                                        <Icon name="trash" size={12} /> Remove from the wheel
                                    </button>
                                )}
                                <button type="button" className="btn-primary btn-sm" onClick={() => {
                                    setWinner(null);
                                    // After the re-render: a winner just taken off must not be on the next spin.
                                    setTimeout(() => spinRef.current(), 0);
                                }} disabled={!names.length}>
                                    <Icon name="restart" size={12} /> Spin again
                                </button>
                                <button type="button" className="btn-ghost btn-sm" onClick={() => setWinner(null)}>Close</button>
                            </div>
                        </div>
                        </div>
                    )}
                </div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", justifyContent: "center" }}>
                    <button type="button" className="btn-primary" onClick={spin} disabled={spinning || !names.length}>
                        <Icon name="play" size={14} /> {spinning ? "Spinning…" : "Spin"}
                    </button>
                    <button type="button" className="btn-ghost" onClick={toggleFullscreen} title="Full screen — for sharing your screen">
                        <Icon name="externalLink" size={14} /> Full screen
                    </button>
                    <span style={MUTED}>or click the wheel · Ctrl+Enter</span>
                </div>
            </div>

            <div className="card" style={{ flex: "1 1 320px", maxWidth: 440, display: "flex", flexDirection: "column", gap: 12 }}>
                <div className="tab-bar">
                    <button type="button" className={`tab-item${tab === "entries" ? " active" : ""}`} onClick={() => setTab("entries")} style={{ flex: 1 }}>
                        Names ({names.length})
                    </button>
                    <button type="button" className={`tab-item${tab === "results" ? " active" : ""}`} onClick={() => setTab("results")} style={{ flex: 1 }}>
                        Results ({results.length})
                    </button>
                </div>

                {tab === "entries" ? (
                    <>
                        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                            <button type="button" className="btn-ghost btn-sm" disabled={spinning || names.length < 2} onClick={() => edit((l) => shuffle(l))}>
                                <Icon name="refresh" size={12} /> Shuffle
                            </button>
                            <button type="button" className="btn-ghost btn-sm" disabled={spinning || names.length < 2} onClick={() => edit((l) => [...l].sort((a, b) => a.localeCompare(b)))}>
                                <Icon name="arrowDown" size={12} /> Sort
                            </button>
                            <button type="button" className="btn-ghost btn-sm" disabled={spinning || dedupe(names).length === names.length} onClick={() => edit(dedupe)}>
                                <Icon name="copy" size={12} /> Remove duplicates
                            </button>
                            <button type="button" className="btn-ghost btn-sm" disabled={spinning || !text} onClick={() => setText("")}>
                                <Icon name="x" size={12} /> Clear
                            </button>
                        </div>
                        <textarea
                            className="input"
                            value={text}
                            onChange={(e) => setText(e.target.value)}
                            readOnly={spinning}
                            placeholder={"One name per line\nAn\nBinh\nChi"}
                            spellCheck={false}
                            style={{ minHeight: 320, resize: "vertical", fontSize: 13.5, lineHeight: 1.6 }}
                        />
                        <p style={{ ...MUTED, fontSize: 11.5 }}>
                            One per line, up to {MAX_ENTRIES}. A name twice is twice as likely. The pick is made with your browser's cryptographic random numbers before the wheel turns.
                        </p>
                        <div style={{ display: "flex", flexDirection: "column", gap: 10, fontSize: 13 }}>
                            <label style={{ display: "flex", alignItems: "center", gap: 8 }}>
                                <span style={{ color: "var(--text-muted)" }}>Spin time</span>
                                <select className="input" value={duration} onChange={(e) => setDuration(Number(e.target.value))} disabled={spinning} style={{ width: "auto", padding: "4px 8px" }}>
                                    {DURATIONS.map((d) => (
                                        <option key={d} value={d}>{d} seconds</option>
                                    ))}
                                </select>
                            </label>
                            <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer", width: "fit-content" }}>
                                <input type="checkbox" checked={autoRemove} onChange={(e) => setAutoRemove(e.target.checked)} />
                                Take the winner off the wheel
                            </label>
                            <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer", width: "fit-content" }}>
                                <input type="checkbox" checked={sound} onChange={(e) => setSound(e.target.checked)} />
                                Sound
                            </label>
                        </div>
                    </>
                ) : (
                    <>
                        <div style={{ display: "flex", gap: 6 }}>
                            <CopyButton text={results.map((r) => r.name).join("\n")} label="Copy names" />
                            <button type="button" className="btn-ghost btn-sm" disabled={!results.length} onClick={() => setResults([])}>
                                <Icon name="x" size={12} /> Clear
                            </button>
                        </div>
                        {results.length ? (
                            <div style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: 460, overflowY: "auto", fontSize: 13.5 }}>
                                {results.map((r, i) => (
                                    <div key={`${r.at}-${i}`} style={{ display: "flex", gap: 8, alignItems: "baseline", overflowWrap: "anywhere" }}>
                                        <span className="mono" style={{ color: "var(--text-dim)", fontSize: 12, minWidth: 34 }}>#{results.length - i}</span>
                                        <span style={{ fontWeight: 600, flex: 1 }}>{r.name}</span>
                                        <span style={{ color: "var(--text-dim)", fontSize: 12 }}>
                                            {new Date(r.at).toLocaleTimeString("en-GB", { timeZone: "Asia/Ho_Chi_Minh" })}
                                        </span>
                                    </div>
                                ))}
                            </div>
                        ) : (
                            <p style={MUTED}>Nobody picked yet.</p>
                        )}
                        <p style={{ ...MUTED, fontSize: 11.5 }}>Newest first; #1 is the first pick. Times in Vietnam.</p>
                    </>
                )}
            </div>
        </div>
    );
}
