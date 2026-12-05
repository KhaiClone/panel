const cron = require("node-cron");
const db = require("../db");
const executor = require("./executor");
const lifecycle = require("./lifecycle");
const { createNotification } = require("../routes/notifications");

// ─────────────────────────────────────────────────────────────────────────────
//  Restart-loop guard — stops a project that PM2 keeps bringing back.
//
//  A bot or site that crashes on boot, or a few seconds in, is restarted by PM2
//  forever: PM2's own crash-loop cap (max_restarts) only catches the instant
//  crashers (uptime < min_uptime), so a process that stays up long enough each
//  time loops indefinitely, burning CPU on the node and never serving anyone.
//
//  Every minute we read each project's PM2 restart_time (the running total of
//  restarts) from the one /pm2/list the executor already fetches per node, and
//  count how many of those happened inside RESTART_WINDOW_MS. Past RESTART_MAX,
//  the project is stopped and the owner is told — the same shape the memory
//  monitor and expiry service use (services/memoryMonitorService.js,
//  services/expiryService.js).
//
//  This is NOT the restart limiter in routes/bots.js: that one caps how often a
//  person may click Restart; this one watches the process PM2 restarts on its
//  own. A crash loop can trip either, so both stay.
//
//  Applies to every project the panel manages, not just customer ones — a crash
//  loop wastes the node's CPU whoever owns it (and CLAUDE.md rule 20 keeps the
//  behaviour common to all projects).
// ─────────────────────────────────────────────────────────────────────────────

const RESTART_WINDOW_MS = 5 * 60_000; // 5 minutes
const RESTART_MAX = 5; // restarts within the window that mean "crash loop"

// botId → { last: last-seen restart_time, times: timestamps of counted restarts }
// In memory only: a baseline is re-learned a tick after the panel starts, so a
// restart_time accumulated before we were watching never counts against a bot.
const tracked = new Map();

const STOPPED = new Set(["stopped", "stopping"]);

const checkRestartLoops = async () => {
    try {
        const bots = await db.find("bots");
        // One PM2 list per node (local + each agent); offline nodes yield null.
        const resolver = await executor.getStatusResolver(bots);

        const alive = new Set();

        for (const bot of bots) {
            alive.add(bot._id);

            const list = resolver.listFor(bot);
            if (!list) continue; // node offline — keep this bot's history for later

            const proc = list.find((p) => p.name === bot.pm2Name);
            if (!proc) {
                // Not registered with PM2 (stopped, or a domain-static site that
                // runs under nginx only) — nothing to watch.
                tracked.delete(bot._id);
                continue;
            }

            const status = proc.pm2_env?.status;
            const rt = proc.pm2_env?.restart_time ?? 0;
            const now = Date.now();

            let entry = tracked.get(bot._id);
            if (!entry) {
                // First sighting: record the baseline, count nothing yet.
                tracked.set(bot._id, { last: rt, times: [] });
                continue;
            }

            if (rt < entry.last) {
                // restart_time only ever climbs for one process; a drop means PM2
                // re-registered it (a Start/Restart deletes and re-adds). Rebase.
                entry.last = rt;
                entry.times = [];
                continue;
            }

            if (rt > entry.last) {
                // Credit each restart since the last tick. Cap the burst: we only
                // ever compare against RESTART_MAX, so there is no need to push
                // hundreds of timestamps for a process that jumped a lot at once.
                const burst = Math.min(rt - entry.last, RESTART_MAX);
                for (let i = 0; i < burst; i++) entry.times.push(now);
                entry.last = rt;
            }

            entry.times = entry.times.filter((t) => t > now - RESTART_WINDOW_MS);

            if (entry.times.length >= RESTART_MAX && !STOPPED.has(status)) {
                const count = entry.times.length;
                // Drop the history first so a stop that fails (or a slow poll)
                // does not fire a second notification on the next tick.
                tracked.delete(bot._id);
                try {
                    await executor.stopBot(bot);
                    await db.findOneAndUpdate("bots", { _id: bot._id }, {
                        autoStopped: { at: now, restarts: count, windowMs: RESTART_WINDOW_MS },
                    });
                    await createNotification(
                        `"${bot.name}" was auto-stopped after restarting ${count} times within ` +
                            `${RESTART_WINDOW_MS / 60_000} min — it looks like a crash loop. ` +
                            `Check its logs, then Start it again.`,
                        "warning",
                    );
                } catch (err) {
                    console.error(`[RestartGuard] Could not stop "${bot.pm2Name}": ${err.message}`);
                }
            }
        }

        // Forget bots that no longer exist, so the map cannot grow forever.
        for (const id of tracked.keys()) if (!alive.has(id)) tracked.delete(id);
    } catch (err) {
        console.error(`[RestartGuard] Error: ${err.message}`);
    }
};

/**
 * Forget a bot's restart history and clear its auto-stopped mark — called when
 * the owner Starts or Restarts it, so the window begins fresh.
 */
const clear = async (botId) => {
    tracked.delete(botId);
    try {
        const bot = await db.findOne("bots", { _id: botId });
        if (bot && bot.autoStopped) {
            await db.findOneAndUpdate("bots", { _id: botId }, { autoStopped: null });
        }
    } catch (err) {
        console.error(`[RestartGuard] Could not clear mark for ${botId}: ${err.message}`);
    }
};

const start = () => {
    cron.schedule("* * * * *", lifecycle.guard(checkRestartLoops));
    console.log(
        `[RestartGuard] Crash-loop guard started — stops a project after ` +
            `${RESTART_MAX} restarts within ${RESTART_WINDOW_MS / 60_000} min`,
    );
};

module.exports = { start, checkRestartLoops, clear, RESTART_WINDOW_MS, RESTART_MAX };
