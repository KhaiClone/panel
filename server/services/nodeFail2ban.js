const nodeService = require("./nodeService");
const panelLog = require("./panelLog");

// ─────────────────────────────────────────────────────────────────────────────
//  fail2ban on every node (2026-12-05) — the panel's half.
//
//  Each agent (1.17.0+, agent/services/fail2ban.js) runs a jail that shuts out
//  of ports 80/443 an address the nginx rate limits keep refusing. The panel
//  writes nothing there: the agent renders the jail when the panel sends the
//  limits' exempt list (services/nginxLimits.js, every 10 minutes), and answers
//  with who is banned now. track() turns that into one panel-log line per ban
//  and per address let in again — the first answer after the panel starts only
//  seeds what is known (bans already there are not news), and a ban that comes
//  and goes between two pushes is not seen (bans last an hour at least).
//
//  The node's page shows the jail and unbans (owner only: /api/nodes).
// ─────────────────────────────────────────────────────────────────────────────

/** The jail on one node, as its agent reports it. An agent older than 1.17.0 → { supported: false }. */
const status = async (node) => {
    try {
        return { supported: true, ...(await nodeService.agentRequest(node, "get", "/fail2ban", { timeout: 30_000 })) };
    } catch (err) {
        if (err.agentStatus === 404) return { supported: false };
        throw err;
    }
};

// nodeId → Map(ip → until) as last seen; nodeId → the problem last logged.
const known = new Map();
const problems = new Map();

/** Lift the ban on one address. The agent checks it is an IP. → { ip, unbanned } */
const unban = async (node, ip) => {
    const r = await nodeService.agentRequest(node, "post", "/fail2ban/unban", { data: { ip }, timeout: 30_000 });
    // Said here, so the next push does not report it as a ban that ran out.
    known.get(node._id)?.delete(r.ip);
    panelLog.add("owner", `fail2ban on **${node.name}**: \`${r.ip}\` ${r.unbanned ? "unblocked on the panel" : "was not blocked (nothing to do)"}`);
    return r;
};

const when = (ms) => (Number.isFinite(ms) ? ` until <t:${Math.floor(ms / 1000)}:f>` : "");

/**
 * What one agent's POST /nginx/limits said about its jail (`f2b`, absent from
 * agents older than 1.17.0) → panel-log lines for what changed since the last time.
 */
const track = (node, f2b) => {
    if (!f2b || typeof f2b !== "object") return;

    const problem = f2b.error || null;
    if ((problems.get(node._id) ?? null) !== problem) {
        if (problem) console.warn(`[Fail2ban] ${node.name}: ${problem}`);
        else if (problems.has(node._id)) console.log(`[Fail2ban] ${node.name}: jail running`);
    }
    problems.set(node._id, problem);

    if (!f2b.active) {
        // Not running (or not installed): when it is back, its list seeds again.
        known.delete(node._id);
        return;
    }
    const now = new Map();
    for (const b of Array.isArray(f2b.banned) ? f2b.banned : []) {
        if (b && typeof b.ip === "string") now.set(b.ip, b.until ?? null);
    }
    const before = known.get(node._id);
    known.set(node._id, now);
    if (!before) return;

    for (const [ip, until] of now) {
        if (!before.has(ip)) {
            panelLog.add("system", `fail2ban on **${node.name}**: blocked \`${ip}\` from ports 80/443${when(until)} — the rate limits kept refusing it`);
        }
    }
    for (const ip of before.keys()) {
        if (!now.has(ip)) panelLog.add("system", `fail2ban on **${node.name}**: \`${ip}\` let in again (ban over)`);
    }
};

const _reset = () => {
    known.clear();
    problems.clear();
};

module.exports = { status, unban, track, _reset };
