const { exec } = require("child_process");
const util = require("util");
const fs = require("fs");
const net = require("net");
const path = require("path");
const execAsync = util.promisify(exec);

// ─────────────────────────────────────────────────────────────────────────────
//  Per-address rate limits for every vhost the agent writes (2026-12-04).
//
//  Until then nothing limited how fast one address could call the panel or a
//  customer site: no CDN in front (DNS at Vietnix, no Cloudflare — decided), no
//  limit_req in nginx, no rate limit in Express. One machine spamming /api was
//  enough to slow the panel down, and every site sharing its node with it.
//
//  This stops single-address HTTP floods only. A volumetric flood is the VPS
//  provider's business, and a botnet keeping each address under the limit
//  passes.
//
//  Two files, rendered from code — deterministic, so an unchanged file is never
//  rewritten and nginx is not reloaded for nothing:
//    - ZONES_FILE, in sites-enabled so it lands in nginx's http block (and
//      sorts before the panel-*.conf vhosts): the addresses never limited and
//      the shared-memory zones.
//    - SITE_SNIPPET, what a customer site's server blocks include. New numbers
//      rewrite this one file, not every vhost.
//
//  A vhost only names the zones once they exist and passed `nginx -t`
//  (ensure() → ready). A vhost naming a zone nginx does not know fails
//  `nginx -t`, and from then on every reload on the node fails — certbot
//  renewals included. A node where the limits cannot be installed serves
//  without them, never not at all.
// ─────────────────────────────────────────────────────────────────────────────

const IS_ROOT = typeof process.getuid === "function" && process.getuid() === 0;
const SUDO = IS_ROOT ? "" : "sudo ";

// nginx paths are always POSIX (the tests run the renderers on Windows too).
const SITES_ENABLED = "/etc/nginx/sites-enabled";
const ZONES_FILE = path.posix.join(SITES_ENABLED, "00-bot-panel-limits.conf");
const SNIPPETS_DIR = "/etc/nginx/snippets";
const SITE_SNIPPET = path.posix.join(SNIPPETS_DIR, "bot-panel-site-limits.conf");
// Written in a customer site's server block when its owner turned the limit off,
// so patchSites() leaves that vhost alone.
const OFF_MARK = "# bot-panel: rate limit off";
// The panel's own vhost — rendered whole by nginx.js, never patched here.
const PANEL_CONF_NAME = "panel-self.conf";

// The addresses the panel sent (every node + the WireGuard overlay). Kept on
// disk so a restarted agent renders the same zones before the panel asks again.
const STATE_PATH = process.env.NGINX_LIMITS_STATE_PATH || path.join(__dirname, "..", ".nginx-limits.json");

/**
 * Per address. Sized from what the panel's own UI does: polling is under one
 * request a second per tab (stats 5s, bots 10s, notifications 15s, the sign-in
 * wait 2s), opening a page fires a few dozen at once.
 */
const LIMITS = {
    api: { rate: "20r/s", burst: 200 },   // the panel's /api/
    auth: { rate: "10r/m", burst: 10 },   // sign in, Discord sign in, asking for a CLI key
    public: { rate: "5r/s", burst: 50 },  // no login: health (the launcher), the decor site's data, joining nodes
    site: { rate: "30r/s", burst: 300 },  // a customer site, per address AND site
    panelConn: 64,                        // open connections to the panel (SSE log streams, the terminal)
    siteConn: 128,                        // open connections to one customer site
};

const MAX_TRUSTED = 256;

// ─── Pure renderers ──────────────────────────────────────────────────────────

const HEADER = "# Written by the bot-panel agent (agent/services/nginxLimits.js). Edits here are overwritten.";

/**
 * Check the panel's list of exempt addresses → { list, error }. Every entry is
 * an IP or CIDR that nginx's geo accepts, nothing else — it is written into the
 * config. A prefix wide enough to exempt half the internet is refused.
 */
const validTrusted = (input) => {
    if (!Array.isArray(input)) return { error: "trusted must be an array" };
    if (input.length > MAX_TRUSTED) return { error: `At most ${MAX_TRUSTED} trusted addresses` };
    const out = new Set();
    for (const raw of input) {
        const s = typeof raw === "string" ? raw.trim() : "";
        const [addr, prefix, extra] = s.split("/");
        const family = net.isIP(addr || "");
        if (!family || extra !== undefined) return { error: `Not an IP address or range: "${raw}"` };
        if (prefix !== undefined) {
            const p = /^\d{1,3}$/.test(prefix) ? Number(prefix) : NaN;
            const [min, max] = family === 4 ? [16, 32] : [48, 128];
            if (!(p >= min && p <= max)) return { error: `Range too wide or invalid: "${raw}" (IPv4 /${min}–/32, IPv6 /${min}–/128)` };
        }
        out.add(s.toLowerCase());
    }
    return { list: [...out].sort() };
};

/** The http-level file: exempt addresses, the limit keys and the zones. */
const renderZones = (trusted = []) => {
    const exempt = ["127.0.0.0/8", "::1", ...trusted.filter((t) => t !== "127.0.0.0/8" && t !== "::1")];
    return `${HEADER}
# Never limited: loopback, the WireGuard overlay and every node of the panel —
# projects on one node call sites on another, or their own site by its domain.
geo $bp_exempt {
    default 0;
${exempt.map((a) => `    ${a} 1;`).join("\n")}
}

# An empty key is not counted.
map $bp_exempt $bp_key {
    1 "";
    default $binary_remote_addr;
}
map $bp_exempt $bp_site_key {
    1 "";
    default "$binary_remote_addr$server_name";
}

limit_req_zone $bp_key zone=bp_api:10m rate=${LIMITS.api.rate};
limit_req_zone $bp_key zone=bp_auth:10m rate=${LIMITS.auth.rate};
limit_req_zone $bp_key zone=bp_public:10m rate=${LIMITS.public.rate};
limit_req_zone $bp_site_key zone=bp_site:20m rate=${LIMITS.site.rate};
limit_conn_zone $bp_key zone=bp_conn:10m;
limit_conn_zone $bp_site_key zone=bp_site_conn:20m;
`;
};

/** What a customer site's server blocks include. */
const renderSiteSnippet = () => `${HEADER}
# Included by every customer site served with rate limiting on.
limit_req zone=bp_site burst=${LIMITS.site.burst} nodelay;
limit_conn bp_site_conn ${LIMITS.siteConn};
limit_req_status 429;
limit_conn_status 429;
`;

/**
 * The line a customer site's server block gets right after server_name:
 * the include when limits are on and installed, the off marker when its owner
 * turned them off, nothing when they are not installed on this node yet (the
 * next agent start or panel push patches it in).
 */
const siteLine = ({ rateLimit, limitsReady }) => {
    if (rateLimit === false) return `    ${OFF_MARK}`;
    return limitsReady ? `    include ${SITE_SNIPPET};` : "";
};

/**
 * Add the include after every server_name of a customer site's vhost that has
 * neither the include nor the off marker → the new text, or null when there is
 * nothing to change. Works on files certbot edited (its extra port-80 redirect
 * block gets one too, harmlessly).
 */
const addSiteInclude = (content) => {
    if (content.includes(SITE_SNIPPET) || content.includes(OFF_MARK)) return null;
    let added = 0;
    const lines = content.split("\n").flatMap((line) => {
        const m = /^(\s*)server_name\s+[^;]*;/.exec(line);
        if (!m) return [line];
        added++;
        return [line, `${m[1]}include ${SITE_SNIPPET};`];
    });
    return added ? lines.join("\n") : null;
};

// ─── Files and nginx ─────────────────────────────────────────────────────────

const readOr = (file, fallback = null) => {
    try {
        return fs.readFileSync(file, "utf8");
    } catch {
        return fallback;
    }
};

// Where the files are and how nginx is asked — one object, so the test swaps
// it for a temporary folder and a pretend `nginx -t` (the vhosts always name
// SITE_SNIPPET's real path).
const io = {
    sitesEnabled: SITES_ENABLED,
    zonesFile: ZONES_FILE,
    snippetsDir: SNIPPETS_DIR,
    siteSnippet: SITE_SNIPPET,

    /** Place `content` at `dest` (through /tmp + sudo mv when not root), like nginx.js does. */
    putFile: async (dest, content) => {
        const tmp = `/tmp/agent-limits-${path.posix.basename(dest)}`;
        fs.writeFileSync(tmp, content, "utf8");
        await execAsync(`${SUDO}mv "${tmp}" "${dest}"`);
    },
    removeFile: (file) => execAsync(`${SUDO}rm -f "${file}"`).catch(() => {}),
    mkdir: (dir) => execAsync(`${SUDO}mkdir -p "${dir}"`),

    /** null when nginx accepts the whole config, else the start of its complaint. */
    nginxTest: async () => {
        try {
            await execAsync(`${SUDO}nginx -t`);
            return null;
        } catch (err) {
            return (err.stderr || err.message || "").trim().split("\n").slice(0, 4).join(" | ");
        }
    },

    /** A stopped nginx has nothing to reload — it reads the files when it starts. */
    reload: () =>
        execAsync(`${SUDO}nginx -s reload`).catch((err) =>
            console.warn("[Agent] nginx reload after a rate-limit change failed:", (err.stderr || err.message || "").trim()),
        ),
};

const readState = () => {
    try {
        const s = JSON.parse(fs.readFileSync(STATE_PATH, "utf8"));
        return { trusted: Array.isArray(s.trusted) ? s.trusted : [] };
    } catch {
        return { trusted: [] };
    }
};

const writeState = (state) => fs.writeFileSync(STATE_PATH, `${JSON.stringify(state, null, 2)}\n`, "utf8");

// One change at a time: the agent's boot, a panel push and a vhost write can
// all land together, and two of them interleaving `nginx -t` with a half-
// written pair of files would roll each other back.
let chain = Promise.resolve();
const serial = (fn) => {
    const run = chain.then(fn, fn);
    chain = run.catch(() => {});
    return run;
};

let ready = false;
let lastError = null;

/**
 * Make the zones file and the site snippet what the code renders, with
 * `trusted` (when given — otherwise the list kept on disk). A result that fails
 * `nginx -t` is rolled back to what was there.
 * → { ready, changed, error }
 */
const ensure = ({ trusted } = {}) =>
    serial(async () => {
        if (trusted !== undefined) {
            const same = JSON.stringify(readState().trusted) === JSON.stringify(trusted);
            if (!same) writeState({ trusted });
        }
        if (!fs.existsSync(io.sitesEnabled)) {
            ready = false;
            lastError = "nginx is not installed on this node";
            return { ready, changed: false, error: lastError };
        }

        const want = { zones: renderZones(trusted ?? readState().trusted), snippet: renderSiteSnippet() };
        const had = { zones: readOr(io.zonesFile), snippet: readOr(io.siteSnippet) };
        if (had.zones === want.zones && had.snippet === want.snippet) {
            ready = true;
            lastError = null;
            return { ready, changed: false, error: null };
        }

        let writeError = null;
        try {
            await io.mkdir(io.snippetsDir);
            await io.putFile(io.zonesFile, want.zones);
            await io.putFile(io.siteSnippet, want.snippet);
        } catch (err) {
            writeError = `could not write the files: ${err.message}`;
        }
        const failed = writeError || (await io.nginxTest());
        if (!failed) {
            ready = true;
            lastError = null;
            await io.reload();
            return { ready, changed: true, error: null };
        }

        // Back to what was there. Files that did not exist go; the vhosts
        // rendered while they existed are then the only ones naming the zones,
        // and none were (ready was false, or the old pair was in place).
        if (had.zones !== null) await io.putFile(io.zonesFile, had.zones).catch(() => {});
        else await io.removeFile(io.zonesFile);
        if (had.snippet !== null) await io.putFile(io.siteSnippet, had.snippet).catch(() => {});
        else await io.removeFile(io.siteSnippet);
        ready = had.zones !== null && had.snippet !== null;
        lastError = `nginx rejected the rate limits: ${failed}`;
        console.warn(`[Agent] ${lastError}`);
        return { ready, changed: false, error: lastError };
    });

/**
 * Give every customer site vhost on this node the include it lacks (vhosts from
 * before the limits, or written while they were not installed). One `nginx -t`
 * for all; when it fails, each file is tried alone and the ones nginx refuses
 * stay as they were — tried again at the next push, not remembered, so a node
 * whose nginx was broken for another reason catches up once it is fixed.
 * → { patched: [pm2Name], error }
 */
const patchSites = () =>
    serial(async () => {
        if (!ready) return { patched: [], error: null };
        let names = [];
        try {
            names = fs.readdirSync(io.sitesEnabled).filter((f) => f.startsWith("panel-") && f.endsWith(".conf") && f !== PANEL_CONF_NAME);
        } catch {
            return { patched: [], error: null };
        }
        const changed = [];
        for (const name of names.sort()) {
            const file = path.join(io.sitesEnabled, name);
            const before = readOr(file);
            const after = before === null ? null : addSiteInclude(before);
            if (after !== null) changed.push({ name, file, before, after });
        }
        if (!changed.length) return { patched: [], error: null };

        try {
            for (const c of changed) await io.putFile(c.file, c.after);
        } catch (err) {
            for (const c of changed) await io.putFile(c.file, c.before).catch(() => {});
            return { patched: [], error: `could not patch the site vhosts: ${err.message}` };
        }
        let kept = changed;
        let error = null;
        const failed = await io.nginxTest();
        if (failed) {
            // One site can refuse it — its custom directives may set the same
            // limit_req_status, say. Put everything back, then try each file on
            // its own so that site stays as it was and the others still get it.
            for (const c of changed) await io.putFile(c.file, c.before).catch(() => {});
            kept = [];
            const refused = [];
            for (const c of changed) {
                try {
                    await io.putFile(c.file, c.after);
                } catch {
                    refused.push(c.name);
                    continue;
                }
                if (await io.nginxTest()) {
                    await io.putFile(c.file, c.before).catch(() => {});
                    refused.push(c.name);
                } else {
                    kept.push(c);
                }
            }
            error = `nginx rejected the rate limits in ${refused.join(", ")} (left as they were): ${failed}`;
            console.warn(`[Agent] ${error}`);
        }
        if (!kept.length) return { patched: [], error };
        await io.reload();
        const patched = kept.map((c) => c.name.slice("panel-".length, -".conf".length));
        console.log(`[Agent] Rate limits added to ${patched.length} site vhost(s): ${patched.join(", ")}`);
        return { patched, error };
    });

/** Ready to be named by a vhost? Checks (and fixes) the files first. */
const readyForVhost = async () => (await ensure().catch(() => ({ ready: false }))).ready;

const status = () => ({
    ready,
    error: lastError,
    trusted: readState().trusted,
    limits: LIMITS,
    files: { zones: ZONES_FILE, siteSnippet: SITE_SNIPPET },
});

/** At agent start: the files, then the sites from before. Never fatal. */
const startOnBoot = () => {
    ensure()
        .then((r) => (r.ready ? patchSites() : null))
        .catch((err) => console.warn("[Agent] Rate limits not installed:", err.message));
};

module.exports = {
    LIMITS,
    ZONES_FILE,
    SITE_SNIPPET,
    OFF_MARK,
    validTrusted,
    renderZones,
    renderSiteSnippet,
    siteLine,
    addSiteInclude,
    ensure,
    patchSites,
    readyForVhost,
    status,
    startOnBoot,
    _io: io,
};
