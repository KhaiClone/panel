#!/usr/bin/env node
/**
 * Checks for upcoming decor (server/services/decorUpcoming.js + routes/decors.js
 * /upcoming + routes/decorsPublic.js /upcoming + decorSitePublisher's
 * data/upcoming.json): the decor bot is asked over the bus (`decor.upcoming`)
 * only once it announced the command; a theme shows by itself only while
 * Discord created it within NEW_DAYS (an old theme such as Spooky Night with a
 * locked bundle stays hidden) and the owner can show / hide / go back to auto;
 * opening dates = the owner's first day + door, in Vietnam dates; the first-day
 * guess for a one-door-a-day theme; when the background refresh is due; the
 * public list (shown themes with a locked door) and the decor site snapshot
 * committed apart from decors.json. The bus, shared store, GitHub and the
 * decor service are stubbed.
 * Run:  node scripts/decorUpcoming.test.js
 */

const path = require("path");
const http = require("http");
const assert = require("assert");
const express = require("express");
const { EventEmitter } = require("events");

// ── Stubs ────────────────────────────────────────────────────────────────────
const stub = (rel, exports) => {
    const p = require.resolve(path.join(__dirname, "..", "server", rel));
    require.cache[p] = { id: p, filename: p, loaded: true, exports };
};

const kv = new Map();
let decorOwner = null;
stub("services/sharedStore", {
    raw: () => ({
        prepare: () => ({
            get: (name) => (kv.has(name) ? { value: kv.get(name) } : undefined),
            run: (name, value) => void kv.set(name, value),
        }),
    }),
    nameRow: (name) => (name === "importedDecors" && decorOwner ? { owner: decorOwner, state: "active" } : null),
    events: new EventEmitter(),
    run: () => [],
});

const bus = { caps: new Set(), answer: null, calls: 0 };
stub("services/discordBus", {
    canHandle: (botId, cmd) => botId === decorOwner && bus.caps.has(cmd),
    request: async (botId, cmd) => {
        bus.calls++;
        assert.strictEqual(cmd, "decor.upcoming");
        if (bus.answer instanceof Error) throw bus.answer;
        return JSON.parse(JSON.stringify(bus.answer));
    },
});
stub("services/lifecycle", { guard: (fn) => fn });
stub("services/decorService", {
    onPanel: () => true,
    listDecors: async () => [{ sku_id: "1", name: "A decor" }],
    listCategories: async () => [{ sku_id: "9", name: "A theme" }],
});

// GitHub contents API, for the publisher.
const commits = [];
const axiosPath = require.resolve("axios", { paths: [path.join(__dirname, "..", "server")] });
require.cache[axiosPath] = {
    id: axiosPath,
    filename: axiosPath,
    loaded: true,
    exports: {
        create: () => ({
            get: async () => {
                throw Object.assign(new Error("Not Found"), { response: { status: 404 } });
            },
            put: async (url, body) => void commits.push({ path: url.split("/contents/")[1], message: body.message, text: Buffer.from(body.content, "base64").toString() }),
        }),
        get: async () => ({}),
    },
};

const up = require("../server/services/decorUpcoming");
const publisher = require("../server/services/decorSitePublisher");

// ── Fixtures ─────────────────────────────────────────────────────────────────
const DAY = 24 * 60 * 60 * 1000;
const snowflakeAt = (ms, n = 0) => String(((BigInt(ms) - 1420070400000n) << 22n) + BigInt(n));
const NEW_THEME = snowflakeAt(Date.now() - 22 * DAY, 1); // a calendar made three weeks ago
const OLD_THEME = snowflakeAt(Date.now() - 800 * DAY, 2); // Spooky Night style: years old
const item = (sku, door, open, extra = {}) => ({ sku_id: sku, product_id: `p${sku}`, name: `Item ${sku}`, type: 0, door, open, prices: { discord: 79000, discordNitro: 66000 }, ...extra });
const answer = () => ({
    fetchedAt: Date.parse("2026-12-02T07:00:00Z"), // 14:00 in Vietnam, Dec 2
    themes: [
        {
            sku_id: NEW_THEME,
            name: "12 Ngày Discord",
            banner: "https://cdn.discordapp.com/media/v1/collectibles-shop/banner",
            doors: 12,
            opened: 1,
            items: [item("11", 0, true), item("12", 1, false), item("13", 3, false, { type: 1000, items: ["14"] }), item("14", 3, false, { memberOf: "13" })],
        },
        { sku_id: OLD_THEME, name: "Đêm Kinh Hoàng", banner: null, doors: 10, opened: 9, items: [item("21", 0, true), item("22", 9, false, { type: 1000 })] },
    ],
});

let passed = 0;
let failed = 0;
const test = async (name, fn) => {
    try {
        await fn();
        passed++;
        console.log(`  ✓ ${name}`);
    } catch (err) {
        failed++;
        console.log(`  ✗ ${name}\n      ${err.stack || err.message}`);
    }
};

const listen = (app) =>
    new Promise((resolve) => {
        const server = app.listen(0, "127.0.0.1", () => resolve(server));
    });
const call = (server, method, url, body) =>
    new Promise((resolve, reject) => {
        const data = body === undefined ? null : JSON.stringify(body);
        const req = http.request(
            { host: "127.0.0.1", port: server.address().port, method, path: url, headers: data ? { "content-type": "application/json", "content-length": Buffer.byteLength(data) } : {} },
            (res) => {
                let text = "";
                res.on("data", (c) => (text += c));
                res.on("end", () => resolve({ status: res.statusCode, body: text ? JSON.parse(text) : null }));
            },
        );
        req.on("error", reject);
        if (data) req.write(data);
        req.end();
    });

(async () => {
    console.log("decorUpcoming");

    await test("nothing fetched yet: empty lists, no refresh without the decor data / the command", async () => {
        assert.deepStrictEqual(up.list().themes, []);
        assert.strictEqual(up.list().canRefresh, false);
        assert.deepStrictEqual(up.publicList(), []);
        await assert.rejects(up.refresh(), (e) => e.status === 503 && /not on the panel yet/.test(e.message));
        decorOwner = "bot-assistant";
        await assert.rejects(up.refresh(), (e) => e.status === 503 && /has not announced "decor\.upcoming"/.test(e.message));
        assert.strictEqual(bus.calls, 0);
        assert.strictEqual(up.list().last.ok, false);
    });

    await test("refresh stores the answer; only the new theme shows by itself", async () => {
        bus.caps.add("decor.upcoming");
        bus.answer = answer();
        const res = await up.refresh();
        assert.strictEqual(bus.calls, 1);
        assert.strictEqual(res.canRefresh, true);
        assert.strictEqual(res.themes.length, 2);
        const [first, second] = res.themes;
        assert.strictEqual(first.sku_id, NEW_THEME, "shown themes come first");
        assert.deepStrictEqual([first.auto, first.shown, first.show], [true, true, null]);
        assert.deepStrictEqual([second.auto, second.shown], [false, false]);
        assert.deepStrictEqual(up.publicList().map((t) => t.sku_id), [NEW_THEME]);
        assert.ok(res.last.ok && /2 theme\(s\) with locked doors, 1 shown/.test(res.last.message), res.last.message);
    });

    await test("a refresh at the same time asks the bot once", async () => {
        const before = bus.calls;
        await Promise.all([up.refresh(), up.refresh()]);
        assert.strictEqual(bus.calls, before + 1);
    });

    await test("an answer the panel cannot read is refused and the old list stays", async () => {
        bus.answer = { themes: [{ name: "no id" }] };
        await assert.rejects(up.refresh(), (e) => e.status === 502);
        bus.answer = new Error("Discord shop answered 401");
        await assert.rejects(up.refresh(), /401/);
        assert.strictEqual(up.list().themes.length, 2);
        assert.strictEqual(up.list().last.ok, false);
        bus.answer = answer();
    });

    await test("show / hide / auto per theme", async () => {
        assert.strictEqual(up.setTheme(NEW_THEME, { show: false }).shown, false);
        assert.deepStrictEqual(up.publicList(), []);
        assert.strictEqual(up.setTheme(OLD_THEME, { show: true }).shown, true);
        assert.deepStrictEqual(up.publicList().map((t) => t.sku_id), [OLD_THEME]);
        const back = up.setTheme(NEW_THEME, { show: null });
        assert.deepStrictEqual([back.show, back.shown], [null, true]);
        up.setTheme(OLD_THEME, { show: null });
        assert.deepStrictEqual(up.publicList().map((t) => t.sku_id), [NEW_THEME]);
        assert.throws(() => up.setTheme(NEW_THEME, { show: "yes" }), (e) => e.status === 400);
        assert.throws(() => up.setTheme("123", { show: true }), (e) => e.status === 404 && /press Refresh/.test(e.message));
    });

    await test("first day → each item's opening date by door (members share the bundle's)", async () => {
        const v = up.setTheme(NEW_THEME, { firstDay: "2026-12-02" });
        assert.strictEqual(v.firstDay, "2026-12-02");
        assert.deepStrictEqual(v.items.map((i) => [i.sku_id, i.opensOn]), [["11", "2026-12-02"], ["12", "2026-12-03"], ["13", "2026-12-05"], ["14", "2026-12-05"]]);
        assert.deepStrictEqual(up.publicList()[0].items.map((i) => i.opensOn), ["2026-12-02", "2026-12-03", "2026-12-05", "2026-12-05"]);
        assert.throws(() => up.setTheme(NEW_THEME, { firstDay: "2026-02-30" }), (e) => e.status === 400);
        assert.throws(() => up.setTheme(NEW_THEME, { firstDay: "02/12/2026" }), (e) => e.status === 400);
        assert.strictEqual(up.setTheme(NEW_THEME, { firstDay: null }).items[0].opensOn, null);
        assert.strictEqual(up.setTheme(NEW_THEME, { firstDay: "2026-12-31" }).items[2].opensOn, "2027-01-03", "across the year end");
        up.setTheme(NEW_THEME, { firstDay: "2026-12-02" });
    });

    await test("first-day guess for a one-door-a-day theme", async () => {
        const at = Date.parse("2026-12-02T18:00:00Z"); // 01:00 on Dec 3 in Vietnam
        const items = (open) => open.map((d) => ({ door: d, open: true })).concat([{ door: 9, open: false }]);
        assert.strictEqual(up.suggestFirstDay({ items: items([0]) }, at), "2026-12-03");
        assert.strictEqual(up.suggestFirstDay({ items: items([0, 1]) }, at), "2026-12-02");
        assert.strictEqual(up.suggestFirstDay({ items: items([0, 0, 1]) }, at), "2026-12-02", "two items behind one door");
        assert.strictEqual(up.suggestFirstDay({ items: items([0, 2]) }, at), null, "not a prefix of the doors");
        assert.strictEqual(up.suggestFirstDay({ items: items([]) }, at), null);
        assert.strictEqual(up.list().themes.find((t) => t.sku_id === NEW_THEME).suggestedFirstDay, "2026-12-02");
    });

    await test("Vietnam dates and snowflake times", async () => {
        assert.strictEqual(up.vnDay(Date.parse("2026-12-02T16:59:00Z")), "2026-12-02");
        assert.strictEqual(up.vnDay(Date.parse("2026-12-02T17:00:00Z")), "2026-12-03");
        assert.strictEqual(new Date(up.snowflakeTime("1569803532339519578")).toISOString().slice(0, 10), "2026-11-10");
        assert.strictEqual(up.snowflakeTime("not an id"), null);
        assert.ok(up.isDay("2026-12-02") && !up.isDay("2026-13-01") && !up.isDay(20261202));
    });

    await test("background refresh: due when stale or after 00:15 of a new Vietnam day", async () => {
        const stored = JSON.parse(kv.get("__decor.upcoming"));
        const at = (iso) => {
            stored.fetchedAt = Date.parse(iso);
            kv.set("__decor.upcoming", JSON.stringify(stored));
        };
        at("2026-12-02T07:00:00Z"); // 14:00 VN
        assert.strictEqual(up.due(Date.parse("2026-12-02T08:00:00Z")), false, "an hour later");
        assert.strictEqual(up.due(Date.parse("2026-12-02T10:00:00Z")), true, "three hours later");
        at("2026-12-02T16:30:00Z"); // 23:30 VN
        assert.strictEqual(up.due(Date.parse("2026-12-02T17:10:00Z")), false, "00:10 VN: the door may not be open yet");
        assert.strictEqual(up.due(Date.parse("2026-12-02T17:16:00Z")), true, "00:16 VN, a new day");
        kv.delete("__decor.upcoming");
        assert.strictEqual(up.due(), true, "never fetched");
        kv.set("__decor.upcoming", JSON.stringify(stored));
    });

    await test("the public list leaves out a theme whose doors are all open", async () => {
        bus.answer = answer();
        bus.answer.themes[0].items.forEach((i) => (i.open = true));
        await up.refresh();
        assert.deepStrictEqual(up.publicList(), []);
        assert.strictEqual(up.list().themes.length, 2, "the page still lists it");
        bus.answer = answer();
        await up.refresh();
    });

    await test("routes: /api/decors/upcoming (page) and /api/public/decors/upcoming", async () => {
        const app = express();
        app.use(express.json());
        app.use("/api/decors", require("../server/routes/decors"));
        app.use("/api/public/decors", require("../server/routes/decorsPublic"));
        const server = await listen(app);
        try {
            const page = await call(server, "GET", "/api/decors/upcoming");
            assert.strictEqual(page.status, 200);
            assert.strictEqual(page.body.themes.length, 2);
            const put = await call(server, "PUT", `/api/decors/upcoming/themes/${OLD_THEME}`, { show: true, firstDay: "2026-12-20" });
            assert.strictEqual(put.status, 200);
            assert.deepStrictEqual([put.body.shown, put.body.items[1].opensOn], [true, "2026-12-29"]);
            const bad = await call(server, "PUT", `/api/decors/upcoming/themes/${OLD_THEME}`, { firstDay: "soon" });
            assert.deepStrictEqual([bad.status, bad.body.error], [400, "firstDay must be a date like 2026-12-02"]);
            const pub = await call(server, "GET", "/api/public/decors/upcoming");
            assert.strictEqual(pub.status, 200);
            assert.deepStrictEqual(pub.body.map((t) => t.sku_id).sort(), [NEW_THEME, OLD_THEME].sort());
            assert.ok(!("show" in pub.body[0]) && !("suggestedFirstDay" in pub.body[0]), "owner settings stay off the public list");
            assert.deepStrictEqual(pub.body.find((t) => t.sku_id === NEW_THEME).items[0].prices, { discord: 79000, discordNitro: 66000 });
            bus.caps.delete("decor.upcoming");
            const refused = await call(server, "POST", "/api/decors/upcoming/refresh");
            assert.strictEqual(refused.status, 503);
            bus.caps.add("decor.upcoming");
            const ok = await call(server, "POST", "/api/decors/upcoming/refresh");
            assert.strictEqual(ok.status, 200);
            up.setTheme(OLD_THEME, { show: null, firstDay: null });
        } finally {
            server.close();
        }
    });

    await test("decor site: data/upcoming.json committed on its own, only when it changed", async () => {
        process.env.DECOR_SITE_GITHUB_TOKEN = "test";
        commits.length = 0;
        let r = await publisher.publish();
        assert.ok(r.ok, r.message);
        assert.deepStrictEqual(commits.map((c) => c.path), ["data/decors.json", "data/categories.json", "data/upcoming.json"]);
        assert.deepStrictEqual(JSON.parse(commits[2].text).map((t) => t.sku_id), [NEW_THEME]);
        commits.length = 0;
        r = await publisher.publish();
        assert.ok(/Unchanged/.test(r.message));
        up.setTheme(NEW_THEME, { firstDay: "2026-12-03" });
        r = await publisher.publish();
        assert.deepStrictEqual(commits.map((c) => c.path), ["data/upcoming.json"], "decors.json is not re-committed");
        assert.ok(/upcoming decor \(1 theme\(s\)\)/.test(r.message), r.message);
        delete process.env.DECOR_SITE_GITHUB_TOKEN;
    });

    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
})();
