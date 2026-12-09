const crypto = require("crypto");
const db = require("../db");
const botMessages = require("./botMessages");

// ─────────────────────────────────────────────────────────────────────────────
//  Handbook — a managed document authored on the panel and mirrored into one
//  Discord channel, one embed per section, edited in place. Built for the
//  supporter handbook: the owner picks the channel, staff (with the page) write
//  the sections, and "Publish" pushes the changes to Discord.
//
//  Nothing new on the bot: it reuses the Messages path (services/botMessages.js
//  → ArnTo-assistant, commands message.send / message.edit / message.delete,
//  already in production). Each section keeps the id of the Discord message it
//  became, so a change edits that message instead of posting a new one.
//
//  The section TEXT is the author's own words (shown verbatim, may be
//  Vietnamese — rule 29 covers panel UI chrome, not user content). Every status
//  and error this service produces is English.
//
//  Ordering: Discord cannot reorder messages. A plain Publish sends new
//  sections at the bottom and edits the rest in place; to make Discord match a
//  reordered list, "Republish all" deletes every message and reposts in order.
//
//  Storage: data/panel.sqlite, key "handbook" — one object (not the bot's data,
//  so it stays on the panel): { channelId, guildId, channelName, sections[],
//  updatedAt, updatedBy }. A section is { id, title, body, messageId,
//  syncedHash, syncedAt }.
// ─────────────────────────────────────────────────────────────────────────────

const DOC = "handbook";
const MAX_SECTIONS = 50;
const LIMIT = { title: botMessages.LIMIT.title, body: botMessages.LIMIT.description }; // Discord embed: title 256, description 4096

const httpError = (status, message) => Object.assign(new Error(message), { status });
const bad = (message) => httpError(400, message);

const nowMs = () => Date.now();
const newId = () => crypto.randomBytes(9).toString("hex"); // 18 hex chars, enough for a section id

/** Stable hash of what Discord would show, so a section is "in sync" until its text changes. */
const hashOf = (s) => crypto.createHash("sha256").update(JSON.stringify({ title: s.title || "", body: s.body || "" })).digest("hex");

const DEFAULT = () => ({ channelId: null, guildId: null, channelName: null, sections: [], updatedAt: null, updatedBy: null });

const load = async () => {
    const doc = await db.get(DOC);
    if (!doc || typeof doc !== "object") return DEFAULT();
    return { ...DEFAULT(), ...doc, sections: Array.isArray(doc.sections) ? doc.sections : [] };
};

const actorOf = (auth) =>
    auth?.kind === "staff"
        ? { kind: "staff", id: auth.staff.userId, tag: auth.staff.userTag || null }
        : { kind: "owner", id: null, tag: auth?.username || "owner" };

const save = async (doc, auth) => {
    doc.updatedAt = nowMs();
    doc.updatedBy = actorOf(auth);
    await db.set(DOC, doc);
    return doc;
};

// ── What the page sees ─────────────────────────────────────────────────────────

const publicSection = (s) => ({
    id: s.id,
    title: s.title || "",
    body: s.body || "",
    messageId: s.messageId || null,
    published: !!s.messageId,
    syncedAt: s.syncedAt || null,
    // A section needs publishing when it was never sent, or its text changed since.
    needsPublish: !s.messageId || s.syncedHash !== hashOf(s),
});

const publicDoc = (doc) => ({
    channelId: doc.channelId || null,
    guildId: doc.guildId || null,
    channelName: doc.channelName || null,
    sections: doc.sections.map(publicSection),
    publishedCount: doc.sections.filter((s) => s.messageId).length,
    pendingCount: doc.sections.filter((s) => !s.messageId || s.syncedHash !== hashOf(s)).length,
    updatedAt: doc.updatedAt || null,
    updatedBy: doc.updatedBy || null,
});

const get = async () => publicDoc(await load());

// ── Editing sections ───────────────────────────────────────────────────────────

const sectionInput = (input = {}) => {
    const title = String(input.title ?? "").trim();
    const body = String(input.body ?? "").trim();
    if (!title && !body) throw bad("A section needs a title or some text");
    if (title.length > LIMIT.title) throw bad(`The title is ${title.length} characters — Discord allows ${LIMIT.title}`);
    if (body.length > LIMIT.body) throw bad(`The text is ${body.length} characters — Discord allows ${LIMIT.body}`);
    return { title, body };
};

const addSection = async (input, auth) => {
    const doc = await load();
    if (doc.sections.length >= MAX_SECTIONS) throw bad(`At most ${MAX_SECTIONS} sections — remove one first`);
    const { title, body } = sectionInput(input);
    const section = { id: newId(), title, body, messageId: null, syncedHash: null, syncedAt: null };
    doc.sections.push(section);
    await save(doc, auth);
    return publicSection(section);
};

const updateSection = async (id, input, auth) => {
    const doc = await load();
    const s = doc.sections.find((x) => x.id === String(id));
    if (!s) throw httpError(404, "Section not found");
    const { title, body } = sectionInput(input);
    s.title = title;
    s.body = body;
    // Leave messageId/syncedHash alone: the page shows it as "needs publish" until synced.
    await save(doc, auth);
    return publicSection(s);
};

/** Remove a section — and the Discord message it became, if it has one. */
const removeSection = async (id, auth) => {
    const doc = await load();
    const i = doc.sections.findIndex((x) => x.id === String(id));
    if (i === -1) throw httpError(404, "Section not found");
    const [s] = doc.sections.splice(i, 1);
    await save(doc, auth);
    if (s.messageId && doc.channelId) {
        try {
            await botMessages.remove({ channelId: doc.channelId, messageId: s.messageId }, auth);
        } catch (err) {
            // The message is gone already, or the bot could not reach it — the section is
            // removed regardless; report so the author can delete it by hand if needed.
            return { removed: s.id, messageLeft: true, reason: err.message };
        }
    }
    return { removed: s.id };
};

/** Reorder the sections to match `ids` (every current id, once). */
const reorder = async (ids, auth) => {
    const doc = await load();
    const want = Array.isArray(ids) ? ids.map(String) : [];
    const have = doc.sections.map((s) => s.id);
    if (want.length !== have.length || new Set(want).size !== want.length || want.some((id) => !have.includes(id))) {
        throw bad("The new order must list every section exactly once");
    }
    doc.sections.sort((a, b) => want.indexOf(a.id) - want.indexOf(b.id));
    await save(doc, auth);
    return publicDoc(doc);
};

// ── The target channel (owner only — enforced by the route) ──────────────────────

const setChannel = async ({ channelId, channelName } = {}, auth) => {
    const doc = await load();
    const ch = String(channelId || "");
    if (!botMessages.SNOWFLAKE.test(ch)) throw bad("Pick a channel");
    if (ch !== doc.channelId && doc.sections.some((s) => s.messageId)) {
        throw bad("Unpublish the handbook first (Unpublish all) so the current messages are removed from the old channel before you change it");
    }
    doc.channelId = ch;
    doc.channelName = channelName ? String(channelName).slice(0, 100) : null;
    doc.guildId = null; // filled in by the bot's answer on the next publish
    await save(doc, auth);
    return publicDoc(doc);
};

// ── Publishing ───────────────────────────────────────────────────────────────

const embedFor = (s) => {
    const e = {};
    if (s.title) e.title = s.title;
    if (s.body) e.description = s.body;
    return e;
};
const messageFor = (s) => ({ embeds: [embedFor(s)] });

const slow = (err) =>
    err.status === 504
        ? httpError(503, "ArnTo-assistant did not answer in time — try Publish again in a moment")
        : err;

/** Send new sections, edit changed ones, in order. Saved after each so a failure keeps the ids. */
const publish = async (auth) => {
    const doc = await load();
    if (!doc.channelId) throw bad("Pick a channel first");
    const out = { sent: 0, edited: 0, skipped: 0 };
    for (const s of doc.sections) {
        const h = hashOf(s);
        try {
            if (!s.messageId) {
                const row = await botMessages.send({ channelId: doc.channelId, message: messageFor(s), silent: true }, auth);
                s.messageId = row.messageId;
                doc.guildId = row.guildId || doc.guildId;
                s.syncedHash = h;
                s.syncedAt = nowMs();
                out.sent += 1;
                await save(doc, auth);
            } else if (s.syncedHash !== h) {
                await botMessages.edit({ channelId: doc.channelId, messageId: s.messageId, message: messageFor(s), components: null }, auth);
                s.syncedHash = h;
                s.syncedAt = nowMs();
                out.edited += 1;
                await save(doc, auth);
            } else {
                out.skipped += 1;
            }
        } catch (err) {
            await save(doc, auth);
            throw slow(err);
        }
    }
    return { ...out, doc: publicDoc(doc) };
};

/** Delete every published message and forget the ids (so Publish starts fresh). */
const unpublishAll = async (auth) => {
    const doc = await load();
    let removed = 0;
    let left = 0;
    for (const s of doc.sections) {
        if (!s.messageId) continue;
        if (doc.channelId) {
            try {
                await botMessages.remove({ channelId: doc.channelId, messageId: s.messageId }, auth);
                removed += 1;
            } catch {
                left += 1; // already gone or unreachable — forget it anyway
            }
        }
        s.messageId = null;
        s.syncedHash = null;
        s.syncedAt = null;
        await save(doc, auth);
    }
    return { removed, left, doc: publicDoc(doc) };
};

/** Delete everything, then post all sections fresh in order — the only way to fix order on Discord. */
const republishAll = async (auth) => {
    await unpublishAll(auth);
    return publish(auth);
};

module.exports = {
    get,
    addSection,
    updateSection,
    removeSection,
    reorder,
    setChannel,
    publish,
    unpublishAll,
    republishAll,
    // for tests
    hashOf,
    MAX_SECTIONS,
    LIMIT,
};
