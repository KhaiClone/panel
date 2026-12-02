// ─────────────────────────────────────────────────────────────────────────────
//  Exchange rates for Tools → Currency converter. Two sources, each cached:
//
//    market  ExchangeRate-API's open endpoint (open.er-api.com): mid-market
//            rates for ~160 currencies against USD, refreshed once a day, no
//            key. Its terms ask for a link back, which the page shows.
//    bank    Vietcombank's public rate list: what the bank pays and charges in
//            VND for ~20 currencies (cash buy, transfer buy, sell). It asks
//            for at most one request every 5 minutes; the cache keeps 15.
//
//  The browser cannot fetch either (no CORS on Vietcombank), so the panel does.
//  A source that fails keeps serving its last good answer, marked stale; one
//  source failing never hides the other.
// ─────────────────────────────────────────────────────────────────────────────

const MARKET_URL = "https://open.er-api.com/v6/latest/USD";
const BANK_URL = "https://portal.vietcombank.com.vn/Usercontrols/TVPortal.TyGia/pXML.aspx";
const MARKET_TTL_MS = 60 * 60 * 1000;
const BANK_TTL_MS = 15 * 60 * 1000;
const TIMEOUT_MS = 15_000;

const _err = (message, status = 502) => Object.assign(new Error(message), { status });

// ── Fetching ─────────────────────────────────────────────────────────────────

const get = async (url, what) => {
    let res;
    try {
        res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (rates)" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (err) {
        throw _err(`${what} did not answer${err?.name === "TimeoutError" ? " in time" : ""}`);
    }
    if (!res.ok) throw _err(`${what} answered HTTP ${res.status}`);
    return res.text();
};

// ── Parsing ──────────────────────────────────────────────────────────────────

/** ExchangeRate-API's JSON → { base, rates, updatedAt, nextUpdateAt }. */
const parseMarket = (text) => {
    let j;
    try {
        j = JSON.parse(text);
    } catch {
        throw _err("ExchangeRate-API sent something that is not JSON");
    }
    if (j?.result !== "success" || !j.rates || typeof j.rates !== "object") {
        throw _err(`ExchangeRate-API refused (${j?.["error-type"] || j?.result || "no rates"})`);
    }
    const rates = {};
    for (const [code, v] of Object.entries(j.rates)) {
        if (/^[A-Z]{3}$/.test(code) && Number.isFinite(v) && v > 0) rates[code] = v;
    }
    if (!rates.USD) rates.USD = 1;
    return {
        base: j.base_code || "USD",
        rates,
        updatedAt: Number.isFinite(j.time_last_update_unix) ? j.time_last_update_unix * 1000 : null,
        nextUpdateAt: Number.isFinite(j.time_next_update_unix) ? j.time_next_update_unix * 1000 : null,
        source: "ExchangeRate-API",
        sourceUrl: "https://www.exchangerate-api.com",
    };
};

const bankNumber = (s) => {
    const t = String(s ?? "").replace(/,/g, "").trim();
    const n = Number(t);
    return t && t !== "-" && Number.isFinite(n) && n > 0 ? n : null;
};

/** "12/2/2026 3:05:19 PM" — Vietcombank's time, in Vietnam (UTC+7, no DST) → ms. */
const bankTime = (s) => {
    const m = String(s || "").trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2}):(\d{2})\s*(AM|PM)?$/i);
    if (!m) return null;
    let h = Number(m[4]) % 12;
    if ((m[7] || "").toUpperCase() === "PM") h += 12;
    else if (!m[7]) h = Number(m[4]); // a 24-hour clock
    return Date.UTC(Number(m[3]), Number(m[1]) - 1, Number(m[2]), h - 7, Number(m[5]), Number(m[6]));
};

const attrs = (s) => Object.fromEntries([...s.matchAll(/(\w+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));

/** Vietcombank's XML → { updatedAt, rows: [{ code, buyCash, buyTransfer, sell }] }. */
const parseBank = (xml) => {
    const rows = [...String(xml).matchAll(/<Exrate\s+([^>]*?)\/?>/g)]
        .map((m) => attrs(m[1]))
        .filter((a) => /^[A-Z]{3}$/.test(a.CurrencyCode || ""))
        .map((a) => ({ code: a.CurrencyCode, buyCash: bankNumber(a.Buy), buyTransfer: bankNumber(a.Transfer), sell: bankNumber(a.Sell) }));
    if (!rows.length) throw _err("Vietcombank's rate list had no rates in it");
    const time = String(xml).match(/<DateTime>([^<]*)<\/DateTime>/);
    return { updatedAt: bankTime(time?.[1]), rows, source: "Vietcombank", sourceUrl: "https://www.vietcombank.com.vn/en/KHCN/Cong-cu-tien-ich/Ty-gia" };
};

// ── Cache ────────────────────────────────────────────────────────────────────

const source = (load, ttlFor) => {
    let cached = null; // { data, at }
    let inFlight = null;
    return async ({ force = false } = {}) => {
        if (cached && !force && Date.now() - cached.at < ttlFor(cached.data)) return { ...cached.data, fetchedAt: cached.at, stale: false };
        if (!inFlight) {
            inFlight = load()
                .then((data) => {
                    cached = { data, at: Date.now() };
                    return cached;
                })
                .finally(() => {
                    inFlight = null;
                });
        }
        try {
            const fresh = await inFlight;
            return { ...fresh.data, fetchedAt: fresh.at, stale: false };
        } catch (err) {
            if (cached) return { ...cached.data, fetchedAt: cached.at, stale: true, error: err.message };
            throw err;
        }
    };
};

// The market list changes once a day: asked again hourly at most, or right when its
// next update is due if that comes sooner (never more often than every 5 minutes).
const marketTtl = (d) => (d.nextUpdateAt ? Math.max(5 * 60 * 1000, Math.min(MARKET_TTL_MS, d.nextUpdateAt - Date.now())) : MARKET_TTL_MS);

const market = source(async () => parseMarket(await get(MARKET_URL, "ExchangeRate-API")), marketTtl);
const bank = source(async () => parseBank(await get(BANK_URL, "Vietcombank")), () => BANK_TTL_MS);

/** { market, bank, marketError?, bankError? } — fails only when neither source has anything. */
const rates = async () => {
    const [m, b] = await Promise.allSettled([market(), bank()]);
    if (m.status === "rejected" && b.status === "rejected") {
        throw _err(`No exchange rates right now: ${m.reason.message}; ${b.reason.message}`);
    }
    return {
        market: m.status === "fulfilled" ? m.value : null,
        marketError: m.status === "rejected" ? m.reason.message : m.value.error || null,
        bank: b.status === "fulfilled" ? b.value : null,
        bankError: b.status === "rejected" ? b.reason.message : b.value.error || null,
    };
};

module.exports = { rates, parseMarket, parseBank, bankTime };
