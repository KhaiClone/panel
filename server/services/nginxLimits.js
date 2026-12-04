const net = require("net");
const nodeService = require("./nodeService");
const lifecycle = require("./lifecycle");
const { OVERLAY_CIDR } = require("./wgService");
const nodeFail2ban = require("./nodeFail2ban");

// ─────────────────────────────────────────────────────────────────────────────
//  Per-address rate limits in nginx on every node (2026-12-04) — the panel's half.
//
//  The agent renders the limits (agent/services/nginxLimits.js) and puts them in
//  the panel's vhost and in every customer site's. The panel only tells each
//  agent which addresses are never limited: every node's own — a project on one
//  node calling a site on another, or its own site by its domain, arrives from
//  its node's address — and the WireGuard overlay. A node address that is a
//  hostname, not an IP, is left out (nothing is resolved here).
//
//  Pushed at start and every 10 minutes, so a node joining or changing address
//  reaches the others; an agent given the list it has changes nothing. Agents
//  older than 1.16.0 answer 404 and are skipped quietly. The same push sets up
//  the agent's fail2ban jail (1.17.0+) and brings back who it bans.
// ─────────────────────────────────────────────────────────────────────────────

const PUSH_EVERY_MS = 10 * 60 * 1000;

const isLoopback = (ip) => ip.startsWith("127.") || ip === "::1";

/** Pure: what the agents get — every node address that is an IP, plus the overlay range. */
const trustedFrom = (nodes, overlayCidr = OVERLAY_CIDR) => {
    const out = new Set(overlayCidr ? [overlayCidr] : []);
    for (const n of nodes) {
        for (const a of [n.host, n.controlHost]) {
            const ip = typeof a === "string" ? a.trim().toLowerCase() : "";
            if (net.isIP(ip) && !isLoopback(ip)) out.add(ip);
        }
    }
    return [...out].sort();
};

// nodeId → the problem last logged for it, so a node that stays broken is
// reported once, not every 10 minutes.
const lastProblem = new Map();
const note = (node, problem) => {
    if ((lastProblem.get(node._id) || null) === problem) return;
    lastProblem.set(node._id, problem);
    if (problem) console.warn(`[Limits] ${node.name}: ${problem}`);
    else console.log(`[Limits] ${node.name}: nginx rate limits in place`);
};

/** Send the list to one node's agent → { nodeId, name, ok, skipped?, error?, patched? } */
const pushTo = async (node, trusted) => {
    const base = { nodeId: node._id, name: node.name };
    if (nodeService.isNodeOffline(node._id)) return { ...base, ok: false, skipped: "offline" };
    try {
        // 2 minutes: an agent changing its fail2ban jail has fail2ban test the
        // whole configuration and reload the jail before it answers.
        const r = await nodeService.agentRequest(node, "post", "/nginx/limits", { data: { trusted }, timeout: 120_000 });
        note(node, r.error ? `nginx rate limits not installed — ${r.error}` : null);
        if (r.patched?.length) console.log(`[Limits] ${node.name}: rate limits added to ${r.patched.join(", ")}`);
        // Agent 1.17.0+: its fail2ban jail and who it bans (services/nodeFail2ban.js).
        nodeFail2ban.track(node, r.fail2ban);
        return { ...base, ok: !r.error, ...r };
    } catch (err) {
        if (err.agentStatus === 404) return { ...base, ok: false, skipped: "agent older than 1.16.0" };
        note(node, `could not send the rate-limit settings — ${err.message}`);
        return { ...base, ok: false, error: err.message };
    }
};

/** Every node, in parallel. */
const pushAll = async () => {
    const nodes = await nodeService.getNodes();
    const trusted = trustedFrom(nodes);
    return Promise.all(nodes.map((node) => pushTo(node, trusted)));
};

let timer = null;

/**
 * At panel start (active only). `syncPanelSites`: also rewrite the panel's own
 * vhost on every node that has a panel domain — the agent renders it, so this
 * is how a newer agent's layout (the limits came with 1.16.0) reaches a file
 * that otherwise only changes with its domains. The agent leaves an unchanged
 * file alone. A panel taking over after a move does that in its follow-up.
 */
const start = ({ syncPanelSites = true } = {}) => {
    (async () => {
        await pushAll().catch((err) => console.warn("[Limits] Could not reach the nodes:", err.message));
        if (!syncPanelSites) return;
        for (const r of await require("./panelDomains").sync()) {
            if (!r.ok) console.warn(`[Limits] The panel's vhost on ${r.name || r.nodeId} was not rewritten: ${r.error}`);
        }
    })().catch((err) => console.warn("[Limits] Start failed:", err.message));

    if (!timer) {
        timer = setInterval(
            lifecycle.guard(() => pushAll().catch((err) => console.warn("[Limits] Could not reach the nodes:", err.message))),
            PUSH_EVERY_MS,
        );
    }
};

module.exports = { trustedFrom, pushTo, pushAll, start };
