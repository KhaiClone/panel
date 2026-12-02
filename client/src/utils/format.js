// Numbers and money as the whole panel shows them — English style (CLAUDE.md rule
// 29; the user picked "1,000,000 VND" on 2026-10-20). Every page formats through
// these two, so the style changes in one place.

const NUM = new Intl.NumberFormat("en-US");

/** 1234567 → "1,234,567"; anything that is not a number → "—". */
export const fmtNum = (n) => (Number.isFinite(n) ? NUM.format(n) : "—");

/** VND amount: 1000000 → "1,000,000 VND"; anything that is not a number → "—". */
export const money = (n) => (Number.isFinite(n) ? `${NUM.format(n)} VND` : "—");

const decimals = new Map();
const SIG4 = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 4 });

/**
 * A decimal amount in the same style, up to `digits` decimals: 25971.1576 → "25,971.16".
 * Below 1 it keeps four significant digits instead (0.0000385, not "0.00") — exchange
 * rates of small currencies. Not a number → "—".
 */
export const fmtDecimal = (n, digits = 2) => {
    if (!Number.isFinite(n)) return "—";
    if (n !== 0 && Math.abs(n) < 1) return SIG4.format(n);
    if (!decimals.has(digits)) decimals.set(digits, new Intl.NumberFormat("en-US", { maximumFractionDigits: digits }));
    return decimals.get(digits).format(n);
};
