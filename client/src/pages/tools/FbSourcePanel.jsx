// Video downloader → "From page source": Facebook posts the panel cannot open
// (private groups, only members see them). The owner pastes the page source or
// picks a saved page; ./fbSource.js reads the video links out of it HERE, in
// the browser — the source holds the owner's Facebook session, so it never
// leaves the browser. Only the chosen fbcdn.net links go to the panel
// (POST /api/tools/video/direct), which downloads them and joins picture and
// sound. Nothing is kept (Tools keep no data).
import { useRef, useState } from "react";
import api from "../../api/client";
import { Icon, Notice } from "../../components/ui";
import { fmtBytes } from "../panel/format";
import { choicesFrom, expiresAt, parsePageSource, titleOf } from "./fbSource";

const MUTED = { margin: 0, fontSize: 12.5, color: "var(--text-muted)" };
const MAX_FILE = 60 * 1024 * 1024;

const vnTime = (ms) => new Date(ms).toLocaleString("en-GB", { timeZone: "Asia/Ho_Chi_Minh", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export default function FbSourcePanel({ onStarted }) {
    const [found, setFound] = useState(null); // { choices, markers, size, expiresAt }
    const [title, setTitle] = useState("");
    const [busy, setBusy] = useState(null);
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
    const fileInput = useRef(null);

    const read = (text) => {
        setError("");
        setNotice("");
        const f = parsePageSource(text);
        const links = [...f.progressive, ...f.video, ...f.audio].map((x) => expiresAt(x.url)).filter(Boolean);
        setFound({ choices: choicesFrom(f), markers: f.markers, size: text.length, expiresAt: links.length ? Math.min(...links) : null });
        setTitle(titleOf(text));
    };

    // Pasted text is read straight away and never put in the box: a page source is megabytes.
    const onPaste = (e) => {
        e.preventDefault();
        const text = e.clipboardData?.getData("text/plain") || "";
        if (!text.trim()) return setError("The clipboard is empty — copy the page source first.");
        read(text);
    };

    const onFile = async (e) => {
        const file = e.target.files?.[0];
        e.target.value = "";
        if (!file) return;
        if (file.size > MAX_FILE) return setError(`That file is ${fmtBytes(file.size)} — a saved Facebook page is a few MB.`);
        read(await file.text());
    };

    const start = async (choice) => {
        setBusy(choice.id);
        setError("");
        setNotice("");
        try {
            await api.post("/tools/video/direct", { parts: choice.parts, title: title.trim() || "Facebook video", label: choice.label });
            setNotice(`Added to the downloads below: ${choice.label}.`);
            onStarted?.();
        } catch (err) {
            setError(err.response?.data?.error || "Could not start the download");
        } finally {
            setBusy(null);
        }
    };

    const expired = found?.expiresAt && found.expiresAt < Date.now();
    const seen = found ? Object.entries(found.markers) : [];

    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 13 }}>
                <span style={{ fontWeight: 600 }}>For a post the panel cannot open — a private group only members see:</span>
                <ol style={{ margin: 0, paddingLeft: 20, listStyle: "decimal", display: "flex", flexDirection: "column", gap: 4, color: "var(--text-muted)" }}>
                    <li>Open the post on facebook.com in your browser, signed in. If the video does not show, play it once.</li>
                    <li>Press <span className="mono">Ctrl+U</span> (or right-click → View page source), then <span className="mono">Ctrl+A</span> and <span className="mono">Ctrl+C</span>.</li>
                    <li>Click the box below and press <span className="mono">Ctrl+V</span> — or save the page (<span className="mono">Ctrl+S</span>) and choose the file.</li>
                </ol>
                <p style={{ ...MUTED, fontSize: 11.5 }}>
                    The page source holds your Facebook session, so it is read here in your browser and never sent to the panel — only the video links found in it are.
                </p>
            </div>

            <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "stretch" }}>
                <textarea
                    className="input mono"
                    value=""
                    onChange={() => {}}
                    onPaste={onPaste}
                    placeholder="Click here and press Ctrl+V to paste the page source"
                    spellCheck={false}
                    aria-label="Paste the page source"
                    style={{ flex: "1 1 320px", minHeight: 72, resize: "none", fontSize: 12.5 }}
                />
                <div style={{ display: "flex", flexDirection: "column", gap: 6, justifyContent: "center" }}>
                    <input ref={fileInput} type="file" accept=".html,.htm,.mhtml,.mht,.txt" onChange={onFile} style={{ display: "none" }} />
                    <button type="button" className="btn-ghost" onClick={() => fileInput.current?.click()}>
                        <Icon name="upload" size={14} /> Choose a saved page
                    </button>
                    <span style={{ ...MUTED, fontSize: 11.5 }}>.html, .mhtml or .txt</span>
                </div>
            </div>

            {error && <Notice tone="danger">{error}</Notice>}
            {notice && <Notice tone="success">{notice}</Notice>}

            {found && (
                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                    <p style={MUTED}>
                        Read {fmtBytes(found.size)} of page source — {found.choices.length ? `${found.choices.length} way${found.choices.length > 1 ? "s" : ""} to download` : "no video found"}.
                        {found.expiresAt && !expired && <> The links stop working around {vnTime(found.expiresAt)} (VN time).</>}
                    </p>
                    {expired && <Notice tone="warning">These links have already expired — open the post again and copy a fresh page source.</Notice>}

                    {found.choices.length > 0 ? (
                        <>
                            <label style={{ display: "flex", flexDirection: "column", gap: 6, maxWidth: 520 }}>
                                <span className="label" style={{ margin: 0 }}>File name</span>
                                <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Facebook video" />
                            </label>
                            <div style={{ display: "flex", flexDirection: "column", gap: 0 }}>
                                {found.choices.map((c) => (
                                    <div key={c.id} style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 0", borderTop: "1px solid var(--border)", flexWrap: "wrap" }}>
                                        <div style={{ flex: "1 1 220px", minWidth: 0 }}>
                                            <div style={{ fontSize: 13.5, fontWeight: 600 }}>{c.label}</div>
                                            <div style={{ ...MUTED, fontSize: 12 }}>{c.note}</div>
                                        </div>
                                        <button type="button" className="btn-primary btn-sm" onClick={() => start(c)} disabled={!!busy}>
                                            <Icon name="download" size={12} /> {busy === c.id ? "Starting…" : "Download on the panel"}
                                        </button>
                                        {c.parts.length === 1 && (
                                            // When Facebook refuses the panel's machine: your browser fetches it itself.
                                            <a href={c.parts[0].url} target="_blank" rel="noreferrer noopener" className="btn-ghost btn-sm" style={{ textDecoration: "none" }} title="Opens the video in your browser — save it from there">
                                                <Icon name="externalLink" size={12} /> Open link
                                            </a>
                                        )}
                                    </div>
                                ))}
                            </div>
                        </>
                    ) : (
                        <Notice tone="warning">
                            No video link in this page source.{" "}
                            {seen.length
                                ? `It mentions ${seen.map(([k, n]) => `${k} ×${n}`).join(", ")} but none led to a Facebook video file — the page may have loaded without the video; play it once and copy the source again.`
                                : "It has none of the markers Facebook puts around videos — copy the source of the post's own page (open the post, not the group feed)."}
                        </Notice>
                    )}
                </div>
            )}
        </div>
    );
}
