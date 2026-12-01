// ─────────────────────────────────────────────────────────────────────────────
//  Bot tools — what the Discord-bot tools on the Tools page ask Discord
//  (client/src/pages/tools): is a bot token alive and whose bot is it, and
//  which application an ID belongs to, for an invite link.
//
//  A pasted token is used for these few reads and dropped: never saved, never
//  logged, never put in a URL (it arrives in a POST body, and the CLI audit
//  writes method + path only). Calls go out with fetch, not axios: an axios
//  error carries its request headers — Authorization included — and one that
//  reached the global error handler would print them.
// ─────────────────────────────────────────────────────────────────────────────
const discordBus = require("./discordBus");

const API = "https://discord.com/api/v10";
const CDN = "https://cdn.discordapp.com";
const TIMEOUT_MS = 10_000;
const SNOWFLAKE = /^\d{15,25}$/;
const TOKEN_SHAPE = /^[\w-]+\.[\w-]+\.[\w-]+$/;
const GUILD_PAGE = 200; // /users/@me/guilds answers at most this many at once
const VERIFIED_BOT = 1 << 16; // public_flags

// Application flags: each privileged intent has a full bit (approved, 100+
// servers) and a "limited" one (switched on in the portal, under 100 servers).
// Either means the bot may use it.
const INTENTS = {
    presence: (1 << 12) | (1 << 13),
    members: (1 << 14) | (1 << 15),
    messageContent: (1 << 18) | (1 << 19),
};

const _err = (message, status = 400) => Object.assign(new Error(message), { status });

// ── Discord ──────────────────────────────────────────────────────────────────

/** { status, body } from Discord. Network trouble → 502; never says anything about the token. */
const call = async (pathname, token) => {
    let res;
    try {
        res = await fetch(`${API}${pathname}`, {
            headers: { "User-Agent": "DiscordBot (node, 1.0)", ...(token ? { Authorization: `Bot ${token}` } : {}) },
            signal: AbortSignal.timeout(TIMEOUT_MS),
        });
    } catch (err) {
        throw _err(err?.name === "TimeoutError" ? "Discord did not answer in time" : "Could not reach Discord", 502);
    }
    let body = null;
    try {
        body = await res.json();
    } catch {
        /* not JSON (an HTML error page) — the status says enough */
    }
    return { status: res.status, body };
};

const rateLimited = (r) => {
    const s = Math.ceil(Number(r.body?.retry_after) || 1);
    return _err(`Discord is rate limiting the panel — try again in ${s}s`, 429);
};

const unexpected = (r) => _err(`Discord answered HTTP ${r.status}${r.body?.message ? ` (${r.body.message})` : ""}`, 502);

// ── Shapes ───────────────────────────────────────────────────────────────────

const avatarUrl = (u) =>
    u.avatar
        ? `${CDN}/avatars/${u.id}/${u.avatar}.${u.avatar.startsWith("a_") ? "gif" : "png"}?size=128`
        : `${CDN}/embed/avatars/${Number((BigInt(u.id) >> 22n) % 6n)}.png`;

const appIconUrl = (a) => (a.icon ? `${CDN}/app-icons/${a.id}/${a.icon}.png?size=128` : null);

const guildIconUrl = (g) => (g.icon ? `${CDN}/icons/${g.id}/${g.icon}.png?size=64` : null);

const bool = (v) => (typeof v === "boolean" ? v : null);

const shapeUser = (u) => ({
    id: u.id,
    username: u.username,
    globalName: u.global_name || null,
    avatarUrl: avatarUrl(u),
    verified: !!((u.public_flags || 0) & VERIFIED_BOT),
});

const shapeApp = (a) => {
    const flags = Number(a.flags) || 0;
    return {
        id: a.id,
        name: a.name,
        description: a.description || "",
        iconUrl: appIconUrl(a),
        public: bool(a.bot_public),
        requireCodeGrant: bool(a.bot_require_code_grant),
        owner: a.team
            ? { team: true, id: a.team.id, name: a.team.name }
            : a.owner
              ? { team: false, id: a.owner.id, name: a.owner.global_name || a.owner.username, username: a.owner.username }
              : null,
        guildCount: a.approximate_guild_count ?? null,
        userInstallCount: a.approximate_user_install_count ?? null,
        intents: Object.fromEntries(Object.entries(INTENTS).map(([k, bits]) => [k, !!(flags & bits)])),
        interactionsUrl: a.interactions_endpoint_url || null,
    };
};

const shapeGuild = (g) => ({
    id: g.id,
    name: g.name,
    iconUrl: guildIconUrl(g),
    owner: !!g.owner,
    members: g.approximate_member_count ?? null,
});

// ── Token check ──────────────────────────────────────────────────────────────

/** What people paste: `TOKEN=…` from a .env, quotes, a "Bot " prefix. */
const cleanToken = (raw) =>
    String(raw ?? "")
        .trim()
        .replace(/^[A-Z0-9_]+\s*=\s*/i, "")
        .replace(/^["'`]+|["'`]+$/g, "")
        .replace(/^Bot\s+/i, "")
        .trim();

/** The bot's user ID, which is the token's first part in base64 — readable even from a dead token. */
const idFromToken = (token) => {
    const first = token.split(".")[0];
    const id = Buffer.from(first.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
    return SNOWFLAKE.test(id) ? id : null;
};

/**
 * Is this bot token alive, and whose is it:
 *   { valid: false, idInToken, reason }
 *   { valid: true, bot, app, guilds, guildsMore }
 * app / guilds are null when Discord would not say (the token itself is fine).
 */
const checkToken = async (raw) => {
    const token = cleanToken(raw);
    if (!token) throw _err("Paste a bot token");
    if (!TOKEN_SHAPE.test(token)) throw _err("That does not look like a bot token");

    const me = await call("/users/@me", token);
    if (me.status === 401) {
        return {
            valid: false,
            idInToken: idFromToken(token),
            reason: "Discord does not accept this as a bot token: it was reset, the bot was deleted, or it is not a bot token",
        };
    }
    if (me.status === 429) throw rateLimited(me);
    if (me.status !== 200 || !me.body?.id) throw unexpected(me);

    const [app, guilds] = await Promise.all([
        call("/oauth2/applications/@me", token).catch(() => null),
        call(`/users/@me/guilds?with_counts=true&limit=${GUILD_PAGE}`, token).catch(() => null),
    ]);
    const list = guilds?.status === 200 && Array.isArray(guilds.body) ? guilds.body : null;
    return {
        valid: true,
        bot: shapeUser(me.body),
        app: app?.status === 200 && app.body?.id ? shapeApp(app.body) : null,
        guilds: list ? list.map(shapeGuild).sort((a, b) => (b.members ?? -1) - (a.members ?? -1)) : null,
        // Only the first page is read; the application's guildCount has the total.
        guildsMore: !!list && list.length >= GUILD_PAGE,
    };
};

// ── Application by ID (invite links) ─────────────────────────────────────────

/**
 * The application behind a client ID, from Discord's public application
 * endpoint (no token needed): { id, name, description, iconUrl, verified,
 * public, requireCodeGrant, bot }. bot = null → the application has no bot,
 * so a "bot" invite would fail.
 *
 * Bots made before late 2016 have a bot user ID that is NOT their application
 * ID (MEE6 is one), and an invite link needs the application's. When the ID
 * is not an application, the panel bot says what it is instead.
 */
const lookupApp = async (rawId) => {
    const id = String(rawId ?? "").trim();
    if (!SNOWFLAKE.test(id)) throw _err("An application ID is a number of 17–20 digits");

    const r = await call(`/applications/${id}/rpc`);
    if (r.status === 200 && r.body?.id) {
        const a = r.body;
        return {
            id: a.id,
            name: a.name,
            description: a.description || "",
            iconUrl: appIconUrl(a),
            verified: !!a.is_verified,
            public: bool(a.bot_public),
            requireCodeGrant: bool(a.bot_require_code_grant),
            bot: a.bot?.id ? shapeUser(a.bot) : null,
        };
    }
    if (r.status === 429) throw rateLimited(r);
    if (r.status !== 404 && r.status !== 400) throw unexpected(r);

    let user = null;
    try {
        user = await discordBus.fetchUser(id); // undefined while the bus is down
    } catch {
        /* no such user either */
    }
    if (user?.bot) {
        throw _err(`${user.username} is a bot, but this is its user ID, not its application ID — copy the Application ID from the Developer Portal`, 404);
    }
    if (user) throw _err(`${user.username} is a person, not a bot`, 404);
    throw _err("No Discord application has this ID", 404);
};

module.exports = { checkToken, lookupApp, cleanToken, idFromToken };
