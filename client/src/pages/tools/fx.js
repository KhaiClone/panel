// Currency converter maths, apart from the page so scripts/fxRates.test.js can
// run it in Node. Rates come from GET /api/tools/fx/rates (services/fxRates.js).

// Shorthand people type for amounts: 500k, 2m, 1.5tr (triệu), 3ty (tỷ).
const SUFFIX = { k: 1e3, m: 1e6, tr: 1e6, b: 1e9, ty: 1e9, "tỷ": 1e9 };

/** "1,500,000" / "1.5m" / "2tr" → 1500000 …; "" → null; nonsense → NaN. Commas are thousands (en-US). */
export const parseAmount = (text) => {
    const t = String(text ?? "").trim().toLowerCase().replace(/[\s,_]/g, "");
    if (!t) return null;
    const m = t.match(/^(\d+(?:\.\d+)?|\.\d+)(k|m|tr|b|ty|tỷ)?$/);
    return m ? Number(m[1]) * (m[2] ? SUFFIX[m[2]] : 1) : NaN;
};

/** `amount` of `from` in `to`, by rates against one base currency; null when either is unknown. */
export const convert = (amount, from, to, rates) => {
    const a = rates?.[from];
    const b = rates?.[to];
    if (!Number.isFinite(amount) || !a || !b) return null;
    return (amount / a) * b;
};

/**
 * What Vietcombank would do with `amount`, when one side is VND:
 *   foreign → VND  the bank buys it: { kind: "buy", code, cash, transfer, rateCash, rateTransfer }
 *   VND → foreign  the bank sells it: { kind: "sell", code, amount, rate }
 * null when the bank does not quote that currency (or that way).
 */
export const bankQuote = (amount, from, to, rows) => {
    if (!Number.isFinite(amount) || from === to || !rows) return null;
    if (to === "VND") {
        const r = rows.find((x) => x.code === from);
        if (!r || (!r.buyCash && !r.buyTransfer)) return null;
        return {
            kind: "buy",
            code: from,
            cash: r.buyCash ? amount * r.buyCash : null,
            transfer: r.buyTransfer ? amount * r.buyTransfer : null,
            rateCash: r.buyCash,
            rateTransfer: r.buyTransfer,
        };
    }
    if (from === "VND") {
        const r = rows.find((x) => x.code === to);
        if (!r?.sell) return null;
        return { kind: "sell", code: to, amount: amount / r.sell, rate: r.sell };
    }
    return null;
};

/** Decimals a currency is written with: VND 0, USD 2, KWD 3. */
export const minorUnits = (code) => {
    try {
        return new Intl.NumberFormat("en-US", { style: "currency", currency: code }).resolvedOptions().maximumFractionDigits;
    } catch {
        return 2;
    }
};

let names = null;
/** "VND" → "Vietnamese Dong". */
export const currencyName = (code) => {
    try {
        names ??= new Intl.DisplayNames(["en"], { type: "currency" });
        return names.of(code) || code;
    } catch {
        return code;
    }
};

// Listed first in the pickers, and in "the same amount in…".
export const COMMON = ["VND", "USD", "EUR", "JPY", "CNY", "KRW", "THB", "SGD", "GBP", "AUD", "CAD", "HKD", "TWD", "MYR", "PHP", "IDR", "INR", "RUB", "CHF"];
