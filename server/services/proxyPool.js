/**
 * proxyPool.js
 * The egress-proxy POLICY layer: given a sticky key, hand back an axios httpsAgent
 * that routes outbound HTTPS through some other IP. Two sources feed the pool:
 *
 *   "node"  — an agent VPS the panel already owns. Every agent exposes an
 *             authenticated HTTPS CONNECT proxy on its agent port
 *             (agent/services/proxy.js), so any node can be egress at no extra cost.
 *   "proxy" — a proxy YOU bought and registered on the /proxies page
 *             (server/services/proxyStore.js). Static or rotating.
 *
 * Which sources are used is a per-feature SETTING, not a hardcoded default — see
 * getSettings(). Auto Quest is the first consumer; `feature` keys the settings so
 * later features get their own switches without touching this file.
 *
 * Selection is STICKY per key (hash): the same key always maps to the same source,
 * so an account keeps one stable egress IP across restarts (until the pool changes).
 *
 * LEASES. acquire() hands back a handle that must be released when the run ends.
 * While a bought proxy is leased it counts as busy, and proxyStore's idle rotation
 * skips it. That is deliberate: rotating a proxy in the middle of an auto quest run
 * is the one thing that can break it (questEngine._completeAchievement straddles
 * several requests in one OAuth flow), so IPs only ever change BETWEEN runs.
 */

const nodeService = require("./nodeService");
const proxyStore = require("./proxyStore");
const db = require("../db");
const { HttpsProxyAgent } = require("https-proxy-agent");

const SETTINGS_KEY = "egress_settings";

// Defaults reproduce the behavior from before this file grew settings: every agent
// node is egress. Bought proxies win when any exist, so adding one to the panel
// takes effect without also having to flip a switch.
const DEFAULTS = {
    quest: {
        useNodes: true,
        useCustomProxies: true,
        // "custom" → bought proxies first, nodes only as fallback.
        // "nodes"  → the reverse. "mixed" → one flat pool, sticky across both.
        priority: "custom",
    },
    // Auto Badge. Sending /science events is short (seconds), so a lease is held
    // only for the length of one order — unlike quest, which holds one for hours.
    badge: {
        useNodes: true,
        useCustomProxies: true,
        priority: "custom",
    },
    // Tools → Video downloader, only after a site refused the panel's own IP
    // (YouTube's "not a bot" check). A lease lasts one download.
    download: {
        useNodes: true,
        useCustomProxies: true,
        priority: "custom",
    },
};

// ── Settings ─────────────────────────────────────────────────────────────────────

function _mergeFeature(stored, feature) {
    const base = DEFAULTS[feature] ?? DEFAULTS.quest;
    return { ...base, ...(stored?.[feature] ?? {}) };
}

/** All feature settings, defaults filled in. */
async function getSettings() {
    const stored = (await db.get(SETTINGS_KEY)) || {};
    const out = {};
    for (const feature of Object.keys(DEFAULTS)) out[feature] = _mergeFeature(stored, feature);
    return out;
}

async function featureSettings(feature = "quest") {
    return _mergeFeature((await db.get(SETTINGS_KEY)) || {}, feature);
}

/** Patch one feature's settings. Unknown keys are dropped. */
async function updateSettings(feature, patch = {}) {
    if (!DEFAULTS[feature]) {
        const e = new Error(`Invalid feature: ${feature}`);
        e.status = 400;
        throw e;
    }
    const stored = (await db.get(SETTINGS_KEY)) || {};
    const next = { ...DEFAULTS[feature], ...(stored[feature] ?? {}) };
    if (patch.useNodes !== undefined) next.useNodes = !!patch.useNodes;
    if (patch.useCustomProxies !== undefined) next.useCustomProxies = !!patch.useCustomProxies;
    if (patch.priority !== undefined) {
        const p = String(patch.priority);
        if (!["custom", "nodes", "mixed"].includes(p)) {
            const e = new Error("priority must be custom | nodes | mixed");
            e.status = 400;
            throw e;
        }
        next.priority = p;
    }
    await db.set(SETTINGS_KEY, { ...stored, [feature]: next });
    return next;
}

// ── Node source ──────────────────────────────────────────────────────────────────

function _restrictNames() {
    return (process.env.QUEST_PROXY_NODES || "")
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
}

/** Why `node` is not an egress proxy right now, or null when it is. */
function _exclusion(node, restrict) {
    if (node.enabled === false) return "disabled";
    if (node.questProxy === false) return "optedOut"; // switched off per node
    if (nodeService.isNodeOffline(node._id)) return "offline"; // confirmed-down
    if (restrict.length) {
        const name = String(node.name).toLowerCase();
        if (!restrict.some((w) => name === w || name.includes(w))) return "notListed";
    }
    return null;
}

/** Every node with why it is left out (null = in the pool), in a stable order. */
async function _nodesWithReasons() {
    const restrict = _restrictNames(); // empty → every agent qualifies
    return (await nodeService.getNodes())
        .map((node) => ({ node, reason: _exclusion(node, restrict) }))
        .sort((a, b) => String(a.node._id).localeCompare(String(b.node._id)));
}

/** Agent nodes usable as proxies (enabled, not confirmed-down), in a stable order. */
async function proxyNodes() {
    return (await _nodesWithReasons()).filter((x) => !x.reason).map((x) => x.node);
}

function _nodeProxyUrl(node) {
    // Auth embedded so https-proxy-agent sends Proxy-Authorization: Basic proxy:<key>.
    return `http://proxy:${encodeURIComponent(node.apiKey)}@${node.host}:${node.port}`;
}

function _nodeEntry(node) {
    return {
        kind: "node",
        id: node._id,
        label: node.name,
        endpoint: `${node.host}:${node.port}`,
        rotating: false,
        build: () => new HttpsProxyAgent(_nodeProxyUrl(node)),
        url: () => _nodeProxyUrl(node),
    };
}

function _proxyEntry(rec) {
    return {
        kind: "proxy",
        id: rec._id,
        label: rec.label,
        endpoint: proxyStore.displayUrl(rec),
        rotating: rec.type === "rotating",
        build: () => proxyStore.buildAgent(rec),
        url: () => proxyStore.proxyUrl(rec),
    };
}

// ── Pool assembly ────────────────────────────────────────────────────────────────

/**
 * The ordered tiers a feature may draw from. The first non-empty tier wins, so a
 * "custom" priority falls back to nodes only when no bought proxy is available.
 */
async function _tiers(feature) {
    const s = await featureSettings(feature);
    const custom = s.useCustomProxies ? (await proxyStore.usable(feature)).map(_proxyEntry) : [];
    const nodes = s.useNodes ? (await proxyNodes()).map(_nodeEntry) : [];
    if (s.priority === "mixed") return [[...custom, ...nodes]];
    return s.priority === "nodes" ? [nodes, custom] : [custom, nodes];
}

// djb2 string hash → unsigned int, for sticky assignment.
function _hash(str) {
    let h = 5381;
    for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) >>> 0;
    return h;
}

/**
 * The ids of the routes `feature` draws from right now — the tier acquire() would
 * pick from, in its order. Empty when there is none (acquire() then goes direct).
 * The monthly Auto Quest pass runs one account per route (routeSlots.js).
 */
async function activeRoutes(feature = "quest") {
    return ((await _tiers(feature)).find((t) => t.length) ?? []).map((e) => e.id);
}

/** The id in `routes` (an activeRoutes() list) that `key` sticks to — the one acquire() picks unasked. */
function homeRoute(key, routes) {
    return routes.length ? routes[_hash(String(key)) % routes.length] : null;
}

/** What the pool looks like right now — for the settings UI. */
async function describePool(feature = "quest") {
    const s = await featureSettings(feature);
    const custom = (await proxyStore.usable(feature)).map(_proxyEntry);
    const nodes = (await proxyNodes()).map(_nodeEntry);
    const strip = (e) => ({
        kind: e.kind,
        id: e.id,
        label: e.label,
        endpoint: e.endpoint,
        rotating: e.rotating,
        busy: (busy.get(e.id) ?? 0) > 0,
    });
    const tiers = await _tiers(feature);
    const active = tiers.find((t) => t.length) ?? [];
    return {
        settings: s,
        customProxies: custom.map(strip),
        nodes: nodes.map(strip),
        // Every node, so the page can say which ones are left out and why.
        // `questProxy` is the per-node switch, shared by every feature.
        allNodes: (await _nodesWithReasons()).map(({ node, reason }) => ({
            id: node._id,
            label: node.name,
            endpoint: `${node.host}:${node.port}`,
            questProxy: node.questProxy !== false,
            reason,
        })),
        // Which source auto quest is actually drawing from with these settings.
        activeSource: active.length ? active[0].kind : null,
        activeCount: active.length,
    };
}

// ── Leases ───────────────────────────────────────────────────────────────────────

// entry id -> number of live runs holding it. Only bought proxies matter (nodes
// have nothing to rotate), but counting both keeps describePool honest.
const busy = new Map();

function isBusy(id) {
    return (busy.get(id) ?? 0) > 0;
}

function _hold(id) {
    busy.set(id, (busy.get(id) ?? 0) + 1);
}

function _drop(id) {
    const n = (busy.get(id) ?? 0) - 1;
    if (n > 0) busy.set(id, n);
    else busy.delete(id);
}

// proxyStore's idle sweep asks us whether an IP is safe to change right now.
proxyStore.setBusyProbe(isBusy);

/** A no-op handle, so callers never have to null-check before releasing. */
const NO_PROXY = { agent: null, source: null, proxyUrl: () => null, release: () => {} };

/**
 * Lease an egress route for `key` (sticky). Release the handle when the run ends:
 *
 *   const lease = await proxyPool.acquire(token);
 *   try { ...run with lease.agent... } finally { lease.release(); }
 *
 * Pass { failed: true } to release() when the run died — a rotating proxy then
 * changes IP immediately (still throttled) instead of waiting for its idle timer.
 *
 * `exclude` skips entries by id (lease.source.id) — for a caller retrying after an
 * entry could not reach the target. Excluding a whole tier falls through to the next.
 *
 * `route` asks for one entry by id instead of the sticky pick — the monthly pass gives
 * each of its parallel accounts a route of its own. A route that has left the pool
 * meanwhile falls back to the sticky pick, never to going out directly.
 */
async function acquire(key, { feature = "quest", exclude = [], route = null } = {}) {
    const skip = new Set(exclude);
    const tiers = (await _tiers(feature)).map((t) => t.filter((e) => !skip.has(e.id)));
    const pool = tiers.find((t) => t.length);
    if (!pool) return NO_PROXY;

    const entry = (route && pool.find((e) => e.id === route)) || pool[_hash(String(key)) % pool.length];
    // Several runs can share one proxy (parallel monthly accounts, overlapping
    // orders). Only the first may rotate it — for the others it IS mid-run.
    const wasIdle = !isBusy(entry.id);
    _hold(entry.id);

    // Rotate BEFORE the run starts, never during: this is the only safe moment.
    // Throttled inside proxyStore, so simultaneous starts share one rotation.
    if (entry.kind === "proxy" && entry.rotating && wasIdle) {
        await proxyStore.rotate(entry.id, { reason: "run-start" }).catch(() => {});
    }
    if (entry.kind === "proxy") {
        await proxyStore._touch(entry.id, { lastUsedAt: Date.now() }).catch(() => {});
    }

    let agent;
    try {
        agent = entry.build();
    } catch (err) {
        // A malformed record must not strand its refcount, or the proxy would look
        // permanently busy and never rotate again.
        _drop(entry.id);
        console.warn(`[Proxy] cannot use "${entry.label}": ${err.message}`);
        return NO_PROXY;
    }

    let released = false;
    return {
        agent,
        source: { kind: entry.kind, id: entry.id, label: entry.label },
        // The route as a URL WITH its credentials, for a tool that is not axios
        // (yt-dlp). Keep it out of logs, API responses and command lines.
        proxyUrl: () => entry.url(),
        release: ({ failed = false } = {}) => {
            if (released) return;
            released = true;
            _drop(entry.id);
            if (failed && entry.kind === "proxy" && entry.rotating && !isBusy(entry.id)) {
                proxyStore.rotate(entry.id, { reason: "run-failed" }).catch(() => {});
            }
        },
    };
}

/**
 * One-shot agent for a short request (token preview, validation) — no lease, so it
 * does not block rotation. Long-running work must use acquire() instead.
 * Returns null when no egress is configured (caller egresses directly).
 */
async function agentForKey(key, { feature = "quest" } = {}) {
    return (await routeForKey(key, { feature }))?.agent ?? null;
}

/**
 * agentForKey with the route named: { id, label, agent }, or null when there is none.
 * `exclude` skips entries by id and falls through to the next tier, as in acquire() —
 * for a one-shot check asking again after a route gave no answer. Null then means
 * nothing else to try, never "go out directly".
 */
async function routeForKey(key, { feature = "quest", exclude = [] } = {}) {
    const skip = new Set(exclude);
    const tiers = (await _tiers(feature)).map((t) => t.filter((e) => !skip.has(e.id)));
    const pool = tiers.find((t) => t.length);
    if (!pool) return null;
    const entry = pool[_hash(String(key)) % pool.length];
    return { id: entry.id, label: entry.label, agent: entry.build() };
}

/** Kept for callers that only want to know which node a key maps to. */
async function pickProxyNode(key) {
    const nodes = await proxyNodes();
    if (!nodes.length) return null;
    return nodes[_hash(String(key)) % nodes.length];
}

module.exports = {
    getSettings,
    featureSettings,
    updateSettings,
    describePool,
    activeRoutes,
    homeRoute,
    proxyNodes,
    pickProxyNode,
    acquire,
    agentForKey,
    routeForKey,
    isBusy,
};
