#!/usr/bin/env node
/**
 * Checks for the Discord-bot tools on the Tools page (server/services/botTools.js +
 * routes/tools.js): the token check cleans what people paste (TOKEN=…, quotes, "Bot "),
 * tells a dead token apart from Discord trouble, reads the bot ID out of a dead token,
 * shapes the bot / application / servers, and never lets the token out — not in an
 * answer, not in a log. The invite lookup finds applications by ID and says what a
 * non-application ID is (a bot's user ID, a person). Discord (fetch) and the panel bot
 * (discordBus) are stubbed; the token is put together at run time.
 * Run:  node scripts/botTools.test.js
 */

const path = require("path");
const http = require("http");
const assert = require("assert");
const express = require("express");

// ── Stubs ────────────────────────────────────────────────────────────────────
const stub = (rel, exports) => {
    const p = require.resolve(path.join(__dirname, "..", "server", rel));
    require.cache[p] = { id: p, filename: p, loaded: true, exports };
};

// The panel bot: people and bots by user ID.
const USERS = {
    "159985870458322944": { id: "159985870458322944", username: "oldbot", bot: true },
    "222222222222222222": { id: "222222222222222222", username: "someone", bot: false },
};
stub("services/discordBus", {
    fetchUser: async (id) => {
        if (USERS[id]) return USERS[id];
        throw Object.assign(new Error("Unknown User"), { code: 10013 });
    },
});

// The video downloader is not part of these checks (scripts/videoDownloader.test.js).
stub("services/videoDownloader", {});

// A fake token for bot 123456789012345678 — never a real-looking literal in the repo.
const BOT_ID = "123456789012345678";
const b64 = (s) => Buffer.from(s).toString("base64").replace(/=+$/, "");
const TOKEN = [b64(BOT_ID), "Zz" + "Yy" + "Xx", "q".repeat(10) + "-" + "w".repeat(16)].join(".");
const DEAD = [b64("987654321098765432"), "Aa" + "Bb" + "Cc", "e".repeat(27)].join(".");

// Discord: answers by path; `seen` keeps what was asked (path + Authorization).
let seen = [];
let mode = "ok";
const reply = (status, body) => ({ status, json: async () => body });
global.fetch = async (url, opts = {}) => {
    const u = new URL(url);
    const auth = opts.headers?.Authorization || null;
    seen.push({ path: u.pathname + u.search, auth });
    const p = u.pathname.replace(/^\/api\/v10/, "");
    if (mode === "down") throw Object.assign(new Error("connect ECONNREFUSED"), { name: "TypeError" });
    if (mode === "slow") throw Object.assign(new Error("timed out"), { name: "TimeoutError" });
    if (mode === "limited") return reply(429, { message: "You are being rate limited.", retry_after: 2.4 });

    if (p.startsWith("/applications/") && p.endsWith("/rpc")) {
        const id = p.split("/")[2];
        if (id === "235148962103951360") {
            return reply(200, {
                id, name: "carl-bot", icon: "abc", description: "Multipurpose", is_verified: true, bot_public: true, bot_require_code_grant: false,
                bot: { id, username: "Carl-bot", avatar: "a_def", public_flags: 65536 },
            });
        }
        if (id === "333333333333333333") return reply(200, { id, name: "No bot app", icon: null, bot_public: false });
        return reply(404, { message: "Unknown Application", code: 10002 });
    }
    if (auth !== `Bot ${TOKEN}`) return reply(401, { message: "401: Unauthorized", code: 0 });
    if (p === "/users/@me") return reply(200, { id: BOT_ID, username: "shopbot", global_name: "Shop Bot", avatar: null, bot: true, public_flags: 0 });
    if (p === "/oauth2/applications/@me") {
        return reply(200, {
            id: BOT_ID, name: "shopbot", icon: "ic", description: "", bot_public: false, bot_require_code_grant: false,
            owner: { id: "444444444444444444", username: "khai", global_name: "Khai" },
            approximate_guild_count: 3, approximate_user_install_count: 0,
            flags: (1 << 13) | (1 << 19), // Presence + Message Content (limited), no Members
        });
    }
    if (p === "/users/@me/guilds") {
        return reply(200, [
            { id: "1", name: "Small", icon: null, owner: false, approximate_member_count: 5 },
            { id: "2", name: "Big", icon: "gi", owner: true, approximate_member_count: 900 },
        ]);
    }
    return reply(404, { message: "Not found" });
};

// Everything printed while the tests run, to prove the token is never in it.
const printed = [];
for (const k of ["log", "info", "warn", "error"]) {
    const orig = console[k].bind(console);
    console[k] = (...a) => {
        printed.push(a.map(String).join(" "));
        orig(...a);
    };
}

const tools = require("../server/services/botTools");
const router = require("../server/routes/tools").panel;

let failures = 0;
const test = async (name, fn) => {
    try {
        await fn();
        console.log(`  ✓ ${name}`);
    } catch (err) {
        failures++;
        console.log(`  ✗ ${name}\n    ${err.stack}`);
    }
};
const rejects = async (fn, status, re) => {
    try {
        await fn();
    } catch (err) {
        assert.strictEqual(err.status, status, `expected ${status}, got ${err.status}: ${err.message}`);
        if (re) assert.match(err.message, re);
        return err;
    }
    throw new Error(`expected HTTP ${status}, nothing was thrown`);
};

(async () => {
    console.log("Bot tools");

    await test("token: a whole .env line, quotes and a Bot prefix are cleaned off", async () => {
        for (const raw of [TOKEN, ` Bot ${TOKEN} `, `"${TOKEN}"`, `DISCORD_TOKEN=${TOKEN}`, `TOKEN = 'Bot ${TOKEN}'`]) {
            seen = [];
            const r = await tools.checkToken(raw);
            assert.strictEqual(r.valid, true, raw);
            assert.strictEqual(seen[0].auth, `Bot ${TOKEN}`);
        }
    });

    await test("token: the bot, its application and its servers", async () => {
        const r = await tools.checkToken(TOKEN);
        assert.deepStrictEqual(
            { id: r.bot.id, username: r.bot.username, globalName: r.bot.globalName, verified: r.bot.verified },
            { id: BOT_ID, username: "shopbot", globalName: "Shop Bot", verified: false },
        );
        assert.match(r.bot.avatarUrl, /\/embed\/avatars\/\d\.png$/);
        assert.strictEqual(r.app.public, false);
        assert.deepStrictEqual(r.app.owner, { team: false, id: "444444444444444444", name: "Khai", username: "khai" });
        assert.deepStrictEqual(r.app.intents, { presence: true, members: false, messageContent: true });
        assert.strictEqual(r.app.guildCount, 3);
        assert.deepStrictEqual(r.guilds.map((g) => g.name), ["Big", "Small"], "most members first");
        assert.strictEqual(r.guilds[0].owner, true);
        assert.match(r.guilds[0].iconUrl, /\/icons\/2\/gi\.png/);
        assert.strictEqual(r.guildsMore, false);
        assert.ok(seen.some((s) => s.path.startsWith("/api/v10/users/@me/guilds?with_counts=true")));
    });

    await test("token: a dead one is not an error, and names the bot it was for", async () => {
        const r = await tools.checkToken(DEAD);
        assert.strictEqual(r.valid, false);
        assert.strictEqual(r.idInToken, "987654321098765432");
        assert.match(r.reason, /reset|deleted/);
        assert.strictEqual(r.bot, undefined);
    });

    await test("token: empty or not token-shaped → 400, Discord is not asked", async () => {
        seen = [];
        await rejects(() => tools.checkToken(""), 400, /Paste/);
        await rejects(() => tools.checkToken("hello world"), 400, /does not look like/);
        await rejects(() => tools.checkToken("a.b"), 400);
        assert.strictEqual(seen.length, 0);
    });

    await test("token: rate limit, Discord down, timeout → their own statuses", async () => {
        mode = "limited";
        await rejects(() => tools.checkToken(TOKEN), 429, /try again in 3s/);
        mode = "down";
        await rejects(() => tools.checkToken(TOKEN), 502, /Could not reach Discord/);
        mode = "slow";
        await rejects(() => tools.checkToken(TOKEN), 502, /in time/);
        mode = "ok";
    });

    await test("token: application or server list failing still answers for the bot", async () => {
        const orig = global.fetch;
        global.fetch = async (url, opts) => (String(url).includes("/oauth2/") || String(url).includes("/guilds") ? reply(500, {}) : orig(url, opts));
        try {
            const r = await tools.checkToken(TOKEN);
            assert.strictEqual(r.valid, true);
            assert.strictEqual(r.app, null);
            assert.strictEqual(r.guilds, null);
        } finally {
            global.fetch = orig;
        }
    });

    await test("invite lookup: an application, with its bot", async () => {
        seen = [];
        const a = await tools.lookupApp(" 235148962103951360 ");
        assert.strictEqual(a.name, "carl-bot");
        assert.strictEqual(a.verified, true);
        assert.strictEqual(a.public, true);
        assert.strictEqual(a.requireCodeGrant, false);
        assert.strictEqual(a.bot.username, "Carl-bot");
        assert.match(a.bot.avatarUrl, /\.gif\?size=128$/);
        assert.strictEqual(seen[0].auth, null, "the public lookup sends no token");
    });

    await test("invite lookup: an application without a bot", async () => {
        const a = await tools.lookupApp("333333333333333333");
        assert.strictEqual(a.bot, null);
        assert.strictEqual(a.public, false);
        assert.strictEqual(a.requireCodeGrant, null);
    });

    await test("invite lookup: a bot's user ID, a person, nothing, a bad ID", async () => {
        await rejects(() => tools.lookupApp("159985870458322944"), 404, /oldbot is a bot, but this is its user ID/);
        await rejects(() => tools.lookupApp("222222222222222222"), 404, /someone is a person/);
        await rejects(() => tools.lookupApp("555555555555555555"), 404, /No Discord application/);
        await rejects(() => tools.lookupApp("12ab"), 400, /17–20 digits/);
        mode = "limited";
        await rejects(() => tools.lookupApp("235148962103951360"), 429);
        mode = "ok";
    });

    // ── Routes ───────────────────────────────────────────────────────────────
    const app = express();
    app.use(express.json());
    app.use("/api/tools", router);
    const server = await new Promise((res) => {
        const s = app.listen(0, () => res(s));
    });
    const { port } = server.address();
    const call = (method, p, body) =>
        new Promise((resolve, reject) => {
            const data = body ? JSON.stringify(body) : null;
            const req = http.request(
                { port, path: p, method, headers: data ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data) } : {} },
                (res) => {
                    let buf = "";
                    res.on("data", (c) => (buf += c));
                    res.on("end", () => resolve({ status: res.statusCode, raw: buf, body: buf ? JSON.parse(buf) : null }));
                },
            );
            req.on("error", reject);
            if (data) req.write(data);
            req.end();
        });

    await test("route: POST /bot-token/check answers, and the token is not in it", async () => {
        const r = await call("POST", "/api/tools/bot-token/check", { token: `Bot ${TOKEN}` });
        assert.strictEqual(r.status, 200);
        assert.strictEqual(r.body.valid, true);
        assert.ok(!r.raw.includes(TOKEN));
        const dead = await call("POST", "/api/tools/bot-token/check", { token: DEAD });
        assert.strictEqual(dead.status, 200);
        assert.strictEqual(dead.body.valid, false);
        assert.ok(!dead.raw.includes(DEAD));
    });

    await test("route: errors are { error } with their status", async () => {
        const r = await call("POST", "/api/tools/bot-token/check", {});
        assert.strictEqual(r.status, 400);
        assert.match(r.body.error, /Paste/);
        const l = await call("GET", "/api/tools/bot-invite/app/222222222222222222");
        assert.strictEqual(l.status, 404);
        const ok = await call("GET", "/api/tools/bot-invite/app/235148962103951360");
        assert.strictEqual(ok.status, 200);
        assert.strictEqual(ok.body.name, "carl-bot");
    });

    await test("the token was never printed", async () => {
        const all = printed.join("\n");
        assert.ok(!all.includes(TOKEN.split(".")[2]) && !all.includes(DEAD.split(".")[2]));
    });

    server.close();
    console.log(failures ? `\n${failures} failed` : "\nall passed");
    process.exit(failures ? 1 : 0);
})();
