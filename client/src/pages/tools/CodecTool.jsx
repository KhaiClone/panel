// Encode / Decode: text on the left, the encoded form on the right, both live —
// type in either box and the other follows. The codecs are in ./codecs.js;
// everything runs in the browser. ?c=<codec id> opens one directly (the
// Tools search links there).
import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Icon } from "../../components/ui";
import CopyButton from "./CopyButton";
import { CODECS, codecById, defaultOptions, parseInBase, runCodec, toBases } from "./codecs";

const MUTED = { margin: 0, fontSize: 12.5, color: "var(--text-muted)" };
const BOX = { width: "100%", minHeight: 220, resize: "vertical", fontSize: 13, lineHeight: 1.5 };

function Options({ codec, values, onChange }) {
    if (!codec.options?.length) return null;
    const set = (key, v) => onChange({ ...values, [key]: v });
    return (
        <div style={{ display: "flex", gap: 18, flexWrap: "wrap", alignItems: "center", fontSize: 13 }}>
            {codec.options.map((o) =>
                o.type === "toggle" ? (
                    <label key={o.key} style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer" }}>
                        <input type="checkbox" checked={!!values[o.key]} onChange={(e) => set(o.key, e.target.checked)} />
                        {o.label}
                    </label>
                ) : o.type === "select" ? (
                    <label key={o.key} style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <span style={{ color: "var(--text-muted)" }}>{o.label}</span>
                        <select className="input" value={values[o.key]} onChange={(e) => set(o.key, e.target.value)} style={{ width: "auto", padding: "4px 8px" }}>
                            {o.choices.map((c) => (
                                <option key={c.value} value={c.value}>{c.label}</option>
                            ))}
                        </select>
                    </label>
                ) : (
                    <label key={o.key} style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <span style={{ color: "var(--text-muted)" }}>{o.label}</span>
                        <input className="input" type="number" min={o.min} max={o.max} value={values[o.key]}
                            onChange={(e) => set(o.key, Math.min(o.max, Math.max(o.min, Number(e.target.value) || o.default)))} style={{ width: 80, padding: "4px 8px" }} />
                    </label>
                ),
            )}
        </div>
    );
}

function Pane({ label, value, onChange, readOnly, mono, error, warning, placeholder }) {
    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 6, minWidth: 0 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span className="label" style={{ margin: 0, flex: 1 }}>{label}</span>
                <CopyButton text={value} />
                {!readOnly && (
                    <button type="button" className="btn-ghost btn-sm" onClick={() => onChange("")} disabled={!value} title="Clear">
                        <Icon name="x" size={12} />
                    </button>
                )}
            </div>
            <textarea
                className={`input${mono ? " mono" : ""}`}
                value={value}
                readOnly={readOnly}
                onChange={(e) => onChange(e.target.value)}
                placeholder={placeholder}
                spellCheck={false}
                style={{ ...BOX, ...(error ? { borderColor: "var(--danger)" } : null), ...(readOnly ? { background: "var(--bg-surface)" } : null) }}
            />
            {error && <p style={{ margin: 0, fontSize: 12.5, color: "var(--danger)" }}>{error}</p>}
            {!error && warning && <p style={{ margin: 0, fontSize: 12.5, color: "var(--warning)" }}>{warning}</p>}
        </div>
    );
}

// ── Number bases ─────────────────────────────────────────────────────────────

const BASES = [
    { base: 2, label: "Binary" },
    { base: 8, label: "Octal" },
    { base: 10, label: "Decimal" },
    { base: 16, label: "Hex" },
];

function NumberBases() {
    const [input, setInput] = useState("255");
    const [from, setFrom] = useState(10);
    const [extra, setExtra] = useState(36);

    const result = useMemo(() => {
        if (!input.trim()) return { values: null, error: null };
        try {
            const n = parseInBase(input, from);
            return { values: toBases(n, extra), n, error: null };
        } catch (err) {
            return { values: null, error: err.message };
        }
    }, [input, from, extra]);

    const rows = [...BASES, ...(BASES.some((b) => b.base === extra) ? [] : [{ base: extra, label: `Base ${extra}` }])];
    const bits = result.n !== undefined && result.n >= 0n ? result.n.toString(2).length : null;

    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "flex-end" }}>
                <label style={{ display: "flex", flexDirection: "column", gap: 6, flex: "1 1 280px", minWidth: 0 }}>
                    <span className="label" style={{ margin: 0 }}>Number</span>
                    <input className="input mono" value={input} onChange={(e) => setInput(e.target.value)} spellCheck={false}
                        placeholder="255, 0xff, 0b1111_1111…" style={result.error ? { borderColor: "var(--danger)" } : undefined} />
                </label>
                <label style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    <span className="label" style={{ margin: 0 }}>Written in</span>
                    <select className="input" value={from} onChange={(e) => setFrom(Number(e.target.value))} style={{ width: "auto" }}>
                        {Array.from({ length: 35 }, (_, i) => i + 2).map((b) => (
                            <option key={b} value={b}>{BASES.find((x) => x.base === b)?.label || `Base ${b}`}{BASES.some((x) => x.base === b) ? ` (${b})` : ""}</option>
                        ))}
                    </select>
                </label>
                <label style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    <span className="label" style={{ margin: 0 }}>Also show base</span>
                    <input className="input" type="number" min={2} max={36} value={extra}
                        onChange={(e) => setExtra(Math.min(36, Math.max(2, Number(e.target.value) || 36)))} style={{ width: 90 }} />
                </label>
            </div>
            {result.error && <p style={{ margin: 0, fontSize: 12.5, color: "var(--danger)" }}>{result.error}</p>}
            {result.values && (
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    {rows.map(({ base, label }) => (
                        <div key={base} style={{ display: "flex", alignItems: "center", gap: 10 }}>
                            <span style={{ width: 90, flexShrink: 0, fontSize: 12.5, color: "var(--text-muted)" }}>{label}</span>
                            <input className="input mono" readOnly value={result.values[base]} onFocus={(e) => e.target.select()} style={{ flex: 1, minWidth: 0 }} />
                            <CopyButton text={result.values[base]} label="" />
                        </div>
                    ))}
                    {bits !== null && <p style={MUTED}>{bits} bit{bits === 1 ? "" : "s"}{bits <= 64 ? ` — fits in ${bits <= 8 ? 8 : bits <= 16 ? 16 : bits <= 32 ? 32 : 64}-bit` : ""}.</p>}
                </div>
            )}
        </div>
    );
}

// ── The tool ─────────────────────────────────────────────────────────────────

export default function CodecTool() {
    const [params, setParams] = useSearchParams();
    const codec = codecById(params.get("c")) || CODECS[0];
    const [optionsBy, setOptionsBy] = useState({}); // codec id → options, kept while switching
    const options = optionsBy[codec.id] || defaultOptions(codec);
    const [text, setText] = useState("");
    const [encoded, setEncoded] = useState("");
    const [last, setLast] = useState("text"); // which box the user typed in
    // An error is about the box being read (from); a warning, about the box written.
    const [problem, setProblem] = useState({ from: "text", error: null, warning: null });

    const pick = (id) => setParams(id === CODECS[0].id ? {} : { c: id }, { replace: true });

    // Recompute the other box from the one last typed in.
    useEffect(() => {
        if (codec.custom) return;
        const from = codec.decodeOnly ? "encoded" : last;
        if (from === "text") {
            const r = runCodec(codec, "encode", text, options);
            if (!r.error) setEncoded(r.value);
            setProblem({ from, error: r.error, warning: r.warning });
        } else {
            const r = runCodec(codec, "decode", encoded, options);
            // A box being typed that cannot be read yet leaves the other one as it was.
            if (!r.error) setText(r.value);
            setProblem({ from, error: encoded.trim() ? r.error : null, warning: r.warning });
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [codec.id, JSON.stringify(options), last === "text" ? text : encoded, last]);

    const onText = (v) => {
        setLast("text");
        setText(v);
    };
    const onEncoded = (v) => {
        setLast("encoded");
        setEncoded(v);
    };

    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            <div className="card" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    {CODECS.map((c) => (
                        <button key={c.id} type="button" className={`chip${c.id === codec.id ? " active" : ""}`} onClick={() => pick(c.id)} title={c.description}>
                            {c.name}
                        </button>
                    ))}
                </div>
                <p style={MUTED}>{codec.description}</p>
                <Options codec={codec} values={options} onChange={(v) => setOptionsBy((m) => ({ ...m, [codec.id]: v }))} />
            </div>

            <div className="card">
                {codec.custom ? (
                    <NumberBases />
                ) : (
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))", gap: 16 }}>
                        <Pane
                            label={codec.decodeOnly ? "Decoded" : "Text"}
                            value={text}
                            onChange={onText}
                            readOnly={codec.decodeOnly}
                            mono={codec.decodeOnly}
                            error={problem.from === "text" ? problem.error : null}
                            warning={problem.from === "encoded" ? problem.warning : null}
                            placeholder={codec.decodeOnly ? "" : "Type or paste text…"}
                        />
                        <Pane
                            label={codec.decodeOnly ? "Token" : codec.name}
                            value={encoded}
                            onChange={onEncoded}
                            mono
                            error={problem.from === "encoded" ? problem.error : null}
                            warning={problem.from === "text" ? problem.warning : null}
                            placeholder={codec.decodeOnly ? "Paste a token…" : `Or paste ${codec.name} here to decode it…`}
                        />
                    </div>
                )}
            </div>
        </div>
    );
}
