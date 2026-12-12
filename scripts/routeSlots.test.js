#!/usr/bin/env node
/**
 * Checks for server/services/routeSlots.js — the monthly Auto Quest pass running one
 * account per egress route at a time: as many at once as there are routes (3 nodes
 * + 1 proxy = 4), never two on one route, each job on its home route when that one is
 * free, a free route borrowing work only from a busy one, the owner's limit, the pool
 * changing mid-pass, egress retries, Stop, and no route at all (one, going direct).
 * Jobs are fake (short timers); no Discord, no proxy pool.
 * Run:  node scripts/routeSlots.test.js
 */

const assert = require("assert");
const routeSlots = require("../server/services/routeSlots");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Run `jobs` ({ id, home, ms }) over the routes `pool()` gives, and log every run:
 * { id, route, start, end } plus the most jobs in flight at once and per route.
 */
async function simulate({ jobs, pool, limit = 0, gapSec = 0, abort, onRun, onSlots }) {
    const log = [];
    let inFlight = 0;
    let peak = 0;
    const perRoute = new Map();
    let peakPerRoute = 0;
    await routeSlots.run({
        jobs,
        routes: async () => pool(),
        homeOf: (job, ids) => (ids.includes(job.home) ? job.home : ids[0]),
        limit,
        gapSec,
        abort,
        onSlots,
        idleMs: 5,
        refreshMs: 0,
        run: async (job, route) => {
            const entry = { id: job.id, route, start: Date.now(), end: null };
            log.push(entry);
            inFlight++;
            peak = Math.max(peak, inFlight);
            perRoute.set(route, (perRoute.get(route) ?? 0) + 1);
            peakPerRoute = Math.max(peakPerRoute, perRoute.get(route));
            try {
                await sleep(job.ms ?? 20);
                return (await onRun?.(job, route)) ?? null;
            } finally {
                inFlight--;
                perRoute.set(route, perRoute.get(route) - 1);
                entry.end = Date.now();
            }
        },
    });
    return { log, peak, peakPerRoute };
}

const job = (id, home, ms = 20) => ({ id, home, ms, notBefore: 0 });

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
    console.log("routeSlots — one job per egress route");

    await test("3 nodes + 1 proxy: 4 at once, never two on one route, every job once", async () => {
        const routes = ["proxy", "n1", "n2", "n3"];
        const jobs = Array.from({ length: 10 }, (_, i) => job(`a${i}`, routes[i % 4], 20 + (i % 3) * 10));
        const { log, peak, peakPerRoute } = await simulate({ jobs, pool: () => routes });
        assert.strictEqual(peak, 4);
        assert.strictEqual(peakPerRoute, 1);
        assert.deepStrictEqual(log.map((l) => l.id).sort(), jobs.map((j) => j.id).sort());
    });

    await test("each job runs on its own route when the work is spread evenly", async () => {
        const routes = ["proxy", "n1", "n2", "n3"];
        const jobs = routes.flatMap((r) => [job(`${r}-1`, r), job(`${r}-2`, r)]);
        const { log } = await simulate({ jobs, pool: () => routes });
        for (const l of log) assert.strictEqual(l.route, l.id.split("-")[0], `${l.id} ran on ${l.route}`);
    });

    await test("a one-account pass starts on that account's own route, not the first one", async () => {
        const { log } = await simulate({ jobs: [job("solo", "n3")], pool: () => ["proxy", "n1", "n2", "n3"] });
        assert.deepStrictEqual(log.map((l) => l.route), ["n3"]);
    });

    await test("a free route borrows from a busy one instead of idling", async () => {
        // Everyone's home is n1: the others take turns with it, all four routes work.
        const jobs = Array.from({ length: 8 }, (_, i) => job(`h${i}`, "n1", 30));
        const { log, peak } = await simulate({ jobs, pool: () => ["proxy", "n1", "n2", "n3"] });
        assert.strictEqual(peak, 4);
        assert.ok(log.filter((l) => l.route === "n1").length >= 1);
        assert.strictEqual(new Set(log.map((l) => l.route)).size, 4);
    });

    await test("a job is not taken from a route whose own slot is free", async () => {
        // n2 finishes first and looks for work while n1 pauses between accounts (free,
        // not busy: its pause started 10 ms after n2's) — n2 must leave n1-b to n1.
        const jobs = [job("n1-a", "n1", 20), job("n1-b", "n1", 10), job("n2-a", "n2", 10)];
        const { log } = await simulate({ jobs, pool: () => ["n1", "n2"], gapSec: 0.05 });
        assert.deepStrictEqual(
            Object.fromEntries(log.map((l) => [l.id, l.route])),
            { "n1-a": "n1", "n2-a": "n2", "n1-b": "n1" },
        );
    });

    await test("the owner's limit caps it", async () => {
        const jobs = Array.from({ length: 6 }, (_, i) => job(`l${i}`, `n${i % 4}`));
        const { peak } = await simulate({ jobs, pool: () => ["n0", "n1", "n2", "n3"], limit: 2 });
        assert.strictEqual(peak, 2);
    });

    await test("no route at all: one at a time, with route null (goes out directly)", async () => {
        const { log, peak } = await simulate({ jobs: [job("d1"), job("d2"), job("d3")], pool: () => [] });
        assert.strictEqual(peak, 1);
        assert.deepStrictEqual(log.map((l) => l.route), [null, null, null]);
        assert.deepStrictEqual(log.map((l) => l.id), ["d1", "d2", "d3"]);
    });

    await test("onSlots tells how many run side by side, and 0 at the end", async () => {
        const seen = [];
        await simulate({ jobs: [job("s1", "a"), job("s2", "b")], pool: () => ["a", "b", "c"], onSlots: (n) => seen.push(n) });
        assert.strictEqual(Math.max(...seen), 2, "two jobs → two slots, not three");
        assert.strictEqual(seen.at(-1), 0);
    });

    console.log("routeSlots — the pool changes during a pass");

    await test("a route that leaves stops after its job; the others finish the work", async () => {
        let routes = ["n1", "n2"];
        const jobs = Array.from({ length: 6 }, (_, i) => job(`x${i}`, i % 2 ? "n2" : "n1", 20));
        const { log } = await simulate({
            jobs,
            pool: () => routes,
            onRun: (j) => {
                if (j.id === "x1") routes = ["n1"]; // n2 went offline during its first job
            },
        });
        assert.strictEqual(log.length, 6);
        const x1 = log.find((l) => l.id === "x1");
        assert.ok(log.filter((l) => l.route === "n2" && l.start > x1.end).length === 0, "n2 took nothing after it left");
    });

    await test("the last route leaving does not strand the jobs: they go out directly", async () => {
        let routes = ["n1"];
        const { log } = await simulate({
            jobs: [job("y1", "n1"), job("y2", "n1"), job("y3", "n1")],
            pool: () => routes,
            onRun: (j) => {
                if (j.id === "y1") routes = [];
            },
        });
        assert.deepStrictEqual(log.map((l) => l.route), ["n1", null, null]);
    });

    await test("a route that joins gets a slot while work is left", async () => {
        let routes = ["n1"];
        const jobs = Array.from({ length: 5 }, (_, i) => job(`z${i}`, "n1", 25));
        const { log } = await simulate({
            jobs,
            pool: () => routes,
            onRun: (j) => {
                if (j.id === "z0") routes = ["n1", "n2"];
            },
        });
        assert.ok(log.some((l) => l.route === "n2"), "n2 worked once it joined");
        assert.strictEqual(log.length, 5);
    });

    await test("a read of the pool failing mid-pass keeps the last list", async () => {
        let calls = 0;
        const realWarn = console.warn;
        console.warn = () => {};
        try {
            const { log } = await simulate({
                jobs: [job("f1", "n1"), job("f2", "n1"), job("f3", "n1")],
                pool: () => {
                    if (++calls > 1) throw new Error("database is locked");
                    return ["n1"];
                },
            });
            assert.deepStrictEqual(log.map((l) => l.route), ["n1", "n1", "n1"], "never went out directly");
        } finally {
            console.warn = realWarn;
        }
    });

    await test("the first read failing fails the pass (no guess at who goes where)", async () => {
        await assert.rejects(
            simulate({ jobs: [job("g1")], pool: () => { throw new Error("boom"); } }),
            /boom/,
        );
    });

    console.log("routeSlots — retries and Stop");

    await test("a job handed back runs again, not before its time", async () => {
        const tries = [];
        const { log } = await simulate({
            jobs: [job("r1", "n1"), job("r2", "n2")],
            pool: () => ["n1", "n2"],
            onRun: (j) => {
                tries.push(Date.now());
                if (j.id === "r1" && !j.retried) return { ...j, retried: true, notBefore: Date.now() + 60 };
                return null;
            },
        });
        const runs = log.filter((l) => l.id === "r1");
        assert.strictEqual(runs.length, 2);
        assert.ok(runs[1].start - runs[0].end >= 55, `waited ${runs[1].start - runs[0].end}ms`);
    });

    await test("Stop: the jobs in flight finish, nothing new starts", async () => {
        const abort = { stopped: false };
        const jobs = Array.from({ length: 8 }, (_, i) => job(`s${i}`, `n${i % 2}`, 30));
        const { log } = await simulate({
            jobs,
            pool: () => ["n0", "n1"],
            abort,
            onRun: () => {
                abort.stopped = true;
            },
        });
        assert.strictEqual(log.length, 2, "only the two that had started");
        assert.ok(log.every((l) => l.end));
    });

    await test("a job that throws fails the pass once the others are done", async () => {
        const done = [];
        await assert.rejects(
            simulate({
                jobs: [job("t1", "n1", 5), job("t2", "n2", 40)],
                pool: () => ["n1", "n2"],
                onRun: (j) => {
                    done.push(j.id);
                    if (j.id === "t1") throw new Error("db write failed");
                },
            }),
            /db write failed/,
        );
        assert.deepStrictEqual(done.sort(), ["t1", "t2"], "t2 still finished");
    });

    console.log(failures ? `\n${failures} failed` : "\nall passed");
    process.exit(failures ? 1 : 0);
})();
