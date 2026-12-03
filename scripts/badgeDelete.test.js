#!/usr/bin/env node
/**
 * Checks Delete on /badges (DELETE /api/badges/:orderId → badgeService.deleteManual
 * → autoShopOrders.remove): only the owner; only an order added by hand that
 * stopped (token dead, needs review, error, cancelled) with nothing sent; the
 * shop's arnto_N goes first, over "order.delete" WITH the order's externalId (the
 * only way the shop deletes an order that has a `source`), then the panel's order
 * and its outbox row. A shop that has not announced order.delete, or refuses (an
 * older ArnTo-Shop), leaves everything as it was; a shop that no longer has the
 * order is fine; an order the shop never recorded goes without a bus call and is
 * not recorded afterwards. The shop, Discord and the callbacks are stubbed.
 * Run:  node scripts/badgeDelete.test.js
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
const store = new Map();
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const match = (e, q) => Object.keys(q).every((k) => e[k] === q[k]);
const db = {
    get: async (k) => clone(store.get(k)) ?? null,
    set: async (k, v) => void store.set(k, clone(v)),
    create: async (m, d) => {
        store.set(m, [...(store.get(m) || []), clone(d)]);
        return d;
    },
    find: async (m, q = {}) => clone((store.get(m) || []).filter((e) => match(e, q))),
    findOne: async (m, q) => clone((store.get(m) || []).find((e) => match(e, q))),
    findOneAndUpdate: async (m, q, d) => {
        const arr = store.get(m) || [];
        const i = arr.findIndex((e) => match(e, q));
        if (i === -1) return null;
        arr[i] = { ...arr[i], ...clone(d) };
        return clone(arr[i]);
    },
    findOneAndDelete: async (m, q) => {
        const arr = store.get(m) || [];
        const i = arr.findIndex((e) => match(e, q));
        if (i === -1) return null;
        const [gone] = arr.splice(i, 1);
        return clone(gone);
    },
};
stub("db", db);

// The shop on the other end of the bus, with ArnTo-Shop's rule for order.delete:
// an order with a `source` only goes when its externalId comes along.
const SHOP = "shopbot";
const caps = new Set(["order.record", "order.complete", "order.cancel", "order.delete"]);
const shop = new Map(); // orderId → order
const sent = [];
let oldShop = false; // an ArnTo-Shop from before 2026-12-03: refuses every `source` order
stub("services/discordBus", {
    canHandle: (botId, cmd) => botId === SHOP && caps.has(cmd),
    handlerOf: () => null,
    request: async (botId, cmd, body) => {
        sent.push({ cmd, body: clone(body) });
        if (cmd === "order.record") {
            let o = [...shop.values()].find((x) => x.externalId === body.externalId);
            if (!o) {
                o = { ...clone(body), orderId: `arnto_${4000 + shop.size}` };
                shop.set(o.orderId, o);
            }
            return clone(o);
        }
        const o = shop.get(body.orderId);
        if (!o) throw Object.assign(new Error("Order not found"), { status: 502 });
        if (cmd === "order.delete") {
            if (o.source && (oldShop || !body.externalId || body.externalId !== o.externalId)) {
                throw Object.assign(new Error(`${o.source} orders cannot be deleted: the system that sold them runs them`), { status: 502 });
            }
            shop.delete(o.orderId);
            return clone(o);
        }
        throw new Error(`unexpected ${cmd}`);
    },
});
stub("services/sharedStore", {
    nameRow: (name) => (name === "orders" ? { state: "active", owner: SHOP } : null),
    run: (name, op, { query }) => clone([...shop.values()].find((o) => match(o, query)) ?? null),
});
const logs = [];
stub("services/panelLog", { add: (kind, text) => logs.push({ kind, text }) });
stub("services/lifecycle", { guard: (fn) => fn, isActive: () => true });
stub("services/callbackService", { send: () => {} });
stub("services/badgeReader", {});
stub("services/badgeEngine", { BadgeSender: class {}, planOrder: () => null, setHypeSquad: async () => {} });
stub("services/proxyPool", { acquire: async () => ({ agent: null, release: () => {} }) });
stub("services/resellerService", { isReseller: () => false });

// ── Data ─────────────────────────────────────────────────────────────────────
const NOW = Date.now();
store.set("auto_shop_orders_backfill", { at: NOW, orders: 0 }); // no backfill here
const order = (orderId, status, extra = {}) => ({
    orderId, status, source: "manual", accountId: "100000000000000001", username: "acc", badgeKey: "game_time",
    tierKey: "eternal", tierName: "Eternal", price: 0, sent: 0, total: 0, createdAt: NOW, ...extra,
});
const ORDERS = [
    order("dead", "token_dead"),
    order("dead2", "token_dead"),
    order("gone-in-shop", "token_dead"),
    order("unrecorded", "error"),
    order("cancelled", "cancelled"),
    order("review", "manual_review"),
    order("part-sent", "manual_review", { sent: 3, total: 10 }),
    order("done", "sent", { sent: 10, total: 10 }),
    order("sending", "sending", { sent: 1, total: 10 }),
    order("sold", "token_dead", { source: "auto", ref: "200000000000000001", price: 100000 }),
];
store.set("badge_orders", ORDERS);
// What the outbox already put in the books: pending arnto_N for each order but "unrecorded".
const outbox = [];
for (const o of ORDERS) {
    if (o.orderId === "unrecorded") continue;
    const externalId = `badge:${o.orderId}`;
    const shopOrderId = `arnto_${3000 + outbox.length}`;
    outbox.push({ externalId, source: "autoBadge", buyerId: o.accountId, name: "Auto Badge: Game Time — Eternal", price: 100000, want: "pending", have: "pending", shopOrderId, history: false, tries: 0 });
    if (o.orderId !== "gone-in-shop") shop.set(shopOrderId, { orderId: shopOrderId, externalId, source: "autoBadge", status: "pending" });
}
outbox.push({ externalId: "badge:unrecorded", source: "autoBadge", buyerId: "100000000000000001", name: "Auto Badge: Game Time — Eternal", price: 100000, want: "pending", have: null, shopOrderId: null, history: false, tries: 0 });
store.set("auto_shop_orders", outbox);

const badgeService = require("../server/services/badgeService");
const shopOrders = require("../server/services/autoShopOrders");
const router = require("../server/routes/badges");

// ── Helpers ──────────────────────────────────────────────────────────────────
let server;
let as = { kind: "owner", username: "admin" };
const call = (method, p) =>
    new Promise((resolve, reject) => {
        const req = http.request({ port: server.address().port, path: p, method, agent: false }, (res) => {
            let out = "";
            res.on("data", (c) => (out += c));
            res.on("end", () => resolve({ status: res.statusCode, body: out ? JSON.parse(out) : null }));
        });
        req.on("error", reject);
        req.end();
    });
const badgeOf = (id) => (store.get("badge_orders") || []).find((o) => o.orderId === id);
const rowOf = (id) => (store.get("auto_shop_orders") || []).find((r) => r.externalId === `badge:${id}`);
const inShop = (id) => [...shop.values()].some((o) => o.externalId === `badge:${id}`);
const kept = (id) => !!badgeOf(id) && !!rowOf(id);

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
    const app = express();
    app.use(express.json());
    app.use((req, res, next) => {
        req.auth = as;
        next();
    });
    app.use(router);
    server = app.listen(0);
    await new Promise((r) => server.once("listening", r));

    console.log("who and which");

    await test("staff cannot delete, even with edit on badges", async () => {
        as = { kind: "staff", staff: { userId: "9", perms: { badges: "edit" } } };
        const r = await call("DELETE", "/dead");
        as = { kind: "owner", username: "admin" };
        assert.strictEqual(r.status, 403);
        assert.ok(kept("dead") && inShop("dead"));
    });

    await test("an order sold on ArnTo-Auto (money paid) is refused", async () => {
        const r = await call("DELETE", "/sold");
        assert.deepStrictEqual([r.status, r.body.error], [409, "Only an order added by hand can be deleted"]);
        assert.ok(kept("sold") && inShop("sold"));
    });

    await test("an order that reached Discord in part, or in full, is refused", async () => {
        const part = await call("DELETE", "/part-sent");
        assert.deepStrictEqual([part.status, part.body.error], [409, "Part of this order already reached Discord — it cannot be deleted"]);
        assert.strictEqual((await call("DELETE", "/done")).status, 409);
        assert.ok(kept("part-sent") && kept("done"));
    });

    await test("an order still running is refused", async () => {
        const r = await call("DELETE", "/sending");
        assert.strictEqual(r.status, 409);
        assert.ok(kept("sending"));
    });

    await test("a missing order is 404", async () => {
        assert.strictEqual((await call("DELETE", "/nope")).status, 404);
    });

    console.log("the shop first, then the panel");

    await test("a shop that has not announced order.delete: 503, nothing changes", async () => {
        caps.delete("order.delete");
        const r = await call("DELETE", "/dead");
        caps.add("order.delete");
        assert.strictEqual(r.status, 503);
        assert.match(r.body.error, /arnto_3000 was not deleted/);
        assert.ok(kept("dead") && inShop("dead"));
    });

    await test("an older shop refuses the source order: 502, nothing changes, Retry is not locked", async () => {
        oldShop = true;
        const r = await call("DELETE", "/dead");
        oldShop = false;
        assert.strictEqual(r.status, 502);
        assert.match(r.body.error, /^ArnTo-Shop did not delete arnto_3000: autoBadge orders cannot be deleted/);
        assert.ok(kept("dead") && inShop("dead"));
        // the lock taken while waiting for the shop is let go: not "already running" (409)
        const again = await call("POST", "/dead/resolve");
        assert.deepStrictEqual([again.status, again.body.error], [400, "The order is not waiting for review"]);
    });

    await test("token dead, by hand, nothing sent: the shop order, the order and its outbox row all go", async () => {
        const before = sent.length;
        const r = await call("DELETE", "/dead");
        assert.deepStrictEqual([r.status, r.body], [200, { message: "Order deleted", orderId: "dead", shopOrderId: "arnto_3000" }]);
        assert.deepStrictEqual(sent.slice(before), [{ cmd: "order.delete", body: { orderId: "arnto_3000", externalId: "badge:dead" } }]);
        assert.ok(!badgeOf("dead") && !rowOf("dead") && !inShop("dead"));
        assert.ok(logs.some((l) => l.kind === "owner" && /acc · Auto Badge: Game Time — Eternal · token_dead · shop order `arnto_3000` deleted too/.test(l.text)));
        assert.ok(kept("dead2") && inShop("dead2"), "the others stay");
    });

    await test("the shop no longer has it: the panel's order still goes", async () => {
        const r = await call("DELETE", "/gone-in-shop");
        assert.strictEqual(r.status, 200);
        assert.ok(!badgeOf("gone-in-shop") && !rowOf("gone-in-shop"));
    });

    await test("cancelled and needs-review orders by hand can go too", async () => {
        assert.strictEqual((await call("DELETE", "/cancelled")).status, 200);
        assert.strictEqual((await call("DELETE", "/review")).status, 200);
        assert.ok(!inShop("cancelled") && !inShop("review"));
    });

    await test("an order the shop never recorded: no bus call, and the worker does not record it later", async () => {
        const before = sent.length;
        const r = await call("DELETE", "/unrecorded");
        assert.deepStrictEqual([r.status, r.body.shopOrderId], [200, null]);
        assert.strictEqual(sent.length, before);
        await shopOrders.sync();
        assert.ok(!sent.slice(before).some((s) => s.body.externalId === "badge:unrecorded"));
        assert.ok(!inShop("unrecorded") && !rowOf("unrecorded"));
    });

    await test("the worker keeps off a row while it is being removed", async () => {
        // A row not yet in the books, removed while a sync pass runs over it.
        await db.create("auto_shop_orders", { externalId: "badge:dead2-twin", source: "autoBadge", buyerId: "100000000000000001", name: "x", price: 100000, want: "pending", have: null, shopOrderId: null, tries: 0 });
        const removal = shopOrders.remove("badge:dead2-twin");
        await Promise.all([removal, shopOrders.sync()]);
        assert.ok(!inShop("dead2-twin") && !(store.get("auto_shop_orders") || []).some((r) => r.externalId === "badge:dead2-twin"));
    });

    await test("listing no longer shows the deleted orders", async () => {
        const list = await badgeService.listOrders();
        for (const id of ["dead", "gone-in-shop", "cancelled", "review", "unrecorded"]) assert.ok(!list.some((o) => o.orderId === id), id);
        assert.ok(list.some((o) => o.orderId === "dead2"));
    });

    server.close();
    console.log(failures ? `\n${failures} failed` : "\nall passed");
    process.exit(failures ? 1 : 0);
})();
