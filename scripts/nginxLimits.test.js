#!/usr/bin/env node
/**
 * Checks for the panel's half of the nginx rate limits (server/services/nginxLimits.js)
 * and the 30-second answers of the public decor routes (server/routes/decorsPublic.js).
 * The agent renders the limits (agent/services/nginxLimits.test.js covers that); the
 * panel only sends every agent the addresses never limited — every node's own and the
 * WireGuard overlay — and must not trip over agents older than 1.16.0.
 * The nodes and the decor services are stubbed.
 * Run:  node scripts/nginxLimits.test.js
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

stub("db", {}); // wgService loads it; nothing here reads it

const nodes = [
    { _id: "a", name: "A", host: "203.0.113.7", controlHost: "127.0.0.1" },
    { _id: "b", name: "B", host: "198.51.100.4", controlHost: "10.88.0.3" },
    { _id: "c", name: "C", host: "node-c.example.com" },
    { _id: "d", name: "D", host: "2001:DB8::9" },
    { _id: "old", name: "Old", host: "192.0.2.10" },
    { _id: "down", name: "Down", host: "192.0.2.11" },
    { _id: "broken", name: "Broken", host: "192.0.2.12" },
];
const sent = []; // { nodeId, path, data }
stub("services/nodeService", {
    getNodes: async () => nodes,
    isNodeOffline: (id) => id === "down",
    agentRequest: async (node, method, urlPath, { data } = {}) => {
        sent.push({ nodeId: node._id, method, path: urlPath, data });
        if (node._id === "old") throw Object.assign(new Error("[Node Old] Request failed with status code 404"), { agentStatus: 404 });
        if (node._id === "broken") throw new Error("[Node Broken] ECONNREFUSED");
        if (node._id === "c") return { ready: false, changed: false, error: "nginx rejected the rate limits: x", patched: [] };
        return { ready: true, changed: node._id === "a", error: null, patched: node._id === "a" ? ["123-site"] : [] };
    },
});
stub("services/lifecycle", { guard: (fn) => fn });

const decorCalls = { decors: 0, categories: 0 };
let decorsFail = false;
stub("services/decorService", {
    listDecors: async () => {
        decorCalls.decors++;
        if (decorsFail) throw new Error("db busy");
        return [{ id: decorCalls.decors }];
    },
    listCategories: async () => {
        decorCalls.categories++;
        return [{ id: "theme" }];
    },
});
stub("services/decorUpcoming", { publicList: () => [] });

const limits = require("../server/services/nginxLimits");
const { OVERLAY_CIDR } = require("../server/services/wgService");

// ── Harness ──────────────────────────────────────────────────────────────────
let failures = 0;
const test = async (name, fn) => {
    try {
        await fn();
        console.log(`  ✓ ${name}`);
    } catch (err) {
        failures++;
        console.log(`  ✗ ${name}\n      ${err.stack || err.message}`);
    }
};

// Count console.warn lines while fn runs (the "told once" checks).
const warnings = async (fn) => {
    const seen = [];
    const orig = console.warn;
    const origLog = console.log;
    console.warn = (...a) => seen.push(a.join(" "));
    console.log = () => {};
    try {
        await fn();
    } finally {
        console.warn = orig;
        console.log = origLog;
    }
    return seen;
};

(async () => {
    console.log("trustedFrom");

    await test("node IPs and the overlay range; hostnames and loopback left out; sorted, once each", () => {
        assert.strictEqual(OVERLAY_CIDR, "10.88.0.0/24");
        const list = limits.trustedFrom(nodes);
        assert.deepStrictEqual(list, ["10.88.0.0/24", "10.88.0.3", "192.0.2.10", "192.0.2.11", "192.0.2.12", "198.51.100.4", "2001:db8::9", "203.0.113.7"].sort());
        assert.ok(!list.includes("127.0.0.1") && !list.some((x) => x.includes("example.com")));
        assert.deepStrictEqual(limits.trustedFrom([{ host: "203.0.113.7" }, { host: "203.0.113.7" }], null), ["203.0.113.7"]);
    });

    console.log("pushAll");

    await test("every node not known to be offline gets the same list on POST /nginx/limits", async () => {
        sent.length = 0;
        let results;
        await warnings(async () => { results = await limits.pushAll(); });
        assert.deepStrictEqual(sent.map((s) => s.nodeId).sort(), ["a", "b", "broken", "c", "d", "old"]);
        for (const s of sent) {
            assert.strictEqual(s.method, "post");
            assert.strictEqual(s.path, "/nginx/limits");
            assert.deepStrictEqual(s.data.trusted, limits.trustedFrom(nodes));
        }
        const by = Object.fromEntries(results.map((r) => [r.nodeId, r]));
        assert.strictEqual(by.down.skipped, "offline");
        assert.strictEqual(by.old.skipped, "agent older than 1.16.0");
        assert.strictEqual(by.old.ok, false);
        assert.strictEqual(by.a.ok, true);
        assert.deepStrictEqual(by.a.patched, ["123-site"]);
        assert.strictEqual(by.c.ok, false);
        assert.match(by.broken.error, /ECONNREFUSED/);
    });

    await test("a node that stays broken is reported once, an old agent never", async () => {
        const again = await warnings(() => limits.pushAll());
        assert.deepStrictEqual(again, [], "warned again for the same problems");
        // (the first run above warned for C and Broken only)
        const fresh = require.resolve("../server/services/nginxLimits");
        delete require.cache[fresh];
        const reloaded = require("../server/services/nginxLimits");
        const first = await warnings(() => reloaded.pushAll());
        assert.strictEqual(first.length, 2, first.join("\n"));
        assert.ok(first.some((w) => w.includes("C:") && w.includes("not installed")));
        assert.ok(first.some((w) => w.includes("Broken:") && w.includes("ECONNREFUSED")));
        assert.ok(!first.some((w) => w.includes("Old")));
    });

    console.log("GET /api/public/decors (30-second answers)");

    const app = express();
    app.use("/api/public/decors", require("../server/routes/decorsPublic"));
    app.use((err, req, res, _next) => res.status(500).json({ error: err.message }));
    const server = await new Promise((r) => { const s = app.listen(0, "127.0.0.1", () => r(s)); });
    const get = (p) => new Promise((resolve, reject) => {
        http.get({ host: "127.0.0.1", port: server.address().port, path: p }, (res) => {
            let s = "";
            res.on("data", (d) => (s += d)).on("end", () => resolve({ status: res.statusCode, body: JSON.parse(s || "null") }));
        }).on("error", reject);
    });

    await test("many calls inside 30 seconds build the list once", async () => {
        const answers = await Promise.all([get("/api/public/decors"), get("/api/public/decors"), get("/api/public/decors")]);
        answers.push(await get("/api/public/decors"));
        assert.strictEqual(decorCalls.decors, 1);
        for (const a of answers) assert.deepStrictEqual(a.body, [{ id: 1 }]);
        await get("/api/public/decors/categories");
        await get("/api/public/decors/categories");
        assert.strictEqual(decorCalls.categories, 1);
    });

    await test("a failed build is not kept: the next call tries again", async () => {
        // a fresh copy of the route, with its own empty cache
        delete require.cache[require.resolve("../server/routes/decorsPublic")];
        const app2 = express();
        app2.use("/d", require("../server/routes/decorsPublic"));
        app2.use((err, req, res, _next) => res.status(500).json({ error: err.message }));
        const s2 = await new Promise((r) => { const s = app2.listen(0, "127.0.0.1", () => r(s)); });
        const get2 = (p) => new Promise((resolve, reject) => {
            http.get({ host: "127.0.0.1", port: s2.address().port, path: p }, (res) => {
                let s = "";
                res.on("data", (d) => (s += d)).on("end", () => resolve(res.statusCode));
            }).on("error", reject);
        });
        decorsFail = true;
        const before = decorCalls.decors;
        assert.strictEqual(await get2("/d"), 500);
        decorsFail = false;
        assert.strictEqual(await get2("/d"), 200);
        assert.strictEqual(decorCalls.decors, before + 2);
        s2.close();
    });

    server.close();
    if (failures) {
        console.log(`\n${failures} check(s) failed`);
        process.exit(1);
    }
    console.log("\nAll checks passed");
})();
