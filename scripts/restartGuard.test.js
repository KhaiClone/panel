#!/usr/bin/env node
/**
 * Checks the restart-loop guard (server/services/restartGuardService.js): it reads each
 * project's PM2 restart_time from the list the executor fetches per node and, once a
 * project has restarted RESTART_MAX times inside RESTART_WINDOW_MS, stops it, marks the
 * record, and tells the owner once. A single restart does not trip it; restarts that
 * happened before the panel first saw the project (the baseline) are not counted; a
 * restart_time that drops (PM2 re-registered the process) rebases without a false stop;
 * and clear() forgets the history and the mark when the owner Starts it again.
 * The executor, the DB, the notifications helper and lifecycle are stubbed.
 * Run:  node scripts/restartGuard.test.js
 */

const path = require("path");
const assert = require("assert");

// ── Stubs ────────────────────────────────────────────────────────────────────
const stub = (rel, exports) => {
    const p = require.resolve(path.join(__dirname, "..", "server", rel));
    require.cache[p] = { id: p, filename: p, loaded: true, exports };
};

// In-memory stand-in for server/db (same merge semantics as QuickDB.js).
const store = new Map();
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const match = (e, q) => Object.keys(q).every((k) => e[k] === q[k]);
const db = {
    find: async (m, q = {}) => clone((store.get(m) || []).filter((e) => match(e, q))),
    findOne: async (m, q) => clone((store.get(m) || []).find((e) => match(e, q))) ?? null,
    findOneAndUpdate: async (m, q, d) => {
        const arr = store.get(m) || [];
        const i = arr.findIndex((e) => match(e, q));
        if (i === -1) return null;
        arr[i] = { ...arr[i], ...clone(d) };
        return clone(arr[i]);
    },
};
stub("db", db);
stub("services/lifecycle", { guard: (fn) => fn });

// The PM2 process list the executor would return for the (single) node.
let pm2List = [];
const stopCalls = [];
stub("services/executor", {
    getStatusResolver: async () => ({ listFor: () => pm2List }),
    stopBot: async (bot) => { stopCalls.push(bot.pm2Name); },
});

const notifs = [];
stub("routes/notifications", { createNotification: async (message, type) => { notifs.push({ message, type }); } });

const guard = require("../server/services/restartGuardService");

// ── Helpers ────────────────────────────────────────────────────────────────────
const proc = (name, restart_time, status = "online") => ({ name, pm2_env: { status, restart_time } });
const setBots = (bots) => store.set("bots", bots.map(clone));
const botRec = (id) => (store.get("bots") || []).find((b) => b._id === id);

let passed = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); console.log(`  ✓ ${msg}`); passed++; };

(async () => {
    // Projects on one node. p2 already has 50 restarts when the panel starts.
    setBots([
        { _id: "b1", name: "loopy", pm2Name: "p1" },
        { _id: "b2", name: "steady", pm2Name: "p2" },
        { _id: "b3", name: "single", pm2Name: "p3" },
    ]);

    // ── First tick learns the baseline — nothing is stopped, 50 old restarts ignored ──
    pm2List = [proc("p1", 0), proc("p2", 50), proc("p3", 0)];
    await guard.checkRestartLoops();
    ok(stopCalls.length === 0, "first tick records a baseline and stops nothing");

    // ── A burst of restarts on p1; p3 restarts once; p2 stays put ──────────────────
    pm2List = [proc("p1", 5), proc("p2", 50), proc("p3", 1)];
    await guard.checkRestartLoops();
    ok(stopCalls.length === 1 && stopCalls[0] === "p1", "a crash loop (5 restarts in the window) is stopped");
    ok(botRec("b1").autoStopped && botRec("b1").autoStopped.restarts === 5, "the looping project is marked autoStopped with the count");
    ok(notifs.length === 1 && /crash loop/i.test(notifs[0].message), "the owner is notified once, naming the crash loop");
    ok(!botRec("b2").autoStopped, "a project whose old restart count never grows is left alone");
    ok(!botRec("b3").autoStopped, "a single restart does not trip the guard");

    // ── Next tick: p1 is now stopped — it must not be stopped or notified again ─────
    pm2List = [proc("p1", 5, "stopped"), proc("p2", 50), proc("p3", 1)];
    await guard.checkRestartLoops();
    ok(stopCalls.length === 1 && notifs.length === 1, "an already-stopped loop is not stopped or announced twice");

    // ── clear() forgets the mark and the history when the owner revives it ──────────
    await guard.clear("b1");
    ok(botRec("b1").autoStopped === null, "clear() wipes the autoStopped mark");

    // ── restart_time that drops (PM2 re-registered the process) rebases, no stop ────
    setBots([{ _id: "b4", name: "rebased", pm2Name: "p4" }]);
    pm2List = [proc("p4", 10)];
    await guard.checkRestartLoops();          // baseline 10
    pm2List = [proc("p4", 3)];                 // dropped — a delete+start reset it
    await guard.checkRestartLoops();          // rebase to 3, count nothing
    pm2List = [proc("p4", 3)];                 // steady at 3
    await guard.checkRestartLoops();
    ok(!stopCalls.includes("p4"), "a restart_time that drops (re-register) rebases without a false stop");

    // ── a fresh crash loop after the rebase is still caught ─────────────────────────
    pm2List = [proc("p4", 8)];                 // 3 -> 8 = 5 restarts
    await guard.checkRestartLoops();
    ok(stopCalls.includes("p4"), "a crash loop that begins after a rebase is still caught");

    console.log(`\n${passed} checks passed`);
})().catch((err) => {
    console.error(`\n✗ ${err.message}`);
    process.exit(1);
});
