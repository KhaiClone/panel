#!/usr/bin/env node
/**
 * Checks for the panel's half of fail2ban on the nodes (server/services/nodeFail2ban.js,
 * its hook in server/services/nginxLimits.js and the two routes in server/routes/nodes.js).
 * The agent writes and runs the jail (agent/services/fail2ban.test.js covers that); the
 * panel reads who is banned from each push of the nginx limits and turns changes into
 * panel-log lines, shows the jail on the node's page and unbans.
 * The nodes, the db and the panel log are stubbed.
 * Run:  node scripts/nodeFail2ban.test.js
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

const nodes = [
    { _id: "a", name: "A", host: "203.0.113.7" },
    { _id: "old", name: "Old", host: "198.51.100.4" },
];
// What node A's agent says about its jail at the next push / status call.
let jail = { installed: true, running: true, active: true, changed: false, error: null, banned: [] };
const sent = [];
stub("db", { findOne: async (col, q) => nodes.find((n) => n._id === q._id) || null });
stub("services/nodeService", {
    getNodes: async () => nodes,
    isNodeOffline: () => false,
    agentRequest: async (node, method, urlPath, { data, timeout } = {}) => {
        sent.push({ nodeId: node._id, method, path: urlPath, data, timeout });
        if (node._id === "old") {
            if (urlPath === "/nginx/limits") return { ready: true, changed: false, error: null, patched: [] }; // 1.16.0: no fail2ban
            throw Object.assign(new Error("[Node Old] Request failed with status code 404"), { agentStatus: 404 });
        }
        if (urlPath === "/nginx/limits") return { ready: true, changed: false, error: null, patched: [], fail2ban: jail };
        if (urlPath === "/fail2ban") return { jail: "bot-panel-limit", ...jail };
        if (urlPath === "/fail2ban/unban") {
            if (data?.ip === "bad") throw Object.assign(new Error("[Node A] Not an IP address"), { status: 400 });
            return { ip: data.ip, unbanned: jail.banned.some((b) => b.ip === data.ip) };
        }
        throw new Error(`unexpected ${urlPath}`);
    },
});
stub("services/lifecycle", { guard: (fn) => fn });
const logged = [];
stub("services/panelLog", { add: (kind, text) => logged.push({ kind, text }) });
for (const s of ["nodeSetup", "nodeJoin", "nodeRemoval", "nodeLogrotate", "historyService"]) stub(`services/${s}`, {});

const f2b = require("../server/services/nodeFail2ban");
const limits = require("../server/services/nginxLimits");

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

const quietly = async (fn) => {
    const orig = { warn: console.warn, log: console.log };
    const seen = [];
    console.warn = (...a) => seen.push(a.join(" "));
    console.log = (...a) => (String(a[0]).startsWith("[Fail2ban]") || String(a[0]).startsWith("[Limits]") ? seen.push(a.join(" ")) : orig.log(...a));
    try {
        await fn();
    } finally {
        Object.assign(console, orig);
    }
    return seen;
};

const ban = (ip, until = Date.UTC(2026, 11, 5, 11)) => ({ ip, at: until - 3600_000, until });
const push = () => quietly(() => limits.pushAll());

(async () => {
    console.log("ban tracking (through the nginx limits push)");

    await test("the first answer only seeds: bans already there are not news", async () => {
        jail = { ...jail, banned: [ban("203.0.113.50")] };
        await push();
        assert.deepStrictEqual(logged, []);
    });

    await test("a new ban is one system line with the node, address and end; nothing for the 1.16.0 agent", async () => {
        jail = { ...jail, banned: [ban("203.0.113.50"), ban("2001:db8::66")] };
        await push();
        assert.strictEqual(logged.length, 1, JSON.stringify(logged));
        assert.strictEqual(logged[0].kind, "system");
        assert.match(logged[0].text, /^fail2ban on \*\*A\*\*: blocked `2001:db8::66` from ports 80\/443 until <t:\d+:f>/);
        logged.length = 0;
    });

    await test("unchanged: nothing", async () => {
        await push();
        assert.deepStrictEqual(logged, []);
    });

    await test("a ban that ran out: let in again", async () => {
        jail = { ...jail, banned: [ban("2001:db8::66")] };
        await push();
        assert.deepStrictEqual(logged.map((l) => [l.kind, l.text]), [["system", "fail2ban on **A**: `203.0.113.50` let in again (ban over)"]]);
        logged.length = 0;
    });

    await test("jail stopped then back: its list seeds again, no flood of old bans", async () => {
        jail = { ...jail, active: false, banned: [] };
        await push();
        jail = { ...jail, active: true, banned: [ban("2001:db8::66"), ban("203.0.113.51")] };
        await push();
        assert.deepStrictEqual(logged, []);
    });

    await test("a problem is warned once, not at every push", async () => {
        jail = { ...jail, error: "the agent's user may not run fail2ban-client through sudo" };
        const first = await push();
        const second = await push();
        assert.strictEqual(first.filter((l) => l.includes("[Fail2ban] A:")).length, 1, first.join("\n"));
        assert.strictEqual(second.filter((l) => l.includes("[Fail2ban]")).length, 0);
        jail = { ...jail, error: null };
        const fixed = await push();
        assert.ok(fixed.some((l) => l === "[Fail2ban] A: jail running"), fixed.join("\n"));
    });

    console.log("routes (/api/nodes/:id/fail2ban)");

    const app = express();
    app.use(express.json());
    app.use("/api/nodes", require("../server/routes/nodes"));
    app.use((err, req, res, _next) => res.status(err.status || 500).json({ error: err.message }));
    const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
    const call = (method, url, body) => new Promise((resolve, reject) => {
        const data = body === undefined ? "" : JSON.stringify(body);
        const req = http.request({ host: "127.0.0.1", port: server.address().port, path: url, method, headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data) } }, (res) => {
            let s = "";
            res.on("data", (d) => (s += d)).on("end", () => resolve({ status: res.statusCode, body: JSON.parse(s || "{}") }));
        });
        req.on("error", reject);
        req.end(data);
    });

    await test("GET: the agent's answer, marked supported; an agent older than 1.17.0 → supported: false", async () => {
        const r = await call("GET", "/api/nodes/a/fail2ban");
        assert.strictEqual(r.status, 200);
        assert.deepStrictEqual({ supported: r.body.supported, active: r.body.active, n: r.body.banned.length }, { supported: true, active: true, n: 2 });
        assert.deepStrictEqual((await call("GET", "/api/nodes/old/fail2ban")).body, { supported: false });
        assert.strictEqual((await call("GET", "/api/nodes/nope/fail2ban")).status, 404);
    });

    await test("unban: owner line in the panel log, and the next push does not call it a ban that ran out", async () => {
        logged.length = 0;
        const r = await call("POST", "/api/nodes/a/fail2ban/unban", { ip: "203.0.113.51" });
        assert.deepStrictEqual(r.body, { ip: "203.0.113.51", unbanned: true });
        assert.deepStrictEqual(logged.map((l) => [l.kind, l.text]), [["owner", "fail2ban on **A**: `203.0.113.51` unblocked on the panel"]]);
        logged.length = 0;
        jail = { ...jail, banned: [ban("2001:db8::66")] };
        await push();
        assert.deepStrictEqual(logged, []);
    });

    await test("unban: the agent's 400 comes back as a 400", async () => {
        const r = await call("POST", "/api/nodes/a/fail2ban/unban", { ip: "bad" });
        assert.strictEqual(r.status, 400);
        assert.match(r.body.error, /Not an IP address/);
    });

    await test("the push leaves the agent time to test and reload its jail (2 minutes)", () => {
        const p = sent.filter((s) => s.path === "/nginx/limits" && s.nodeId === "a");
        assert.ok(p.length && p.every((s) => s.timeout >= 120_000));
    });

    server.close();

    if (failures) {
        console.log(`\n${failures} check(s) failed`);
        process.exit(1);
    }
    console.log("\nall checks passed");
})();
