// Currency converter: an amount from one currency to another at the mid-market
// rate (ExchangeRate-API, ~160 currencies), and — when one side is VND — what
// Vietcombank would pay or charge. Rates come from GET /api/tools/fx/rates,
// cached by the panel; the maths is in ./fx.js.
import { useEffect, useMemo, useState } from "react";
import api from "../../api/client";
import { DataTable, Icon, Notice } from "../../components/ui";
import { fmtDecimal } from "../../utils/format";
import CopyButton from "./CopyButton";
import { COMMON, bankQuote, convert, currencyName, minorUnits, parseAmount } from "./fx";

const MUTED = { margin: 0, fontSize: 12.5, color: "var(--text-muted)" };
const PAIR_KEY = "tools.fx.pair";

const vnTime = (ms) =>
    ms ? `${new Date(ms).toLocaleString("en-GB", { timeZone: "Asia/Ho_Chi_Minh", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })} (VN time)` : "—";

/** 25971.16 USD-style: the currency's own decimals, at least 2 for small amounts. */
const amountText = (n, code) => `${fmtDecimal(n, Math.max(minorUnits(code), Math.abs(n) < 100 ? 2 : 0))} ${code}`;

function CurrencySelect({ value, onChange, codes }) {
    const common = COMMON.filter((c) => codes.includes(c));
    const rest = codes.filter((c) => !COMMON.includes(c));
    return (
        // A fixed width: left to itself it grows to the longest name in the list.
        <select className="input" value={value} onChange={(e) => onChange(e.target.value)} style={{ width: 250, maxWidth: "100%" }}>
            <optgroup label="Common">
                {common.map((c) => <option key={c} value={c}>{c} — {currencyName(c)}</option>)}
            </optgroup>
            <optgroup label="All currencies">
                {rest.map((c) => <option key={c} value={c}>{c} — {currencyName(c)}</option>)}
            </optgroup>
        </select>
    );
}

function BankCard({ quote, amount, from, to, bank }) {
    if (!quote) return null;
    return (
        <div className="card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <h2 style={{ margin: 0, fontSize: 15, fontWeight: 600 }}>At Vietcombank</h2>
            {quote.kind === "buy" ? (
                <>
                    <p style={MUTED}>
                        The bank buys 1 {quote.code} for {quote.rateCash ? `${fmtDecimal(quote.rateCash)} VND in cash` : "— in cash (not quoted)"}
                        {" · "}
                        {quote.rateTransfer ? `${fmtDecimal(quote.rateTransfer)} VND by transfer` : "— by transfer"}.
                    </p>
                    <div style={{ display: "flex", gap: 24, flexWrap: "wrap" }}>
                        {quote.cash !== null && (
                            <div>
                                <p style={MUTED}>{amountText(amount, from)} in cash</p>
                                <p style={{ margin: "2px 0 0", fontSize: 18, fontWeight: 600 }}>{amountText(quote.cash, "VND")}</p>
                            </div>
                        )}
                        {quote.transfer !== null && (
                            <div>
                                <p style={MUTED}>by transfer</p>
                                <p style={{ margin: "2px 0 0", fontSize: 18, fontWeight: 600 }}>{amountText(quote.transfer, "VND")}</p>
                            </div>
                        )}
                    </div>
                </>
            ) : (
                <>
                    <p style={MUTED}>The bank sells 1 {quote.code} for {fmtDecimal(quote.rate)} VND.</p>
                    <div>
                        <p style={MUTED}>{amountText(amount, "VND")} buys</p>
                        <p style={{ margin: "2px 0 0", fontSize: 18, fontWeight: 600 }}>{amountText(quote.amount, to)}</p>
                    </div>
                </>
            )}
            <p style={{ ...MUTED, fontSize: 11.5 }}>Vietcombank's list, updated {vnTime(bank.updatedAt)}. Other banks and exchange shops differ.</p>
        </div>
    );
}

function BankTable({ bank }) {
    const [open, setOpen] = useState(false);
    return (
        <div className="card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <button type="button" className="btn-ghost btn-sm" onClick={() => setOpen((v) => !v)} style={{ width: "fit-content" }}>
                <Icon name={open ? "chevronUp" : "chevronDown"} size={12} /> Vietcombank's full list ({bank.rows.length} currencies)
            </button>
            {open && (
                <DataTable columns={["Currency", { label: "Buys (cash)", align: "right" }, { label: "Buys (transfer)", align: "right" }, { label: "Sells", align: "right" }]} minWidth={560} flush>
                    {bank.rows.map((r) => (
                        <tr key={r.code}>
                            <td className="nowrap">
                                <span className="mono">{r.code}</span> <span className="muted">{currencyName(r.code)}</span>
                            </td>
                            <td className="num">{r.buyCash ? fmtDecimal(r.buyCash) : "—"}</td>
                            <td className="num">{r.buyTransfer ? fmtDecimal(r.buyTransfer) : "—"}</td>
                            <td className="num">{r.sell ? fmtDecimal(r.sell) : "—"}</td>
                        </tr>
                    ))}
                </DataTable>
            )}
        </div>
    );
}

export default function CurrencyConverter() {
    const [data, setData] = useState(null);
    const [error, setError] = useState("");
    const [text, setText] = useState("1");
    const [pair, setPair] = useState(() => {
        try {
            const p = JSON.parse(localStorage.getItem(PAIR_KEY) || "null");
            if (p?.from && p?.to) return p;
        } catch {
            /* default below */
        }
        return { from: "USD", to: "VND" };
    });

    useEffect(() => {
        api.get("/tools/fx/rates")
            .then(({ data: d }) => setData(d))
            .catch((err) => setError(err.response?.data?.error || "Could not load exchange rates"));
    }, []);

    const setFrom = (from) => setPair((p) => ({ ...p, from }));
    const setTo = (to) => setPair((p) => ({ ...p, to }));
    const swap = () => setPair((p) => ({ from: p.to, to: p.from }));
    useEffect(() => {
        localStorage.setItem(PAIR_KEY, JSON.stringify(pair));
    }, [pair]);

    const rates = data?.market?.rates;
    const codes = useMemo(() => (rates ? Object.keys(rates).sort() : []), [rates]);
    const amount = parseAmount(text);
    const bad = Number.isNaN(amount);
    const { from, to } = pair;
    const result = amount === null || bad ? null : convert(amount, from, to, rates);
    const unit = convert(1, from, to, rates);
    const back = convert(1, to, from, rates);
    const quote = data?.bank && amount !== null && !bad ? bankQuote(amount, from, to, data.bank.rows) : null;
    const others = COMMON.filter((c) => c !== from && c !== to && rates?.[c]).slice(0, 8);

    if (error) return <Notice tone="danger">{error}</Notice>;
    if (!data) return <p style={MUTED}>Loading exchange rates…</p>;

    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            {data.marketError && <Notice tone="warning">Market rates: {data.marketError}{data.market?.stale ? " — showing the last ones the panel got." : ""}</Notice>}
            {data.bankError && <Notice tone="warning">Vietcombank: {data.bankError}{data.bank?.stale ? " — showing the last list the panel got." : ""}</Notice>}

            {rates ? (
                <div className="card" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                    <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "flex-end" }}>
                        <label style={{ display: "flex", flexDirection: "column", gap: 6, flex: "1 1 180px", minWidth: 0 }}>
                            <span className="label" style={{ margin: 0 }}>Amount</span>
                            <input className="input" value={text} onChange={(e) => setText(e.target.value)} inputMode="decimal" spellCheck={false}
                                placeholder="1,000,000 · 500k · 2m" style={bad ? { borderColor: "var(--danger)" } : undefined} />
                        </label>
                        <label style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                            <span className="label" style={{ margin: 0 }}>From</span>
                            <CurrencySelect value={from} onChange={setFrom} codes={codes} />
                        </label>
                        <button type="button" className="btn-ghost" onClick={swap} title="Swap" style={{ marginBottom: 1 }}>
                            <Icon name="arrowLeft" size={12} /><Icon name="arrowRight" size={12} />
                        </button>
                        <label style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                            <span className="label" style={{ margin: 0 }}>To</span>
                            <CurrencySelect value={to} onChange={setTo} codes={codes} />
                        </label>
                    </div>
                    {bad && <p style={{ margin: 0, fontSize: 12.5, color: "var(--danger)" }}>Write a number: 1,000,000 or 1.5 — 500k, 2m, 2tr and 1ty work too.</p>}

                    {result !== null && (
                        <div>
                            <p style={MUTED}>{amountText(amount, from)} =</p>
                            <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                                <span style={{ fontSize: 28, fontWeight: 600, color: "var(--text)" }}>{amountText(result, to)}</span>
                                <CopyButton text={fmtDecimal(result, minorUnits(to))} label="" />
                            </div>
                            <p style={{ ...MUTED, marginTop: 6 }}>
                                1 {from} = {fmtDecimal(unit, 4)} {to} · 1 {to} = {fmtDecimal(back, 4)} {from}
                            </p>
                        </div>
                    )}

                    {amount !== null && !bad && others.length > 0 && (
                        <div>
                            <p style={{ ...MUTED, marginBottom: 6 }}>{amountText(amount, from)} in other currencies</p>
                            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                                {others.map((c) => (
                                    <button key={c} type="button" className="chip" onClick={() => setTo(c)} title={`Convert to ${currencyName(c)}`}>
                                        {amountText(convert(amount, from, c, rates), c)}
                                    </button>
                                ))}
                            </div>
                        </div>
                    )}

                    <p style={{ ...MUTED, fontSize: 11.5 }}>
                        Mid-market rate, updated {vnTime(data.market.updatedAt)} — what banks trade at between themselves, not what a shop or bank pays you.{" "}
                        <a href={data.market.sourceUrl} target="_blank" rel="noreferrer">Rates by Exchange Rate API</a>
                    </p>
                </div>
            ) : (
                <Notice tone="warning">Only Vietcombank's VND rates are available right now.</Notice>
            )}

            {data.bank && <BankCard quote={quote} amount={amount} from={from} to={to} bank={data.bank} />}
            {data.bank && <BankTable bank={data.bank} />}
        </div>
    );
}
