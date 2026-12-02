const sharedStore = require("./sharedStore");
const discordBus = require("./discordBus");
const lifecycle = require("./lifecycle");

// ─────────────────────────────────────────────────────────────────────────────
//  Upcoming decor: what Discord has already put in a shop theme but not opened
//  yet (the 12 Days of Discord calendar opens one door a day), for the Decors
//  page's Upcoming tab and the decor site's "Sắp ra mắt" section.
//
//  Only a Discord user session can see locked items (storefront endpoints;
//  the old collectibles-products / published-listings answer 404 for them), so
//  the assistant fetches them — bus `decor.upcoming`, from the bot that owns
//  the decor data — and the panel keeps the last answer in kv. The assistant
//  returns every theme that still has a locked door, with ALL of its items
//  (opened ones too: they stay listed until the whole theme is open — the
//  owner's choice, 2026-12-02) and each item's door number.
//
//  Which themes show (owner, 2026-12-02): Discord marks no theme as over —
//  Spooky Night was still in the shop with one locked bundle — so a theme shows
//  by itself only while it is new: created (its id's snowflake time) within
//  NEW_DAYS. The owner may show or hide any theme; `show: null` = back to auto.
//
//  Opening dates (owner, 2026-12-02): Discord gives none. The owner sets a
//  theme's first day (Vietnam date); door N opens N days later, in Discord's
//  door order — a calendar opens at ~9 AM PT = 00:00 in Vietnam. No first day =
//  "date not known". The page offers a guess for a one-door-a-day theme: the
//  open doors are 0…k-1, so door 0 opened k-1 days before the last fetch.
//
//  Refreshed every REFRESH_MS, once a day after 00:15 Vietnam time (a door has
//  just opened), and from the page's Refresh button.
// ─────────────────────────────────────────────────────────────────────────────

const CMD = "decor.upcoming";
const DATA = "__decor.upcoming"; // { fetchedAt, themes } as the assistant sent it
const SETTINGS = "__decor.upcoming.settings"; // { themes: { [themeId]: { show?: boolean, firstDay?: "YYYY-MM-DD" } } }
const NEW_DAYS = 60;
const DAY_MS = 24 * 60 * 60 * 1000;
const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
const REFRESH_MS = 3 * 60 * 60 * 1000;
const AFTER_MIDNIGHT_MS = 15 * 60 * 1000;
const TICK_MS = 10 * 60 * 1000;
const TIMEOUT_MS = 150_000;
const DISCORD_EPOCH = 1420070400000n;

const _err = (message, status) => Object.assign(new Error(message), { status });

const kvGet = (name) => {
    const r = sharedStore.raw().prepare("SELECT value FROM kv WHERE name = ?").get(name);
    return r ? JSON.parse(r.value) : null;
};
const kvSet = (name, value) => sharedStore.raw().prepare("INSERT OR REPLACE INTO kv (name, value) VALUES (?, ?)").run(name, JSON.stringify(value));

/** The bot that owns the decor data (the one with the Discord shop session). */
const owner = () => sharedStore.nameRow("importedDecors")?.owner || null;

/** Creation time of a Discord id, or null when it is not one. */
const snowflakeTime = (id) => {
    try {
        const t = Number((BigInt(String(id)) >> 22n) + DISCORD_EPOCH);
        return t > 1420070400000 ? t : null;
    } catch {
        return null;
    }
};

/** The Vietnam calendar date ("YYYY-MM-DD") of a moment. */
const vnDay = (ms) => new Date(ms + VN_OFFSET_MS).toISOString().slice(0, 10);
const addDays = (day, n) => {
    const d = new Date(`${day}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
};
const isDay = (s) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && addDays(s, 0) === s;

const settings = () => kvGet(SETTINGS) || { themes: {} };
const data = () => kvGet(DATA);

let last = { at: null, ok: null, message: null };
let inflight = null;

/** True when the theme shows without the owner saying so: Discord created it within NEW_DAYS. */
const isNew = (theme, now) => {
    const t = snowflakeTime(theme.sku_id);
    return t !== null && now - t <= NEW_DAYS * DAY_MS;
};

/** A one-door-a-day guess for the first day: open doors 0…k-1 → door 0 opened k-1 days before `at`. */
const suggestFirstDay = (theme, at) => {
    const open = [...new Set((theme.items || []).filter((i) => i.open).map((i) => i.door))].sort((a, b) => a - b);
    if (!open.length || !at || open.some((d, i) => d !== i)) return null;
    return addDays(vnDay(at), -(open.length - 1));
};

/** One theme as the page sees it: the owner's settings and each item's opening date applied. */
const view = (theme, set, fetchedAt, now) => {
    const s = set.themes?.[theme.sku_id] || {};
    const auto = isNew(theme, now);
    const show = typeof s.show === "boolean" ? s.show : null;
    const firstDay = isDay(s.firstDay) ? s.firstDay : null;
    const created = snowflakeTime(theme.sku_id);
    return {
        sku_id: theme.sku_id,
        name: theme.name,
        banner: theme.banner || null,
        mobileBanner: theme.mobileBanner || null,
        createdOn: created ? vnDay(created) : null,
        doors: theme.doors,
        opened: theme.opened,
        auto,
        show,
        shown: show ?? auto,
        firstDay,
        suggestedFirstDay: suggestFirstDay(theme, fetchedAt),
        items: (theme.items || []).map((i) => ({ ...i, opensOn: firstDay && Number.isInteger(i.door) ? addDays(firstDay, i.door) : null })),
    };
};

const views = (now = Date.now()) => {
    const d = data();
    if (!d) return [];
    const set = settings();
    return (d.themes || []).map((t) => view(t, set, d.fetchedAt, now));
};

/** GET /api/decors/upcoming — every theme with a locked door (shown ones first) + fetch status. */
const list = () => {
    const d = data();
    const bot = owner();
    const themes = views().sort((a, b) => Number(b.shown) - Number(a.shown) || (snowflakeTime(b.sku_id) || 0) - (snowflakeTime(a.sku_id) || 0));
    return {
        fetchedAt: d?.fetchedAt || null,
        canRefresh: !!bot && discordBus.canHandle(bot, CMD),
        last,
        newDays: NEW_DAYS,
        themes,
    };
};

/** GET /api/public/decors/upcoming — the shown themes only, what the decor site draws. */
const publicList = () =>
    views()
        .filter((t) => t.shown && t.items.some((i) => !i.open))
        .map(({ sku_id, name, banner, mobileBanner, doors, opened, items }) => ({ sku_id, name, banner, mobileBanner, doors, opened, items }));

/** The decor site's snapshot follows (decorSitePublisher reads publicList). */
const poke = () => {
    try {
        require("./decorSitePublisher").schedule();
    } catch (err) {
        console.error(`[Upcoming] Could not schedule the decor site update: ${err.message}`);
    }
};

const validTheme = (t) => t && typeof t === "object" && /^\d+$/.test(String(t.sku_id || "")) && Array.isArray(t.items);

/** Ask the assistant for the upcoming decor now; one request at a time. */
const refresh = () => {
    if (inflight) return inflight;
    // Cleared by .finally(), not inside: a check that throws before any await
    // would run an inner `finally` before `inflight` is even assigned, and the
    // rejected promise would then answer every later Refresh.
    inflight = (async () => {
        try {
            const bot = owner();
            if (!bot) throw _err("The decor data is not on the panel yet — the assistant moves it here on its next start (PANEL_SHARED)", 503);
            if (!discordBus.canHandle(bot, CMD)) throw _err(`The decor bot has not announced "${CMD}" yet — update ArnTo-assistant first`, 503);
            const res = await discordBus.request(bot, CMD, {}, { timeoutMs: TIMEOUT_MS });
            if (!res || !Array.isArray(res.themes) || !res.themes.every(validTheme)) throw _err("The decor bot sent an answer the panel cannot read", 502);
            kvSet(DATA, { fetchedAt: Number(res.fetchedAt) || Date.now(), themes: res.themes });
            const shown = publicList().length;
            last = { at: Date.now(), ok: true, message: `${res.themes.length} theme(s) with locked doors, ${shown} shown` };
            poke();
            return list();
        } catch (err) {
            last = { at: Date.now(), ok: false, message: err.message };
            throw err;
        }
    })().finally(() => {
        inflight = null;
    });
    return inflight;
};

/** PUT /api/decors/upcoming/themes/:id — { show: true | false | null, firstDay: "YYYY-MM-DD" | null } (either). */
const setTheme = (id, body = {}) => {
    const themeId = String(id || "");
    const d = data();
    const theme = (d?.themes || []).find((t) => t.sku_id === themeId);
    if (!theme) throw _err("This theme has no locked doors (or the list was never fetched) — press Refresh", 404);
    const set = settings();
    const cur = { ...(set.themes?.[themeId] || {}) };
    if ("show" in body) {
        if (body.show === null) delete cur.show;
        else if (typeof body.show === "boolean") cur.show = body.show;
        else throw _err("show must be true, false or null", 400);
    }
    if ("firstDay" in body) {
        if (body.firstDay === null || body.firstDay === "") delete cur.firstDay;
        else if (isDay(body.firstDay)) cur.firstDay = body.firstDay;
        else throw _err("firstDay must be a date like 2026-12-02", 400);
    }
    const themes = { ...(set.themes || {}) };
    if (Object.keys(cur).length) themes[themeId] = cur;
    else delete themes[themeId];
    kvSet(SETTINGS, { themes });
    poke();
    return view(theme, { themes }, d.fetchedAt, Date.now());
};

/** Due when never fetched, older than REFRESH_MS, or the first check after 00:15 of a new Vietnam day. */
const due = (now = Date.now()) => {
    const at = data()?.fetchedAt;
    if (!at) return true;
    if (now - at >= REFRESH_MS) return true;
    const today = vnDay(now);
    const sinceMidnight = (now + VN_OFFSET_MS) % DAY_MS;
    return vnDay(at) !== today && sinceMidnight >= AFTER_MIDNIGHT_MS;
};

const tick = () => {
    const bot = owner();
    if (!bot || !discordBus.canHandle(bot, CMD) || !due()) return;
    refresh().catch((err) => console.error(`[Upcoming] Refresh failed: ${err.message}`));
};

const start = () => {
    setTimeout(lifecycle.guard(tick), 60_000);
    setInterval(lifecycle.guard(tick), TICK_MS);
};

module.exports = { CMD, NEW_DAYS, list, publicList, refresh, setTheme, start, due, snowflakeTime, vnDay, addDays, isDay, suggestFirstDay };
