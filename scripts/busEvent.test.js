#!/usr/bin/env node
/**
 * The Discord bus accepts a signed `kind:"event"` a bot pushes (not a reply to a
 * command the panel sent) — e.g. ArnTo-SelfBot reporting its user token died and
 * it switched to its fallback bot. The report can arrive through a webhook, so the
 * author id is not trusted: only the HMAC over the envelope with a project's own
 * key is. The handler runs once per envelope id (the channel is re-read every few
 * minutes). This checks: a correctly signed event runs its handler with the right
 * project; the same id does not run twice; a wrong signature is ignored.
 * db, the shared store and the API keys are stubbed.
 * Run:  node scripts/busEvent.test.js
 */

const path = require("path");
const assert = require("assert");

// ── Stubs (must be in place before discordBus is required) ─────────────────────
const stub = (rel, exports) => {
    const p = require.resolve(path.join(__dirname, "..", "server", rel));
    require.cache[p] = { id: p, filename: p, loaded: true, exports };
};

stub("db", {
    findOne: async (model, q) => (model === "bots" && q._id === "self" ? { _id: "self", name: "ArnTo-SelfBot" } : null),
});

// Only the kv table is used by the event path; back it with a Map.
const kv = new Map();
stub("services/sharedStore", {
    raw: () => ({
        prepare: (sql) => {
            if (/SELECT value FROM kv/.test(sql)) return { get: (name) => (kv.has(name) ? { value: kv.get(name) } : undefined) };
            if (/INSERT OR REPLACE INTO kv/.test(sql)) return { run: (name, value) => kv.set(name, value) };
            return { get: () => undefined, run: () => {}, all: () => [] };
        },
    }),
});

const TEST_KEY = "pk_test_project_key";
stub("services/apiKeyService", { activeKeys: async () => [{ botId: "self", key: TEST_KEY }] });
stub("services/lifecycle", { isActive: () => true });

const bus = require(path.join(__dirname, "..", "server", "services", "discordBus"));

// ── Helpers ────────────────────────────────────────────────────────────────────
const signed = (cmd, { key = TEST_KEY, id = "evt-" + Math.random().toString(16).slice(2), body = null } = {}) => {
    const env = { v: bus.VERSION, id, ts: Date.now(), kind: "event", cmd, body };
    env.sig = bus.sign(key, env);
    return env;
};

let fails = 0;
const ok = (name, cond) => {
    console.log(`${cond ? "✓" : "✗"} ${name}`);
    if (!cond) fails++;
};

(async () => {
    // Capture what the handler receives instead of touching panelLog.
    const got = [];
    bus.onEvent("selfbot.down", (body, ctx) => got.push({ body, bot: ctx.bot.name, id: ctx.id }));

    // 1. A correctly signed event runs the handler, with the project that signed it.
    const env = signed("selfbot.down", { id: "evt-1" });
    await bus.handleEvent({}, env);
    ok("a signed event runs its handler once", got.length === 1);
    ok("the handler gets the signing project", got[0]?.bot === "ArnTo-SelfBot");

    // 2. The same envelope id never runs twice (the channel is re-read every 5 min).
    await bus.handleEvent({}, env);
    ok("the same event id does not run twice", got.length === 1);

    // 3. A signature from the wrong key is ignored (no project matches it).
    await bus.handleEvent({}, signed("selfbot.down", { key: "pk_someone_else", id: "evt-2" }));
    ok("a wrongly signed event is ignored", got.length === 1);

    // 4. A tampered body breaks the signature (sig was over body:null).
    const tampered = signed("selfbot.down", { id: "evt-3" });
    tampered.body = { injected: true };
    await bus.handleEvent({}, tampered);
    ok("a tampered body is ignored", got.length === 1);

    // 5. An unknown cmd is still verified and marked seen, but runs no handler.
    await bus.handleEvent({}, signed("selfbot.sideways", { id: "evt-4" }));
    ok("an unknown but signed event does not throw", got.length === 1);

    console.log(fails ? `\n${fails} check(s) failed` : "\nAll checks passed");
    process.exit(fails ? 1 : 0);
})().catch((err) => {
    console.error("test crashed:", err);
    process.exit(1);
});
