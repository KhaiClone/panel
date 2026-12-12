#!/usr/bin/env node
/**
 * Checks ACHIEVEMENT_IN_ACTIVITY execution (server/services/questEngine.js):
 *   - sends full Chromium/Activity headers to discordsays.com (like the reference selfbot)
 *   - surfaces HTTP/network failures, 429 retries, and unverified completions as skipped
 *     (instead of silently reporting quest_done)
 *   - treats 401/403 from discordsays.com as a quest failure, not a dead Discord token
 *   - cleans up the OAuth2 token even when discordsays.com fails
 * Run:  node scripts/questAchievement.test.js
 */

const path = require("path");
const assert = require("assert");
const { QuestAutocompleter } = require(path.join(__dirname, "..", "server", "services", "questEngine"));

// Fast clock so sleep() during 429 retry / verification re-check resolves immediately.
let now = Date.UTC(2026, 11, 12, 12);
Date.now = () => now;
const realSetTimeout = setTimeout;
global.setTimeout = (fn, ms = 0) => {
    now += ms;
    return realSetTimeout(fn, 0);
};

const makeQuest = ({ withApp = true, target = 1 } = {}) => ({
    id: "q-ach-1",
    config: {
        messages: { questName: "Achievement Quest" },
        ...(withApp ? { application: { id: "app123" } } : {}),
        task_config_v2: {
            tasks: {
                ACHIEVEMENT_IN_ACTIVITY: {
                    target,
                    applications: [{ id: "app123" }],
                },
            },
        },
    },
    user_status: { enrolled_at: "2026-12-01T00:00:00.000Z", progress: {} },
});

async function runScenario({ quest = makeQuest(), onDiscordGet, onDiscordPost, onDiscordDelete, onHttpPost }) {
    const calls = { get: [], post: [], delete: [], httpPost: [] };
    const logs = [];
    const events = [];
    const api = {
        httpsAgent: null,
        get: async (p) => {
            calls.get.push(p);
            return onDiscordGet ? onDiscordGet(p, calls.get.length) : { status: 200, data: [] };
        },
        post: async (p, body, cfg) => {
            calls.post.push({ path: p, body, cfg });
            return onDiscordPost(p, calls.post.length, body, cfg);
        },
        delete: async (p) => {
            calls.delete.push(p);
            return onDiscordDelete ? onDiscordDelete(p) : { status: 204, data: null };
        },
    };
    const httpPost = async (url, body, cfg) => {
        calls.httpPost.push({ url, body, cfg });
        return onHttpPost(url, calls.httpPost.length, body, cfg);
    };

    const c = new QuestAutocompleter(api, {
        label: "acc",
        onEvent: (e) => events.push(e),
        httpPost,
    });
    c._log = (m) => logs.push(m);
    const result = await c.processQuest(quest);
    return { result, calls, logs, events };
}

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
    console.log("questEngine — ACHIEVEMENT_IN_ACTIVITY");

    await test("happy path: sends Activity headers, cleans up OAuth token, verifies completion", async () => {
        const { result, calls, events } = await runScenario({
            onDiscordPost: (p) => {
                if (p === "/oauth2/authorize") return { status: 200, data: { location: "https://discordsays.com/?code=abc123" } };
                if (p === "/applications/app123/proxy-tickets") return { status: 200, data: { ticket: "tkt-1" } };
                throw new Error(`unexpected post ${p}`);
            },
            onHttpPost: (url) => {
                if (url.endsWith("/.proxy/acf/authorize")) return { status: 200, data: { token: "act-tok" } };
                if (url.endsWith("/.proxy/acf/quest/progress")) return { status: 200, data: { ok: true } };
                throw new Error(`unexpected httpPost ${url}`);
            },
            onDiscordGet: (p) => {
                if (p === "/oauth2/tokens") return { status: 200, data: [{ id: "tok-id-1", application: { id: "app123" } }] };
                if (p === "/quests/@me") {
                    return {
                        status: 200,
                        data: [{ id: "q-ach-1", user_status: { completed_at: "2026-12-12T12:00:00.000Z" } }],
                    };
                }
                return { status: 200, data: [] };
            },
        });

        assert.deepStrictEqual(result, { skipped: false });
        assert.ok(events.some((e) => e.type === "quest_done"));
        assert.deepStrictEqual(calls.delete, ["/oauth2/tokens/tok-id-1"]);

        const authHeaders = calls.httpPost[0].cfg.headers;
        assert.strictEqual(authHeaders["X-Auth-Token"], "");
        assert.strictEqual(authHeaders["X-Discord-Quest-ID"], "q-ach-1");
        assert.strictEqual(authHeaders["sec-ch-ua-platform"], '"Windows"');
        assert.strictEqual(authHeaders["sec-fetch-mode"], "cors");
        assert.match(authHeaders.Referer, /^https:\/\/app123\.discordsays\.com\/\?.*discord_proxy_ticket=tkt-1/);

        const progHeaders = calls.httpPost[1].cfg.headers;
        assert.strictEqual(progHeaders["X-Auth-Token"], "act-tok");
        assert.deepStrictEqual(calls.httpPost[1].body, { progress: 1, quest_id: "q-ach-1" });
    });

    await test("falls back to task_config applications[0].id when config.application is absent", async () => {
        const { result, calls } = await runScenario({
            quest: makeQuest({ withApp: false }),
            onDiscordPost: (p) => {
                if (p === "/oauth2/authorize") return { status: 200, data: { location: "https://discordsays.com/?code=abc" } };
                if (p === "/applications/app123/proxy-tickets") return { status: 200, data: { ticket: "tkt" } };
                return { status: 404, data: {} };
            },
            onHttpPost: (url) =>
                url.endsWith("/authorize") ? { status: 200, data: { token: "t" } } : { status: 200, data: {} },
            onDiscordGet: (p) =>
                p === "/quests/@me"
                    ? { status: 200, data: [{ id: "q-ach-1", user_status: { completed_at: "2026-12-12T12:00:00Z" } }] }
                    : { status: 200, data: [] },
        });
        assert.deepStrictEqual(result, { skipped: false });
        assert.strictEqual(calls.post[0].cfg.params.client_id, "app123");
    });

    await test("OAuth authorize without code skips the quest instead of reporting done", async () => {
        const { result, events, logs } = await runScenario({
            onDiscordPost: () => ({ status: 400, data: { message: "captcha_required" } }),
            onHttpPost: () => assert.fail("should not call discordsays"),
        });
        assert.strictEqual(result.skipped, true);
        assert.match(result.reason, /OAuth authorize failed — HTTP 400/);
        assert.ok(events.some((e) => e.type === "quest_skipped"));
        assert.ok(!events.some((e) => e.type === "quest_done"));
        assert.ok(logs.some((l) => l.includes("OAuth authorize failed")));
    });

    await test("discordsays 403 skips quest (not token_dead) and still revokes OAuth token", async () => {
        const { result, calls, events } = await runScenario({
            onDiscordPost: (p) => {
                if (p === "/oauth2/authorize") return { status: 200, data: { location: "https://discordsays.com/?code=c1" } };
                if (p === "/applications/app123/proxy-tickets") return { status: 200, data: { ticket: "t1" } };
                return { status: 404, data: {} };
            },
            onHttpPost: () => ({ status: 403, data: { error: "Forbidden" } }),
            onDiscordGet: (p) =>
                p === "/oauth2/tokens"
                    ? { status: 200, data: [{ id: "tok-cleanup", application: { id: "app123" } }] }
                    : { status: 200, data: [] },
        });
        assert.strictEqual(result.skipped, true);
        assert.match(result.reason, /discordsays authorize failed — HTTP 403/);
        assert.deepStrictEqual(calls.delete, ["/oauth2/tokens/tok-cleanup"]);
        assert.ok(!events.some((e) => e.type === "quest_done"));
    });

    await test("discordsays progress 404 skips quest with exact HTTP status", async () => {
        const { result, events } = await runScenario({
            onDiscordPost: (p) => {
                if (p === "/oauth2/authorize") return { status: 200, data: { location: "https://discordsays.com/?code=c1" } };
                return { status: 200, data: { ticket: "t1" } };
            },
            onHttpPost: (url) =>
                url.endsWith("/authorize")
                    ? { status: 200, data: { token: "t" } }
                    : { status: 404, data: "Not Found" },
        });
        assert.strictEqual(result.skipped, true);
        assert.match(result.reason, /discordsays progress failed — HTTP 404/);
        assert.ok(!events.some((e) => e.type === "quest_done"));
    });

    await test("progress 200 but Discord /quests/@me still incomplete -> skipped, not Completed", async () => {
        const { result, events } = await runScenario({
            onDiscordPost: (p) => {
                if (p === "/oauth2/authorize") return { status: 200, data: { location: "https://discordsays.com/?code=c1" } };
                return { status: 200, data: { ticket: "t1" } };
            },
            onHttpPost: (url) =>
                url.endsWith("/authorize") ? { status: 200, data: { token: "t" } } : { status: 200, data: {} },
            onDiscordGet: (p) =>
                p === "/quests/@me"
                    ? {
                          status: 200,
                          data: [{ id: "q-ach-1", user_status: { completed_at: null, progress: { ACHIEVEMENT_IN_ACTIVITY: { value: 0 } } } }],
                      }
                    : { status: 200, data: [] },
        });
        assert.strictEqual(result.skipped, true);
        assert.match(result.reason, /did not complete on Discord after progress update \(0\/1\)/);
        assert.ok(!events.some((e) => e.type === "quest_done"));
    });

    await test("429 on OAuth authorize retries and succeeds", async () => {
        let authTries = 0;
        const { result } = await runScenario({
            onDiscordPost: (p) => {
                if (p === "/oauth2/authorize") {
                    authTries++;
                    if (authTries === 1) return { status: 429, data: { retry_after: 1 } };
                    return { status: 200, data: { location: "https://discordsays.com/?code=ok" } };
                }
                return { status: 200, data: { ticket: "t1" } };
            },
            onHttpPost: (url) =>
                url.endsWith("/authorize") ? { status: 200, data: { token: "t" } } : { status: 200, data: {} },
            onDiscordGet: (p) =>
                p === "/quests/@me"
                    ? { status: 200, data: [{ id: "q-ach-1", user_status: { completed_at: "2026-12-12T12:00:00Z" } }] }
                    : { status: 200, data: [] },
        });
        assert.strictEqual(authTries, 2);
        assert.deepStrictEqual(result, { skipped: false });
    });

    await test("401 from Discord OAuth authorize throws invalidToken", async () => {
        let caught = null;
        try {
            await runScenario({
                onDiscordPost: () => ({ status: 401, data: { message: "401: Unauthorized" } }),
                onHttpPost: () => assert.fail("should not reach"),
            });
        } catch (err) {
            caught = err;
        }
        assert.ok(caught?.invalidToken, "expected invalidToken error");
    });

    console.log(failures ? `\n${failures} failing` : "\nall passed");
    process.exit(failures ? 1 : 0);
})();
