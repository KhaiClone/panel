// ─────────────────────────────────────────────────────────────────────────────
//  Which price each card of an exported theme picture shows, and which cards
//  make it into the picture — the decor site's toolbar rules (decor-site
//  assets/js/app.js: displayPrice / cardPriceHTML / sortDecors /
//  parsePriceInput), so a picture posted on Discord says what the site says.
//
//  One number per card (`value`) is both the price drawn and the one the price
//  range and the price sort use. Kept free of React and the DOM so
//  scripts/decorExportPrices.test.js can load it.
// ─────────────────────────────────────────────────────────────────────────────

export const WAY_KEYS = ["loginWithNitro", "loginWithoutNitro", "gift"];
const FLAG = { loginWithNitro: "noLoginWithNitro", loginWithoutNitro: "noLoginWithoutNitro", gift: "noGift" };

export const sellsWay = (d, way) => !d[FLAG[way]];

/** The shop's price for one way from the price table (0 = no tier yet). */
export const shopWayPrice = (d, way) => (way === "gift" && d.type === 1000 ? d.tierPrices?.giftBundle : d.tierPrices?.[way]) || 0;

/**
 * Discord's own price for one way: Login without Nitro = the no-Nitro price;
 * Login with Nitro and Gift = the Nitro price (a bundle too — the site does the
 * same). Discord's 0 (the DISXCORE decor have no Nitro price) = no price.
 */
export const discordWayPrice = (d, way) => {
    const v = way === "loginWithoutNitro" ? d.prices?.withoutNitro : d.prices?.withNitro;
    return v > 0 ? v : null;
};

/**
 * The card's price line. `sale` = the Decors page's saleState(decor): { on, from }.
 *   { kind: "off" }                       not sold (this way, or at all)
 *   { kind: "from", value }               shop "From" price, every way
 *   { kind: "way", way, discord, value }  one way's price, shop or Discord
 *   { kind: "discord", nitro, plain, value }  Discord with / without Nitro
 * value: the number for the range and the sort, null = none. A decor the shop
 * sells no way stays "off" with Discord prices too: some have Discord prices of
 * 3,500 / 8,900 that are Orbs, not VND.
 */
export function cardPrice(decor, sale, source, way) {
    const discord = source === "discord";
    if (way !== "all") {
        if (!sellsWay(decor, way)) return { kind: "off", value: null };
        const value = discord ? discordWayPrice(decor, way) : shopWayPrice(decor, way) || null;
        return { kind: "way", way, discord, value };
    }
    if (!sale.on) return { kind: "off", value: null };
    if (discord) {
        const nitro = discordWayPrice(decor, "loginWithNitro");
        const plain = discordWayPrice(decor, "loginWithoutNitro");
        const both = [nitro, plain].filter(Boolean);
        return { kind: "discord", nitro, plain, value: both.length ? Math.min(...both) : null };
    }
    return { kind: "from", value: sale.from || null };
}

/** min / max: numbers or null; given the wrong way round they still mean the same range. */
export function inRange(value, min, max) {
    if (min === null && max === null) return true;
    if (!(value > 0)) return false; // no price is in no range
    const lo = min !== null && max !== null ? Math.min(min, max) : min;
    const hi = min !== null && max !== null ? Math.max(min, max) : max;
    return (lo === null || value >= lo) && (hi === null || value <= hi);
}

/**
 * entries: [{ decor, price }] in the page's order. "page" keeps it; a price sort
 * puts cards without a price last either way; the sort is stable, so equal
 * prices keep the page's (newest first) order.
 */
export function sortEntries(entries, order) {
    if (order === "name") return [...entries].sort((a, b) => String(a.decor.name).localeCompare(String(b.decor.name), "vi"));
    if (order !== "priceAsc" && order !== "priceDesc") return entries;
    const dir = order === "priceAsc" ? 1 : -1;
    return [...entries].sort((a, b) => {
        const x = a.price.value, y = b.price.value;
        const hx = x > 0, hy = y > 0;
        if (hx !== hy) return hx ? -1 : 1;
        return hx ? (x - y) * dir : 0;
    });
}

/**
 * A typed price: "50k", "1.5m", "1,5tr", "50,000", "50.000", "50000"; under
 * 1,000 means thousands ("50" = 50,000 — no decor costs less). null = empty,
 * NaN = not a price.
 */
export function parsePrice(raw) {
    const s = String(raw ?? "")
        .toLowerCase()
        .replace(/\s|đ|vnd/g, "");
    if (!s) return null;
    const unit = s.match(/^(\d+(?:[.,]\d+)?)(k|tr|m)$/);
    if (unit) return Math.round(parseFloat(unit[1].replace(",", ".")) * (unit[2] === "k" ? 1e3 : 1e6));
    if (!/^\d{1,3}(?:[.,]\d{3})+$|^\d+$/.test(s)) return NaN;
    const n = parseInt(s.replace(/[.,]/g, ""), 10);
    return n < 1000 ? n * 1000 : n;
}
