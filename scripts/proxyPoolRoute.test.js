#!/usr/bin/env node
/**
 * Checks for the parts of server/services/proxyPool.js the monthly pass leans on to
 * run one account per route: activeRoutes() lists the tier acquire() draws from,
 * homeRoute() names the route acquire() picks unasked (so "its own route" is the IP
 * the account always uses), and acquire({ route }) leases that route — falling back to
 * the sticky pick, never to going out directly, when the route has left the pool.
 * Nodes, bought proxies and the database are stubbed.
 * Run:  node scripts/proxyPoolRoute.test.js
 */

const path = require("path");
const assert = require("assert");

const stub = (rel, exports) => {
    const p = require.resolve(path.join(__dirname, "..", "server", rel));
    require.cache[p] = { id: p, filename: p, loaded: true, exports };
};

let settings = { quest: { useNodes: true, useCustomProxies: true, priority: "mixed" } };
let nodes = ["n1", "n2", "n3"].map((id) => ({ _id: id, name: `VPS ${id}`, host: "203.0.113.1", port: 4200, apiKey: "k" }));
const proxies = [{ _id: "p1", label: "rotating", type: "rotating", uses: ["quest"] }];
stub("db", { get: async () => settings, set: async (k, v) => void (settings = v) });
stub("services/nodeService", { getNodes: async () => nodes, isNodeOffline: () => false });
stub("services/proxyStore", {
    usable: async () => proxies,
    buildAgent: (rec) => ({ via: rec._id }),
    proxyUrl: () => "http://proxy",
    displayUrl: () => "proxy",
    rotate: async () => ({ ok: true }),
    _touch: async () => {},
    setBusyProbe: () => {},
});

const proxyPool = require("../server/services/proxyPool");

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

(async () => {
    console.log("proxyPool — routes for the monthly pass");

    await test("mixed: 1 proxy + 3 nodes = 4 routes", async () => {
        assert.deepStrictEqual(await proxyPool.activeRoutes("quest"), ["p1", "n1", "n2", "n3"]);
    });

    await test("bought proxies first: only the proxy counts while it is usable", async () => {
        settings = { quest: { ...settings.quest, priority: "custom" } };
        assert.deepStrictEqual(await proxyPool.activeRoutes("quest"), ["p1"]);
        settings = { quest: { ...settings.quest, priority: "mixed" } };
    });

    await test("homeRoute is the route acquire() picks unasked", async () => {
        const ids = await proxyPool.activeRoutes("quest");
        for (const token of ["tok-a", "tok-b", "tok-c", "tok-d", "tok-e", "tok-f"]) {
            const lease = await proxyPool.acquire(token);
            assert.strictEqual(lease.source.id, proxyPool.homeRoute(token, ids), token);
            lease.release();
        }
        assert.strictEqual(proxyPool.homeRoute("x", []), null);
    });

    await test("acquire({ route }) leases that route", async () => {
        for (const route of ["p1", "n1", "n2", "n3"]) {
            const lease = await proxyPool.acquire("tok-a", { route });
            assert.strictEqual(lease.source.id, route);
            assert.strictEqual(proxyPool.isBusy(route), true);
            lease.release();
            assert.strictEqual(proxyPool.isBusy(route), false);
        }
    });

    await test("a route that has left the pool falls back to the sticky pick, not to direct", async () => {
        nodes = nodes.filter((n) => n._id !== "n3");
        const ids = await proxyPool.activeRoutes("quest");
        const lease = await proxyPool.acquire("tok-a", { route: "n3" });
        assert.ok(lease.agent, "still through a route");
        assert.strictEqual(lease.source.id, proxyPool.homeRoute("tok-a", ids));
        lease.release();
    });

    await test("no route at all: empty list, and acquire goes direct as before", async () => {
        settings = { quest: { useNodes: false, useCustomProxies: false, priority: "mixed" } };
        assert.deepStrictEqual(await proxyPool.activeRoutes("quest"), []);
        const lease = await proxyPool.acquire("tok-a", { route: "p1" });
        assert.strictEqual(lease.agent, null);
    });

    console.log(failures ? `\n${failures} failed` : "\nall passed");
    process.exit(failures ? 1 : 0);
})();
