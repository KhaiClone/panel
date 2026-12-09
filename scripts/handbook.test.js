#!/usr/bin/env node
/**
 * Checks the Handbook service (server/services/handbookService.js): sections are
 * authored on the panel and mirrored into one Discord channel, one message per
 * section, edited in place. A section needs publishing until its text is synced;
 * Publish sends new ones and edits changed ones; removing a section deletes its
 * message; the channel cannot be changed while anything is published; reorder
 * validates. The bot (botMessages → ArnTo-assistant) and the panel db are stubbed.
 * Run:  node scripts/handbook.test.js
 */

const path = require("path");
const assert = require("assert");

// ── Stubs ────────────────────────────────────────────────────────────────────
const stub = (rel, exports) => {
    const p = require.resolve(path.join(__dirname, "..", "server", rel));
    require.cache[p] = { id: p, filename: p, loaded: true, exports };
};

const store = new Map();
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
stub("db", {
    get: async (k) => clone(store.get(k)) ?? null,
    set: async (k, v) => void store.set(k, clone(v)),
});

// Fake ArnTo-assistant path. Records every call; send hands back a new message id.
const calls = { send: [], edit: [], remove: [] };
let nextId = 1000;
stub("services/botMessages", {
    LIMIT: { title: 256, description: 4096 },
    SNOWFLAKE: /^\d{17,20}$/,
    status: async () => ({ busReady: true, botName: "ArnTo-assistant" }),
    targets: async () => ({ bot: "assistant", guilds: [] }),
    reload: async () => ({ bot: "assistant", guilds: [] }),
    send: async (input) => {
        calls.send.push(clone(input));
        return { messageId: String(++nextId), guildId: "999" };
    },
    edit: async (input) => {
        calls.edit.push(clone(input));
        return { messageId: input.messageId };
    },
    remove: async (input) => {
        calls.remove.push(clone(input));
        return { deleted: true };
    },
});

const handbook = require(path.join(__dirname, "..", "server", "services", "handbookService"));

const AUTH = { kind: "owner", username: "owner" };
const CH = "111111111111111111";
const CH2 = "222222222222222222";

// ── Runner ─────────────────────────────────────────────────────────────────
let failed = 0;
const test = async (name, fn) => {
    try {
        await fn();
        console.log(`✓ ${name}`);
    } catch (err) {
        failed++;
        console.error(`✗ ${name}\n    ${err.message}`);
    }
};
const rejects = async (fn, re) => {
    try {
        await fn();
    } catch (err) {
        if (re && !re.test(err.message)) throw new Error(`wrong error: ${err.message}`);
        return;
    }
    throw new Error("expected it to throw");
};
const reset = () => {
    store.clear();
    calls.send = [];
    calls.edit = [];
    calls.remove = [];
};

(async () => {
    await test("a section needs a title or text", async () => {
        reset();
        await rejects(() => handbook.addSection({ title: "  ", body: "" }, AUTH), /title or some text/);
    });

    await test("adding a section: unpublished and pending", async () => {
        reset();
        const s = await handbook.addSection({ title: "Intro", body: "Hello" }, AUTH);
        assert.equal(s.published, false);
        assert.equal(s.needsPublish, true);
        const doc = await handbook.get();
        assert.equal(doc.sections.length, 1);
        assert.equal(doc.pendingCount, 1);
    });

    await test("setChannel needs a snowflake, then sticks", async () => {
        reset();
        await rejects(() => handbook.setChannel({ channelId: "nope" }, AUTH), /Pick a channel/);
        const doc = await handbook.setChannel({ channelId: CH, channelName: "handbook" }, AUTH);
        assert.equal(doc.channelId, CH);
        assert.equal(doc.channelName, "handbook");
    });

    await test("publish sends new sections, then skips when unchanged", async () => {
        reset();
        await handbook.setChannel({ channelId: CH }, AUTH);
        await handbook.addSection({ title: "A", body: "one" }, AUTH);
        await handbook.addSection({ title: "B", body: "two" }, AUTH);
        const r1 = await handbook.publish(AUTH);
        assert.equal(r1.sent, 2);
        assert.equal(calls.send.length, 2);
        assert.equal(calls.send[0].channelId, CH);
        assert.ok(calls.send[0].message.embeds[0].title === "A");
        // nothing changed → a second publish sends/edits nothing
        const r2 = await handbook.publish(AUTH);
        assert.equal(r2.sent, 0);
        assert.equal(r2.edited, 0);
        assert.equal(r2.skipped, 2);
    });

    await test("editing a section makes it need publishing, then edits in place", async () => {
        reset();
        await handbook.setChannel({ channelId: CH }, AUTH);
        const s = await handbook.addSection({ title: "A", body: "one" }, AUTH);
        await handbook.publish(AUTH);
        let doc = await handbook.get();
        assert.equal(doc.sections[0].needsPublish, false);
        await handbook.updateSection(s.id, { title: "A", body: "one changed" }, AUTH);
        doc = await handbook.get();
        assert.equal(doc.sections[0].needsPublish, true);
        const r = await handbook.publish(AUTH);
        assert.equal(r.edited, 1);
        assert.equal(r.sent, 0);
        assert.equal(calls.edit.length, 1);
        assert.equal(calls.edit[0].messageId, doc.sections[0].messageId);
    });

    await test("the channel cannot change while something is published", async () => {
        reset();
        await handbook.setChannel({ channelId: CH }, AUTH);
        await handbook.addSection({ title: "A", body: "one" }, AUTH);
        await handbook.publish(AUTH);
        await rejects(() => handbook.setChannel({ channelId: CH2 }, AUTH), /Unpublish the handbook first/);
        // same channel is fine
        const doc = await handbook.setChannel({ channelId: CH }, AUTH);
        assert.equal(doc.channelId, CH);
    });

    await test("removing a published section deletes its message", async () => {
        reset();
        await handbook.setChannel({ channelId: CH }, AUTH);
        const s = await handbook.addSection({ title: "A", body: "one" }, AUTH);
        await handbook.publish(AUTH);
        const msgId = (await handbook.get()).sections[0].messageId;
        const r = await handbook.removeSection(s.id, AUTH);
        assert.equal(r.removed, s.id);
        assert.equal(calls.remove.length, 1);
        assert.equal(calls.remove[0].messageId, msgId);
        assert.equal((await handbook.get()).sections.length, 0);
    });

    await test("unpublishAll deletes messages and clears the ids", async () => {
        reset();
        await handbook.setChannel({ channelId: CH }, AUTH);
        await handbook.addSection({ title: "A", body: "one" }, AUTH);
        await handbook.addSection({ title: "B", body: "two" }, AUTH);
        await handbook.publish(AUTH);
        const r = await handbook.unpublishAll(AUTH);
        assert.equal(r.removed, 2);
        assert.equal(calls.remove.length, 2);
        const doc = await handbook.get();
        assert.equal(doc.publishedCount, 0);
        assert.ok(doc.sections.every((s) => !s.published));
    });

    await test("reorder must list every section exactly once", async () => {
        reset();
        const a = await handbook.addSection({ title: "A", body: "1" }, AUTH);
        const b = await handbook.addSection({ title: "B", body: "2" }, AUTH);
        await rejects(() => handbook.reorder([a.id], AUTH), /every section exactly once/);
        const doc = await handbook.reorder([b.id, a.id], AUTH);
        assert.deepEqual(doc.sections.map((s) => s.title), ["B", "A"]);
    });

    console.log(failed ? `\n${failed} test(s) failed` : "\nAll handbook tests passed");
    process.exit(failed ? 1 : 0);
})();
