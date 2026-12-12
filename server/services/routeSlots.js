/**
 * routeSlots.js
 * Work through a list of jobs with ONE job per egress route at a time — the monthly
 * Auto Quest pass (questMonthly.runBatch). The routes are the pool's (proxyPool
 * activeRoutes: the agent nodes and bought proxies Auto Quest draws from, as set on
 * /proxies), so a pass speeds up by itself as routes are added: 3 nodes + 1 rotating
 * proxy = 4 accounts at once. Before this, `concurrency` was a number typed on
 * /quests (1 on the live panel), and parallel accounts still took their route from
 * the sticky hash, so two of them could share one IP while another route sat idle.
 *
 * STICKY FIRST. A job prefers its home route (`homeOf` — the route the pool's sticky
 * hash gives its account, the IP it always goes out from). A free slot takes another
 * route's job only when that route is busy or has no slot (the limit, or it left the
 * pool) — never one whose own slot is free and about to take it. So no route sits idle
 * while work waits, and an account changes IP only when the alternative is waiting.
 *
 * The pool is read again before every job: a route that left it (node offline, proxy
 * switched off) stops after the job it is on, one that joined gets a slot while work
 * is left. No route at all → one slot with route null, which goes out directly —
 * what proxyPool.acquire does with an empty pool.
 *
 * `run(job, route)` may hand back a job to queue again (an egress retry, with its
 * `notBefore`); a slot waits for that time rather than give the job up.
 */

const DIRECT = "\u0000direct";

/** Wait `sec` seconds in 1 s steps, giving up as soon as `abort.stopped`. */
async function _sleep(sec, abort) {
    const until = Date.now() + sec * 1000;
    while (!abort.stopped && Date.now() < until)
        await new Promise((r) => setTimeout(r, Math.min(1000, until - Date.now())));
}

/**
 * @param {object}   o
 * @param {object[]} o.jobs     the work, in order; `notBefore` (ms) holds a job back
 * @param {Function} o.routes   async () => route ids now (proxyPool.activeRoutes)
 * @param {Function} o.homeOf   (job, routeIds) => the job's home route id
 * @param {Function} o.run      async (job, routeId|null) => a job to queue again, or null
 * @param {number}   [o.limit]  at most this many slots at once; 0 = one per route
 * @param {number}   [o.gapSec] pause on a slot between two jobs
 * @param {object}   [o.abort]  { stopped } — set to stop after the jobs in flight
 * @param {Function} [o.onSlots] (count) => void, whenever the number of slots changes
 * @param {number}   [o.idleMs] how often a slot with nothing it may take looks again
 * @param {number}   [o.refreshMs] how long a read of the pool is good for
 */
async function run({
    jobs,
    routes,
    homeOf,
    run,
    limit = 0,
    gapSec = 0,
    abort = { stopped: false },
    onSlots = () => {},
    idleMs = 1000,
    refreshMs = 5000,
}) {
    const queue = [...jobs];
    const slots = new Map(); // slot id -> { busy }
    const running = new Set(); // slot promises
    let ids = [DIRECT];
    let failure = null;

    // Every slot asks before every job, and idle ones every second, so one read is
    // shared for a few seconds. A read that fails mid-pass keeps the last list: going
    // out directly because the database hiccuped is not an answer.
    let readAt = 0;
    const read = async () => {
        const list = await routes();
        ids = list.length ? list : [DIRECT];
    };
    const refresh = async () => {
        if (Date.now() - readAt < refreshMs) return;
        readAt = Date.now();
        await read().catch((err) => console.warn(`[RouteSlots] egress routes not read, keeping the last list: ${err.message}`));
    };
    const home = (job) => (ids[0] === DIRECT ? DIRECT : homeOf(job, ids));

    // This slot's next job: one of its own, else one whose home route is busy or has
    // no slot. Null when nothing is ready for it right now.
    const pick = (id) => {
        const now = Date.now();
        let other = -1;
        for (let i = 0; i < queue.length; i++) {
            if ((queue[i].notBefore ?? 0) > now) continue;
            const h = home(queue[i]);
            if (h === id) return queue.splice(i, 1)[0];
            const owner = slots.get(h);
            if (other < 0 && (!owner || owner.busy)) other = i;
        }
        return other >= 0 ? queue.splice(other, 1)[0] : null;
    };

    const slot = async (id) => {
        const me = { busy: false };
        slots.set(id, me);
        onSlots(slots.size);
        try {
            while (!abort.stopped && queue.length) {
                await refresh();
                if (!ids.includes(id)) break; // the route left the pool
                const job = pick(id);
                if (!job) {
                    // Waiting on a retry's time, or on a home slot about to take its job.
                    await _sleep(idleMs / 1000, abort);
                    continue;
                }
                me.busy = true;
                let again = null;
                try {
                    again = await run(job, id === DIRECT ? null : id);
                } finally {
                    me.busy = false;
                }
                if (again) queue.push(again);
                spawn(); // work that no free slot is about to take gets a slot
                if (queue.length && !abort.stopped) await _sleep(gapSec, abort);
            }
        } catch (err) {
            failure ??= err;
        } finally {
            slots.delete(id);
            onSlots(slots.size);
            // The last slot leaving (its route gone) must not strand the jobs left.
            if (!failure) spawn();
        }
    };

    // Open slots for routes that have none, while there are more jobs waiting than
    // free slots to take them. Routes that are some job's home go first, so a pass of
    // one account starts on that account's own route.
    function spawn() {
        if (abort.stopped || failure) return;
        const cap = limit > 0 ? limit : Infinity;
        const free = [...slots.values()].filter((s) => !s.busy).length;
        let want = queue.length - free;
        const homes = new Set(queue.map(home));
        const order = [...ids.filter((id) => homes.has(id)), ...ids.filter((id) => !homes.has(id))];
        for (const id of order) {
            if (want <= 0 || slots.size >= cap) break;
            if (slots.has(id)) continue;
            const p = slot(id);
            running.add(p);
            p.finally(() => running.delete(p));
            want--;
        }
    }

    // The first read must work: without it there is no telling which route is whose.
    await read();
    readAt = Date.now();
    spawn();
    while (running.size) await Promise.race(running);
    if (failure) throw failure;
}

module.exports = { run };
