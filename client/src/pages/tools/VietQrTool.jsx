// VietQR: a bank-transfer QR any Vietnamese bank app scans — bank, account,
// optional amount and note. The payload is built in ./vietqr.js (the same way
// ArnTo-Auto builds its QR) and drawn here with the qrcode package; nothing
// leaves the browser except the bank list (GET /api/tools/vietqr/banks).
// Rule 36: never img.vietqr.io's pictures.
import { useEffect, useMemo, useRef, useState } from "react";
import QRCode from "qrcode";
import api from "../../api/client";
import { Field, Icon, Notice, StatusBadge } from "../../components/ui";
import { money } from "../../utils/format";
import CopyButton from "./CopyButton";
import { parseAmount } from "./fx";
import { NOTE_MAX, VietQrError, buildPayload, cleanNote, parsePayload } from "./vietqr";

const MUTED = { margin: 0, fontSize: 12.5, color: "var(--text-muted)" };
const LAST_KEY = "tools.vietqr.last";
const QR_OPTS = { errorCorrectionLevel: "M", margin: 2, width: 512, color: { dark: "#000000", light: "#ffffff" } };

const loadLast = () => {
    try {
        return JSON.parse(localStorage.getItem(LAST_KEY) || "null") || {};
    } catch {
        return {};
    }
};

const download = (url, name) => {
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
};

const fileSafe = (s) => String(s || "").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "") || "vietqr";

/** The QR with the details under it, as one PNG — what gets sent to a customer. */
const drawCard = async ({ payload, bank, account, accountName, amount, note }) => {
    const W = 640;
    const QR = 520;
    const lines = [
        bank ? { text: bank, font: "600 24px system-ui, sans-serif", color: "#475569" } : null,
        accountName ? { text: accountName, font: "700 30px system-ui, sans-serif", color: "#0f172a" } : null,
        { text: account, font: "600 28px ui-monospace, Consolas, monospace", color: "#0f172a" },
        Number.isFinite(amount) ? { text: money(amount), font: "700 34px system-ui, sans-serif", color: "#b91c1c" } : null,
        note ? { text: note, font: "400 24px system-ui, sans-serif", color: "#334155" } : null,
    ].filter(Boolean);
    const H = 60 + QR + 24 + lines.length * 46 + 36;
    const canvas = document.createElement("canvas");
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = "#0f172a";
    ctx.font = "700 28px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("VietQR", W / 2, 42);
    const qr = document.createElement("canvas");
    await QRCode.toCanvas(qr, payload, { ...QR_OPTS, width: QR, margin: 1 });
    ctx.drawImage(qr, (W - QR) / 2, 60);
    let y = 60 + QR + 24;
    for (const l of lines) {
        ctx.font = l.font;
        ctx.fillStyle = l.color;
        let text = l.text;
        while (ctx.measureText(text).width > W - 48 && text.length > 4) text = `${text.slice(0, -2)}…`;
        ctx.fillText(text, W / 2, y + 30);
        y += 46;
    }
    return canvas;
};

function ReadPayload({ banks, onLoad }) {
    const [open, setOpen] = useState(false);
    const [text, setText] = useState("");
    const result = useMemo(() => {
        if (!text.trim()) return null;
        try {
            return { value: parsePayload(text) };
        } catch (err) {
            if (err instanceof VietQrError) return { error: err.message };
            throw err;
        }
    }, [text]);
    const v = result?.value;
    const bank = v?.bin ? banks.find((b) => b.bin === v.bin) : null;
    return (
        <div className="card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <button type="button" className="btn-ghost btn-sm" onClick={() => setOpen((x) => !x)} style={{ width: "fit-content" }}>
                <Icon name={open ? "chevronUp" : "chevronDown"} size={12} /> Read a VietQR string
            </button>
            {open && (
                <>
                    <textarea className="input mono" value={text} onChange={(e) => setText(e.target.value)} placeholder="00020101021238…" spellCheck={false}
                        style={{ minHeight: 80, resize: "vertical", fontSize: 12.5 }} />
                    {result?.error && <p style={{ margin: 0, fontSize: 12.5, color: "var(--danger)" }}>{result.error}</p>}
                    {v && (
                        <div style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 13 }}>
                            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                                <StatusBadge tone={v.crcOk ? "success" : "danger"}>{v.crcOk ? "Checksum OK" : "Checksum does not match — the string was changed"}</StatusBadge>
                                {!v.napas && <StatusBadge tone="warning">Not a NAPAS (VietQR) transfer QR</StatusBadge>}
                            </div>
                            <span>Bank: {bank ? `${bank.code} — ${bank.name}` : v.bin || "—"}</span>
                            <span>{v.card ? "Card" : "Account"}: <span className="mono">{v.account || "—"}</span></span>
                            <span>Amount: {v.amount !== null ? money(v.amount) : "none (the payer types it)"}</span>
                            <span>Note: {v.note || "—"}</span>
                            {v.bin && v.account && (
                                <button type="button" className="btn-ghost btn-sm" style={{ width: "fit-content" }} onClick={() => onLoad(v)}>
                                    <Icon name="arrowUp" size={12} /> Put it in the form
                                </button>
                            )}
                        </div>
                    )}
                </>
            )}
        </div>
    );
}

export default function VietQrTool() {
    const last = useRef(loadLast()).current;
    const [banks, setBanks] = useState([]);
    const [banksError, setBanksError] = useState("");
    const [bin, setBin] = useState(last.bin || "");
    const [account, setAccount] = useState(last.account || "");
    const [accountName, setAccountName] = useState(last.accountName || "");
    const [card, setCard] = useState(!!last.card);
    const [amountText, setAmountText] = useState("");
    const [noteText, setNoteText] = useState("");
    const [qrUrl, setQrUrl] = useState("");
    const [copied, setCopied] = useState("");

    useEffect(() => {
        api.get("/tools/vietqr/banks")
            .then(({ data }) => setBanks([...data.banks].sort((a, b) => a.code.localeCompare(b.code))))
            .catch((err) => setBanksError(err.response?.data?.error || "Could not load the bank list"));
    }, []);

    // The account (not the amount or note) is remembered for next time.
    useEffect(() => {
        localStorage.setItem(LAST_KEY, JSON.stringify({ bin, account, accountName, card }));
    }, [bin, account, accountName, card]);

    const amount = parseAmount(amountText);
    const amountBad = Number.isNaN(amount) || (amount !== null && !Number.isInteger(amount));
    const { note, changed: noteChanged } = cleanNote(noteText);
    const bank = banks.find((b) => b.bin === bin);

    const built = useMemo(() => {
        if (amountBad) return { error: "Write the amount in whole dong: 150000, 150k or 1.5tr." };
        try {
            return { payload: buildPayload({ bin, account, amount: amount ?? undefined, note, card }) };
        } catch (err) {
            if (err instanceof VietQrError) return { error: err.message };
            throw err;
        }
    }, [bin, account, amount, amountBad, note, card]);

    useEffect(() => {
        let live = true;
        if (!built.payload) {
            setQrUrl("");
            return undefined;
        }
        QRCode.toDataURL(built.payload, QR_OPTS).then((url) => live && setQrUrl(url));
        return () => {
            live = false;
        };
    }, [built.payload]);

    const details = { payload: built.payload, bank: bank ? `${bank.code}` : "", account: account.replace(/\s+/g, ""), accountName: accountName.trim().toUpperCase(), amount, note };
    const baseName = `vietqr-${fileSafe(bank?.code)}-${fileSafe(details.account)}${Number.isFinite(amount) ? `-${amount}` : ""}`;

    const saveCard = async () => download((await drawCard(details)).toDataURL("image/png"), `${baseName}.png`);
    const canCopyImage = typeof window !== "undefined" && "ClipboardItem" in window;
    const copyImage = async () => {
        const canvas = await drawCard(details);
        const blob = await new Promise((r) => canvas.toBlob(r, "image/png"));
        try {
            await navigator.clipboard.write([new window.ClipboardItem({ "image/png": blob })]);
            setCopied("Image copied — paste it into Discord or a chat.");
        } catch {
            setCopied("The browser did not allow copying the image; use Download instead.");
        }
        setTimeout(() => setCopied(""), 4000);
    };

    const load = (v) => {
        setBin(v.bin);
        setAccount(v.account);
        setCard(v.card);
        setAmountText(v.amount !== null ? String(v.amount) : "");
        setNoteText(v.note || "");
    };

    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            {banksError && <Notice tone="danger">{banksError}</Notice>}
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))", gap: 16, alignItems: "start" }}>
                <div className="card" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                    <Field label="Bank">
                        <select className="input" value={bank ? bin : ""} onChange={(e) => setBin(e.target.value)}>
                            <option value="">{banks.length ? "— pick the bank —" : "Loading banks…"}</option>
                            {banks.map((b) => (
                                <option key={b.bin} value={b.bin}>{b.code} — {b.name}</option>
                            ))}
                        </select>
                    </Field>
                    <Field label={card ? "Card number" : "Account number"}>
                        <input className="input mono" value={account} onChange={(e) => setAccount(e.target.value)} inputMode="numeric" spellCheck={false} placeholder="0123456789" />
                    </Field>
                    <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, cursor: "pointer", width: "fit-content" }}>
                        <input type="checkbox" checked={card} onChange={(e) => setCard(e.target.checked)} />
                        It is a card number (Napas card), not an account
                    </label>
                    <Field label="Account holder (optional)" hint="Only printed on the picture — the bank app shows the real name from the bank.">
                        <input className="input" value={accountName} onChange={(e) => setAccountName(e.target.value)} placeholder="NGUYEN VAN A" />
                    </Field>
                    <Field label="Amount (optional)" hint={amount && !amountBad ? money(amount) : "Leave empty to let the payer type it. 150k, 1.5tr work."}>
                        <input className="input" value={amountText} onChange={(e) => setAmountText(e.target.value)} inputMode="numeric" spellCheck={false} placeholder="150000"
                            style={amountBad ? { borderColor: "var(--danger)" } : undefined} />
                    </Field>
                    <Field label={`Note (optional, up to ${NOTE_MAX})`} hint={noteChanged && note ? `Sent as "${note}" — bank apps take letters, digits and spaces without accents.` : "What the transfer says, e.g. the order code."}>
                        <input className="input" value={noteText} onChange={(e) => setNoteText(e.target.value)} placeholder="ARNTO 123" />
                    </Field>
                </div>

                <div className="card" style={{ display: "flex", flexDirection: "column", gap: 12, alignItems: "center" }}>
                    {qrUrl ? (
                        <>
                            <img src={qrUrl} alt="VietQR" style={{ width: 280, maxWidth: "100%", borderRadius: 8, background: "#fff" }} />
                            <div style={{ textAlign: "center", fontSize: 13, display: "flex", flexDirection: "column", gap: 2 }}>
                                {bank && <span style={{ color: "var(--text-muted)" }}>{bank.code} — {bank.name}</span>}
                                {details.accountName && <span style={{ fontWeight: 600 }}>{details.accountName}</span>}
                                <span className="mono">{details.account}</span>
                                {Number.isFinite(amount) && <span style={{ fontWeight: 600, fontSize: 16 }}>{money(amount)}</span>}
                                {note && <span style={{ color: "var(--text-muted)" }}>{note}</span>}
                            </div>
                            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "center" }}>
                                <button type="button" className="btn-primary btn-sm" onClick={saveCard}>
                                    <Icon name="download" size={12} /> Download picture
                                </button>
                                <button type="button" className="btn-ghost btn-sm" onClick={() => download(qrUrl, `${baseName}-qr.png`)}>
                                    <Icon name="download" size={12} /> QR only
                                </button>
                                {canCopyImage && (
                                    <button type="button" className="btn-ghost btn-sm" onClick={copyImage}>
                                        <Icon name="copy" size={12} /> Copy picture
                                    </button>
                                )}
                                <CopyButton text={built.payload} label="Copy VietQR string" />
                            </div>
                            {copied && <p style={MUTED}>{copied}</p>}
                        </>
                    ) : (
                        <p style={{ ...MUTED, padding: "40px 0", textAlign: "center" }}>{built.error || "Fill in the bank and the account."}</p>
                    )}
                </div>
            </div>

            <ReadPayload banks={banks} onLoad={load} />
        </div>
    );
}
