#!/usr/bin/env node
/**
 * Auto Quest "Quest types" switch: the owner can turn a task type off on /quests
 * (questSettings.disabledTaskTypes), and a disabled type is then never enrolled or
 * run — the completer skips it (questEngine `taskAllowed`), so a type that keeps
 * failing no longer burns a five-minute stall loop every pass. Covers the completer
 * filter (taskAllowed / autoAccept / enrollSelected) and the settings validation.
 * No Discord, no network — a fake api records which quests get enrolled.
 * Run:  node scripts/questTypeFilter.test.js
 */

const path = require("path");
const assert = require("assert");

// ── Stub server/db before anything requires questSettings ───────────────────────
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

const { QuestAutocompleter } = require("../server/services/questEngine");
const questSettings = require("../server/services/questSettings");

let failed = 0;
const ok = (cond, msg) => {
    if (cond) console.log(`  ✓ ${msg}`);
    else {
        failed++;
        console.error(`  ✗ ${msg}`);
    }
};

// A quest shaped like Discord's, with one supported task type and a far-off expiry
// so _isCompletable passes.
const FUTURE = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
const quest = (id, taskType, extra = {}) => ({
    id,
    config: { expires_at: FUTURE, taskConfig: { tasks: { [taskType]: { target: 60 } } } },
    userStatus: {},
    ...extra,
});

// A fake DiscordAPI: fetchQuests reads _quests, enroll records the id.
function fakeApi(quests) {
    return {
        _quests: quests,
        enrolled: [],
        async get(p) {
            if (p === "/quests/@me") return { status: 200, data: { quests: this._quests } };
            return { status: 200, data: [] };
        },
        async post(p) {
            const m = p.match(/^\/quests\/([^/]+)\/enroll$/);
            if (m) {
                this.enrolled.push(m[1]);
                return { status: 204, data: {} };
            }
            return { status: 200, data: {} };
        },
    };
}

(async () => {
    console.log("questEngine: taskAllowed");
    {
        const c = new QuestAutocompleter({}, { skipTaskTypes: ["WATCH_VIDEO"] });
        ok(c.taskAllowed(quest("a", "WATCH_VIDEO")) === false, "a disabled type is not allowed");
        ok(c.taskAllowed(quest("b", "PLAY_ON_DESKTOP")) === true, "another type is allowed");
        ok(c.taskAllowed({ id: "c", config: {} }) === true, "a quest with no supported task is left alone");
        const none = new QuestAutocompleter({}, {});
        ok(none.taskAllowed(quest("a", "WATCH_VIDEO")) === true, "no disabled types = everything allowed");
    }

    console.log("questEngine: autoAccept only enrolls allowed types");
    {
        const api = fakeApi([quest("v", "WATCH_VIDEO"), quest("g", "PLAY_ON_DESKTOP"), quest("x", "PLAY_ACTIVITY")]);
        const c = new QuestAutocompleter(api, { skipTaskTypes: ["WATCH_VIDEO"] });
        await c.autoAccept(api._quests);
        ok(!api.enrolled.includes("v"), "the disabled WATCH_VIDEO quest is not enrolled");
        ok(api.enrolled.includes("g") && api.enrolled.includes("x"), "the allowed quests are enrolled");
    }

    console.log("questEngine: enrollSelected skips a disabled type even if picked");
    {
        const api = fakeApi([quest("v", "WATCH_VIDEO"), quest("g", "PLAY_ON_DESKTOP")]);
        const c = new QuestAutocompleter(api, { skipTaskTypes: ["WATCH_VIDEO"] });
        await c.fetchQuests();
        await c.enrollSelected(["v", "g"]);
        ok(!api.enrolled.includes("v"), "a disabled type is not enrolled even when selected");
        ok(api.enrolled.includes("g"), "the allowed selected quest is enrolled");
    }

    console.log("questSettings: validation + merge");
    {
        // First get() merges a stored list that holds a type the engine no longer knows.
        await store.set("quest_settings", { disabledTaskTypes: ["BOGUS", "WATCH_VIDEO"] });
        const s = await questSettings.get();
        assert.deepStrictEqual(s.disabledTaskTypes, ["WATCH_VIDEO"], "merge should drop unknown types");
        ok(true, "an unknown stored type is dropped on read");

        const saved = await questSettings.update({ disabledTaskTypes: ["PLAY_ON_XBOX", "WATCH_VIDEO"] });
        ok(saved.disabledTaskTypes.length === 2, "a valid list is saved");

        let threw = false;
        try {
            await questSettings.update({ disabledTaskTypes: ["NOPE"] });
        } catch (e) {
            threw = e.status === 400;
        }
        ok(threw, "an unknown type is rejected (400)");

        threw = false;
        try {
            await questSettings.update({ disabledTaskTypes: "WATCH_VIDEO" });
        } catch (e) {
            threw = e.status === 400;
        }
        ok(threw, "a non-list is rejected (400)");

        ok(
            questSettings.TASK_TYPES.length >= 7 && questSettings.TASK_TYPES.every((t) => t.type && t.label),
            "TASK_TYPES catalog has a label for each type",
        );
    }

    console.log(failed ? `\nFAILED (${failed})` : "\nAll passed");
    process.exit(failed ? 1 : 0);
})();
