const db = require("../db");
const { SUPPORTED_TASKS, TASK_TYPES } = require("./questTasks");

// ─────────────────────────────────────────────────────────────────────────────
//  Auto Quest run settings, edited on /quests.
//
//  Same shape as lavalinkStore: DEFAULTS live in code and get() merges them
//  over whatever is stored, so a new field needs no migration. Kept in
//  panel.sqlite, so it moves with the panel and survives restarts.
//
//    paused            one switch over EVERYTHING: single-quest loops are
//             suspended (their DB status stays "running", so resuming picks them
//             up), the monthly pass and the enroll scan stop and do not fire, and
//             new orders are stored but wait for the resume.
//    run               when the monthly pass fires (days of week + HH:MM, GMT+7).
//    enroll            when the daily enroll-only scan fires.
//    disabledTaskTypes quest task types the owner turned off because they keep
//             failing (e.g. WATCH_VIDEO). A disabled type is never enrolled or
//             run, on single-quest OR monthly accounts — the completer skips it
//             (questEngine `taskAllowed`), so no five-minute stall loop on it.
//    parallelLimit  a monthly pass runs one account per egress route at a time
//             (routeSlots.js), so it grows with the pool on /proxies by itself;
//             this only caps it (0 = no cap). It replaced `concurrency`, a number
//             typed here that left the pass at 1 on the live panel whatever the
//             pool held — a stored `concurrency` is dropped, not read as a cap.
//
//  Times are Asia/Ho_Chi_Minh, which has no DST — questMonthly relies on that.
// ─────────────────────────────────────────────────────────────────────────────

const KEY = "quest_settings";
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

const KNOWN_TASK_TYPES = new Set(SUPPORTED_TASKS);

const _hourEnv = (name, fallback) => {
    const h = parseInt(process.env[name] ?? "", 10);
    return `${String(Number.isInteger(h) && h >= 0 && h <= 23 ? h : fallback).padStart(2, "0")}:00`;
};

// The env hours were the only knob before this file existed; they seed the
// defaults so a deployment that set them keeps its schedule.
const DEFAULTS = {
    paused: false,
    pausedAt: null,
    run: { enabled: true, days: [2, 6], time: _hourEnv("MONTHLY_RUN_HOUR", 9) }, // Tue, Sat
    enroll: { enabled: true, time: _hourEnv("MONTHLY_ENROLL_HOUR", 3) },
    // Most monthly accounts worked on at the same time; 0 = one per egress route.
    parallelLimit: 0,
    // Pause between two accounts in a monthly pass / enroll scan.
    accountDelaySec: 3,
    // Task types the owner turned off; empty = every supported type runs.
    disabledTaskTypes: [],
};

const _bad = (message) => {
    const e = new Error(message);
    e.status = 400;
    return e;
};

function _merge(stored) {
    const s = stored || {};
    // Drop any stored type the engine no longer knows, so a removed type can never
    // keep something disabled forever.
    const disabled = Array.isArray(s.disabledTaskTypes)
        ? [...new Set(s.disabledTaskTypes.filter((t) => KNOWN_TASK_TYPES.has(t)))]
        : [...DEFAULTS.disabledTaskTypes];
    const rest = { ...s };
    delete rest.concurrency; // the old per-pass number, see parallelLimit
    return {
        ...DEFAULTS,
        ...rest,
        run: { ...DEFAULTS.run, ...(s.run || {}) },
        enroll: { ...DEFAULTS.enroll, ...(s.enroll || {}) },
        disabledTaskTypes: disabled,
    };
}

let cache = null;

async function get() {
    if (!cache) cache = _merge(await db.get(KEY));
    return cache;
}

/** Synchronous read for hot paths; defaults until get() has run once (at boot). */
const peek = () => cache ?? _merge(null);

function _time(v, label) {
    const t = String(v ?? "").trim();
    if (!TIME_RE.test(t)) throw _bad(`${label}: the time must look like HH:MM (00:00–23:59).`);
    return t;
}

function _int(v, min, max, label) {
    const n = Number(v);
    if (!Number.isInteger(n) || n < min || n > max) throw _bad(`${label} must be a whole number ${min}–${max}.`);
    return n;
}

/** Patch the schedule fields. `paused` is not accepted here — use setPaused(). */
async function update(patch = {}) {
    const cur = await get();
    const next = _merge(cur);

    if (patch.run) {
        const r = patch.run;
        if (r.enabled !== undefined) next.run.enabled = !!r.enabled;
        if (r.time !== undefined) next.run.time = _time(r.time, "Run time");
        if (r.days !== undefined) {
            if (!Array.isArray(r.days)) throw _bad("Run days must be a list.");
            const days = [...new Set(r.days.map(Number))].sort((a, b) => a - b);
            if (days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) throw _bad("Invalid run days.");
            next.run.days = days;
        }
        if (next.run.enabled && !next.run.days.length) throw _bad("Pick at least one run day (or turn the schedule off).");
    }
    if (patch.enroll) {
        const e = patch.enroll;
        if (e.enabled !== undefined) next.enroll.enabled = !!e.enabled;
        if (e.time !== undefined) next.enroll.time = _time(e.time, "Enroll time");
    }
    if (patch.parallelLimit !== undefined)
        next.parallelLimit = _int(patch.parallelLimit, 0, 50, "Most accounts in parallel (0 = one per route)");
    if (patch.accountDelaySec !== undefined)
        next.accountDelaySec = _int(patch.accountDelaySec, 0, 300, "Pause between two accounts (seconds)");
    if (patch.disabledTaskTypes !== undefined) {
        if (!Array.isArray(patch.disabledTaskTypes)) throw _bad("Disabled quest types must be a list.");
        const unknown = patch.disabledTaskTypes.find((t) => !KNOWN_TASK_TYPES.has(t));
        if (unknown) throw _bad(`Unknown quest type: ${unknown}.`);
        next.disabledTaskTypes = [...new Set(patch.disabledTaskTypes)];
    }

    await db.set(KEY, next);
    cache = next;
    return next;
}

async function setPaused(paused) {
    const next = { ...(await get()), paused: !!paused, pausedAt: paused ? Date.now() : null };
    await db.set(KEY, next);
    cache = next;
    return next;
}

module.exports = { get, peek, update, setPaused, DEFAULTS, TASK_TYPES };
