const { exec } = require("child_process");
const util = require("util");
const fs = require("fs");
const os = require("os");
const net = require("net");
const path = require("path");
const execAsync = util.promisify(exec);

// ─────────────────────────────────────────────────────────────────────────────
//  fail2ban on top of the nginx rate limits (2026-12-05).
//
//  The limits (services/nginxLimits.js) refuse an address that calls too fast,
//  but it keeps costing nginx a TLS handshake and a log line per request for as
//  long as it keeps trying. This jail shuts an address the limits keep refusing
//  out of ports 80/443 at the firewall for a while instead.
//
//  The agent only writes its own two files (JAIL_FILE, FILTER_FILE) and only
//  reloads its own jail: a node's fail2ban may carry the admin's own jails and
//  ignore lists (one does — sshd and more), and those are never touched. It
//  never installs fail2ban (no packages from an HTTP call): setup-agent.sh
//  does, and a node without it skips this and says so.
//
//  Rendered from code like the nginx files, so an unchanged jail is not
//  reloaded. A jail fail2ban refuses (`fail2ban-client -t`, then the reload) is
//  rolled back to what was there — a broken file in jail.d would stop fail2ban
//  from starting at the next boot, the admin's jails with it.
// ─────────────────────────────────────────────────────────────────────────────

const IS_ROOT = typeof process.getuid === "function" && process.getuid() === 0;
// -n: never wait for a password nobody can type — a user not allowed to run
// fail2ban-client through sudo gets an error at once.
const SUDO = IS_ROOT ? "" : "sudo -n ";

const JAIL = "bot-panel-limit";
const JAIL_FILE = "/etc/fail2ban/jail.d/bot-panel.conf";
const FILTER_FILE = `/etc/fail2ban/filter.d/${JAIL}.conf`;
const NGINX_ERROR_LOG = "/var/log/nginx/error.log";

/**
 * 50 refusals in a minute is no browser: the limits already let a page's burst
 * through (services/nginxLimits.js LIMITS), so a person who trips them sees a
 * few 429s, not fifty. Repeat offenders are banned longer each time (1h, 2h,
 * 4h, …) up to a day — never for good: addresses get reused.
 */
const POLICY = { maxretry: 50, findtime: "1m", bantime: "1h", maxtime: "1d" };

const HEADER = "# Written by the bot-panel agent (agent/services/fail2ban.js). Edits here are overwritten.";

const NOT_RUNNING = "fail2ban is installed but not running (sudo systemctl start fail2ban)";
const SUDO_HINT =
    "the agent's user may not run fail2ban-client through sudo — re-run setup-agent.sh, or add fail2ban-client to /etc/sudoers.d/bot-panel-agent-<user>";

// ─── Pure renderers ──────────────────────────────────────────────────────────

/**
 * What nginx writes to its error log for every request (or connection) the
 * agent's limits refuse — only the bp_* zones: a site's own limits or anything
 * else in that log is not ours to ban for. Modelled on fail2ban's own
 * nginx-limit-req filter (same date handling), which knows no connections.
 */
const FAILREGEX = String.raw`^\s*\[[a-z]+\] \d+#\d+: \*\d+ limiting (?:requests, excess: [\d.]+|connections) by zone "bp_[a-z_]+", client: <HOST>,`;

const renderFilter = () => `${HEADER}
#
# nginx's line for a request the agent's rate limits refused (zones bp_*, agent/services/nginxLimits.js):
#   2026/12/05 10:00:00 [error] 1234#1234: *5678 limiting requests, excess: 50.120 by zone "bp_public", client: 203.0.113.7, server: example.com, request: "GET /api/health HTTP/1.1", host: "example.com"
[Definition]
failregex = ${FAILREGEX}
ignoreregex =
datepattern = {^LN-BEG}
`;

/**
 * Whether this machine's fail2ban sets ignoreip in [DEFAULT] — the only thing
 * %(known/ignoreip)s can fall back to in our jail. `texts` = the jail files
 * fail2ban reads (null for one the agent cannot read).
 *
 * Without it the reference is not left empty: fail2ban refuses the WHOLE
 * configuration ("Bad value substitution … interpolation key 'known/ignoreip'
 * which is not a valid option name"). A stock install has ignoreip only
 * commented out in jail.conf — two of three nodes on 2026-12-05 (0.11.2 and
 * 1.0.2), where the agent's first jail was refused; the third had an admin
 * [DEFAULT] list. Read again at every push, so a list the admin adds later is
 * kept, and one taken away later cannot leave a reference that stops fail2ban
 * at its next start. An unreadable file counts as none: a jail without the
 * admin's list still loads, one with a broken reference would not.
 */
const setsDefaultIgnore = (texts = []) => {
    for (const text of texts) {
        let section = null;
        for (const line of String(text || "").split("\n")) {
            const head = /^\s*\[([^\]]+)\]/.exec(line);
            if (head) section = head[1];
            // An option, not a comment (# or ;); names are case-insensitive to fail2ban.
            else if (section === "DEFAULT" && /^\s*ignoreip\s*[=:]/i.test(line)) return true;
        }
    }
    return false;
};

/**
 * The jail. `trusted` = what the panel sent for nginx (every node, the
 * WireGuard overlay) — the limits never count those, so they cannot be banned
 * anyway; listed again in case the two ever drift. With `keepDefaultIgnore`
 * (setsDefaultIgnore), known/ignoreip keeps what the machine's own config
 * already ignores.
 */
const renderJail = (trusted = [], keepDefaultIgnore = false) => {
    const own = ["127.0.0.1/8", "::1", ...trusted.filter((t) => t !== "127.0.0.1/8" && t !== "::1")];
    const ignore = keepDefaultIgnore ? ["%(known/ignoreip)s", ...own] : own;
    // Worded as agent 1.17.0 wrote it when the list is kept: a node that already
    // runs the jail gets the same file, not a reload.
    const never = keepDefaultIgnore
        ? "# blocked by this jail. Never banned: what this machine's fail2ban already ignores, loopback,\n# every node of the panel and the WireGuard overlay."
        : "# blocked by this jail. Never banned: loopback, every node of the panel and the WireGuard overlay\n# (this machine's fail2ban sets no [DEFAULT] ignoreip to keep).";
    return `${HEADER}
#
# An address the nginx rate limits refuse ${POLICY.maxretry} times within ${POLICY.findtime} is shut out of ports
# 80/443 for ${POLICY.bantime}; again, longer each time, up to ${POLICY.maxtime}. SSH and the agent port are never
${never}
[${JAIL}]
enabled = true
filter = ${JAIL}
logpath = ${NGINX_ERROR_LOG}
backend = auto
port = http,https
maxretry = ${POLICY.maxretry}
findtime = ${POLICY.findtime}
bantime = ${POLICY.bantime}
bantime.increment = true
bantime.maxtime = ${POLICY.maxtime}
ignoreip = ${ignore.join(" ")}
`;
};

/** `fail2ban-client status <jail>` → its counters. */
const parseJailStatus = (out) => {
    const num = (label) => {
        const m = new RegExp(`${label}:\\s*(\\d+)`).exec(out || "");
        return m ? Number(m[1]) : null;
    };
    const list = /Banned IP list:\s*(.*)$/m.exec(out || "");
    return {
        currentlyFailed: num("Currently failed"),
        totalFailed: num("Total failed"),
        currentlyBanned: num("Currently banned"),
        totalBanned: num("Total banned"),
        bannedList: (list?.[1] || "").split(/\s+/).filter((ip) => net.isIP(ip)),
    };
};

/**
 * `fail2ban-client get <jail> banip --with-time`, one line per address in the
 * machine's local time:  203.0.113.7 \t2026-12-05 10:00:00 + 3600 = 2026-12-05 11:00:00
 * → [{ ip, at, until }] (ms; until null when the ban has no end).
 */
const parseBanList = (out) => {
    const rows = [];
    for (const line of String(out || "").split("\n")) {
        const m = /^(\S+)\s+(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) \+ (-?\d+) = /.exec(line.trim());
        if (!m || !net.isIP(m[1])) continue;
        const at = new Date(`${m[2]}T${m[3]}`).getTime();
        const secs = Number(m[4]);
        rows.push({ ip: m[1], at: Number.isFinite(at) ? at : null, until: Number.isFinite(at) && secs > 0 ? at + secs * 1000 : null });
    }
    return rows;
};

// ─── fail2ban-client and files ───────────────────────────────────────────────

const readOr = (file, fallback = null) => {
    try {
        return fs.readFileSync(file, "utf8");
    } catch {
        return fallback;
    }
};

const clientError = (err) => {
    const text = `${err.stderr || ""}\n${err.stdout || ""}`.trim() || err.message || "";
    if (/password is required|not allowed to execute|may not run sudo|not in the sudoers/i.test(text)) {
        const e = new Error(SUDO_HINT);
        e.sudo = true;
        return e;
    }
    // Without fail2ban's own log prefix ("2026-12-05 10:00:00,123 fail2ban [5678]: "):
    // the same problem must read the same at every push, or the panel reports it
    // again every 10 minutes.
    const lines = text
        .split("\n")
        .map((l) => l.replace(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d,\d+\s+\S+\s+\[\d+\]:\s*/, "").replace(/\s+/g, " ").trim())
        .filter(Boolean);
    return new Error(lines.slice(-3).join(" | ") || "fail2ban-client failed");
};

// How fail2ban is reached — one object, so the test swaps it for a pretend
// fail2ban-client and a temporary folder.
const io = {
    jailFile: JAIL_FILE,
    filterFile: FILTER_FILE,
    errorLog: NGINX_ERROR_LOG,

    installed: () =>
        execAsync("command -v fail2ban-client", { timeout: 10_000 }).then(
            (r) => !!r.stdout.trim(),
            () => false,
        ),

    /** fail2ban-client with these arguments (already safe for a shell) → its stdout. */
    client: async (args, timeout = 30_000) => {
        try {
            const { stdout } = await execAsync(`${SUDO}fail2ban-client ${args}`, { timeout });
            return stdout.trim();
        } catch (err) {
            throw clientError(err);
        }
    },

    /** Place `content` at `dest` through a private temp folder + sudo mv, readable by all. */
    putFile: async (dest, content) => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-f2b-"));
        const tmp = path.join(dir, path.posix.basename(dest));
        try {
            fs.writeFileSync(tmp, content, { encoding: "utf8", mode: 0o644 });
            await execAsync(`${SUDO}mv "${tmp}" "${dest}"`);
            await execAsync(`${SUDO}chmod 644 "${dest}"`);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    },
    removeFile: (file) => execAsync(`${SUDO}rm -f "${file}"`).catch(() => {}),

    configDir: "/etc/fail2ban",
    /** The jail files fail2ban reads, in its order, ours left out → their text (null: unreadable). */
    jailConfigs: () => {
        const dir = io.configDir;
        const inJailD = (ext) => {
            try {
                return fs.readdirSync(`${dir}/jail.d`).filter((f) => f.endsWith(ext)).sort().map((f) => `${dir}/jail.d/${f}`);
            } catch {
                return [];
            }
        };
        return [`${dir}/jail.conf`, ...inJailD(".conf"), `${dir}/jail.local`, ...inJailD(".local")]
            .filter((f) => f !== io.jailFile)
            .map((f) => readOr(f));
    },
};

/** true when the server answers, false when it is not running; throws a sudo problem. */
const serverUp = async () => {
    try {
        await io.client("ping", 15_000);
        return true;
    } catch (err) {
        if (err.sudo) throw err;
        return false;
    }
};

const jailStatus = async () => {
    try {
        return parseJailStatus(await io.client(`status ${JAIL}`));
    } catch (err) {
        if (err.sudo) throw err;
        return null; // no such jail (not loaded)
    }
};

/** null when fail2ban accepts the whole configuration, else its complaint. */
const configTest = async () => {
    try {
        await io.client("-t", 90_000);
        return null;
    } catch (err) {
        return err.message;
    }
};

// One change at a time: the agent's boot and a panel push can land together.
let chain = Promise.resolve();
const serial = (fn) => {
    const run = chain.then(fn, fn);
    chain = run.catch(() => {});
    return run;
};

// The last problem, shown on the node's page; logged when it changes, not at
// every push of the panel (10 min).
let lastError = null;
const remember = (r) => {
    const error = r.error || null;
    if (error && error !== lastError) console.warn(`[Agent] fail2ban: ${error}`);
    lastError = error;
    return r;
};

/**
 * Make the jail and its filter what the code renders, with `trusted` (when
 * given — otherwise the list the nginx limits keep), and have fail2ban run it.
 * → { installed, running, active, changed, error }
 */
const ensure = ({ trusted } = {}) =>
    serial(async () => {
        const list = trusted ?? require("./nginxLimits").status().trusted;
        if (!(await io.installed())) return remember({ installed: false, running: false, active: false, changed: false, error: null });
        const base = { installed: true, running: false, active: false, changed: false };
        // fail2ban refuses to start a jail whose log does not exist.
        if (!fs.existsSync(io.errorLog)) return remember({ ...base, error: `nothing to watch: ${io.errorLog} does not exist (is nginx installed?)` });

        let running;
        let before;
        try {
            running = await serverUp();
            before = running ? await jailStatus() : null;
        } catch (err) {
            return remember({ ...base, error: err.message });
        }

        const want = { jail: renderJail(list, setsDefaultIgnore(io.jailConfigs())), filter: renderFilter() };
        const had = { jail: readOr(io.jailFile), filter: readOr(io.filterFile) };
        const same = had.jail === want.jail && had.filter === want.filter;
        if (same && before) return remember({ ...base, running, active: true, error: null });

        const rollback = async () => {
            if (had.jail !== null) await io.putFile(io.jailFile, had.jail).catch(() => {});
            else await io.removeFile(io.jailFile);
            if (had.filter !== null) await io.putFile(io.filterFile, had.filter).catch(() => {});
            else await io.removeFile(io.filterFile);
        };

        if (!same) {
            try {
                await io.putFile(io.filterFile, want.filter);
                await io.putFile(io.jailFile, want.jail);
            } catch (err) {
                await rollback();
                return remember({ ...base, running, active: !!before, error: `could not write the jail: ${err.message}` });
            }
            const bad = await configTest();
            if (bad) {
                await rollback();
                return remember({ ...base, running, active: !!before, error: `fail2ban rejected the jail: ${bad}` });
            }
        }
        // A stopped fail2ban reads the files when it starts.
        if (!running) return remember({ ...base, changed: !same, error: NOT_RUNNING });

        try {
            // --if-exists: a jail fail2ban does not run yet is added, not an error.
            // Only this jail is reloaded — the machine's other jails stay as they are.
            await io.client(`reload --if-exists ${JAIL}`, 90_000);
        } catch (err) {
            if (!same) {
                await rollback();
                if (before) await io.client(`reload --if-exists ${JAIL}`, 90_000).catch(() => {});
                else await io.client(`stop ${JAIL}`).catch(() => {});
            }
            return remember({ ...base, running, active: !!before, error: `fail2ban could not load the jail: ${err.message}` });
        }
        const after = await jailStatus().catch(() => null);
        if (!before && after) console.log(`[Agent] fail2ban: jail ${JAIL} running`);
        return remember({ ...base, running, active: !!after, changed: true, error: after ? null : "fail2ban did not start the jail" });
    });

/**
 * The jail as it is now, for the node's page:
 * { jail, policy, installed, running, active, error, counters, banned: [{ ip, at, until }] }
 */
const status = async () => {
    const out = { jail: JAIL, policy: POLICY, files: { jail: JAIL_FILE, filter: FILTER_FILE }, installed: false, running: false, active: false, error: null, counters: null, banned: [] };
    if (!(await io.installed())) return out;
    out.installed = true;
    try {
        out.running = await serverUp();
        if (!out.running) return { ...out, error: NOT_RUNNING };
        const s = await jailStatus();
        if (!s) return { ...out, error: lastError || "the jail is not loaded yet — the agent adds it within 10 minutes" };
        out.active = true;
        out.error = lastError;
        const { bannedList, ...counters } = s;
        out.counters = counters;
        // Ban times need fail2ban 0.11+; older ones still give the addresses.
        let banned = null;
        try {
            banned = parseBanList(await io.client(`get ${JAIL} banip --with-time`));
        } catch {
            /* older fail2ban */
        }
        if (!banned || (banned.length === 0 && bannedList.length)) banned = bannedList.map((ip) => ({ ip, at: null, until: null }));
        out.banned = banned.sort((a, b) => (b.at || 0) - (a.at || 0));
        return out;
    } catch (err) {
        return { ...out, error: err.message };
    }
};

/** Lift the ban on one address. → { ip, unbanned } */
const unban = async (ip) => {
    const addr = typeof ip === "string" ? ip.trim() : "";
    if (!net.isIP(addr)) {
        const e = new Error("Not an IP address");
        e.status = 400;
        throw e;
    }
    if (!(await io.installed())) {
        const e = new Error("fail2ban is not installed on this node");
        e.status = 409;
        throw e;
    }
    const out = await io.client(`set ${JAIL} unbanip ${addr}`);
    return { ip: addr, unbanned: parseInt(out, 10) > 0 };
};

/** At agent start, after the nginx limits. Never fatal; quiet without fail2ban. */
const startOnBoot = () => {
    ensure().catch((err) => console.warn("[Agent] fail2ban jail not installed:", err.message));
};

module.exports = {
    JAIL,
    JAIL_FILE,
    FILTER_FILE,
    POLICY,
    FAILREGEX,
    renderFilter,
    renderJail,
    setsDefaultIgnore,
    parseJailStatus,
    parseBanList,
    ensure,
    status,
    unban,
    startOnBoot,
    _io: io,
    _clientError: clientError,
};
