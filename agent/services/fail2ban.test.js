/**
 * Standalone checks for the agent's fail2ban jail (services/fail2ban.js) — no
 * test framework, no fail2ban: the renderers and parsers are pure, and ensure()
 * runs against a pretend fail2ban-client and a temporary folder.
 * Run:  node agent/services/fail2ban.test.js
 *
 * Why (2026-12-05): the nginx rate limits refuse a flooding address, but it
 * keeps costing a TLS handshake and a log line per request; the jail blocks it
 * at the firewall for a while instead.
 * Covered:
 *   - the filter catches nginx's lines for the agent's zones (bp_*) only, both
 *     requests and connections, and takes the client address from them
 *   - the jail: ports 80/443 only, the machine's own ignore list kept only
 *     when its config sets one ([DEFAULT] ignoreip — on a stock fail2ban the
 *     reference made it refuse the whole config, 2026-12-05), the panel's
 *     exempt list added, deterministic, the same file agent 1.17.0 wrote
 *   - fail2ban-client's status and ban list parsed (local times)
 *   - ensure(): skips without fail2ban; writes, tests and reloads only its own
 *     jail; an unchanged jail is not reloaded; a jail fail2ban refuses is rolled
 *     back (and a new one stopped); a stopped fail2ban only gets the files
 *   - unban(): only an IP, only this jail
 *   - POST /nginx/limits answers with the jail and who it bans
 */

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agent-f2b-test-"));
process.env.BOTS_ROOT_DIR = path.join(tmp, "bots");
process.env.SITES_ROOT_DIR = path.join(tmp, "sites");
process.env.NGINX_LIMITS_STATE_PATH = path.join(tmp, "limits.json");

const f2b = require("./fail2ban");

let failures = 0;
const test = async (name, fn) => {
    try {
        await fn();
        console.log(`  ok  ${name}`);
    } catch (err) {
        failures++;
        console.error(`  FAIL ${name}\n       ${err.stack || err.message}`);
    }
};

// fail2ban's <HOST> is far more careful; for these lines an address is enough.
// The date in front is what datepattern {^LN-BEG} takes off before failregex runs.
const filterRe = new RegExp(f2b.FAILREGEX.replace("<HOST>", "(?<host>[0-9A-Fa-f:.]+)"));
const hostOf = (line) => filterRe.exec(line.replace(/^\d{4}\/\d\d\/\d\d \d\d:\d\d:\d\d/, ""))?.groups.host ?? null;

(async () => {
    console.log("filter");

    await test("requests and connections refused by the agent's zones are caught, with the client address", () => {
        const req = '2026/12/05 10:00:00 [error] 1234#1234: *5678 limiting requests, excess: 50.120 by zone "bp_public", client: 203.0.113.7, server: panel.example.com, request: "GET /api/health HTTP/1.1", host: "panel.example.com"';
        const site = '2026/12/05 10:00:01 [error] 99#99: *1 limiting requests, excess: 300.000 by zone "bp_site", client: 2001:db8::7, server: shop.example.com, request: "GET / HTTP/2.0", host: "shop.example.com"';
        const conn = '2026/12/05 10:00:02 [error] 99#99: *2 limiting connections by zone "bp_site_conn", client: 198.51.100.9, server: shop.example.com, request: "GET /stream HTTP/1.1", host: "shop.example.com"';
        assert.strictEqual(hostOf(req), "203.0.113.7");
        assert.strictEqual(hostOf(site), "2001:db8::7");
        assert.strictEqual(hostOf(conn), "198.51.100.9");
    });

    await test("other zones, delays and other errors are not ours", () => {
        for (const line of [
            '2026/12/05 10:00:00 [error] 1#1: *1 limiting requests, excess: 5.000 by zone "their_own", client: 203.0.113.7, server: x, request: "GET / HTTP/1.1"',
            '2026/12/05 10:00:00 [warn] 1#1: *1 delaying request, excess: 0.500, by zone "bp_api", client: 203.0.113.7, server: x, request: "GET / HTTP/1.1"',
            '2026/12/05 10:00:00 [error] 1#1: *1 connect() failed (111: Connection refused) while connecting to upstream, client: 203.0.113.7, server: x',
            '2026/12/05 10:00:00 [error] 1#1: *1 limiting requests, excess: 5.000 by zone "bp_api", client: 203.0.113.7 server: x', // no comma: not nginx's shape
        ]) assert.strictEqual(hostOf(line), null, line);
    });

    await test("the filter file: definition, date pattern, nothing fail2ban would interpolate", () => {
        const s = f2b.renderFilter();
        assert.match(s, /^\[Definition\]$/m);
        assert.ok(s.includes(`failregex = ${f2b.FAILREGEX}\n`));
        assert.match(s, /^datepattern = \{\^LN-BEG\}$/m);
        assert.ok(!s.includes("%"), "a % would be read as interpolation");
        assert.strictEqual(s, f2b.renderFilter());
    });

    console.log("jail");

    await test("ports 80/443, its own filter and log, bans growing to a day, never for good", () => {
        const s = f2b.renderJail(["10.88.0.0/24", "198.51.100.4"]);
        const kv = Object.fromEntries(s.split("\n").filter((l) => /^[\w.]+ = /.test(l)).map((l) => l.split(" = ")));
        assert.match(s, /^\[bot-panel-limit\]$/m);
        assert.deepStrictEqual(
            { enabled: kv.enabled, filter: kv.filter, port: kv.port, logpath: kv.logpath, backend: kv.backend, maxretry: kv.maxretry, findtime: kv.findtime, bantime: kv.bantime, inc: kv["bantime.increment"], max: kv["bantime.maxtime"] },
            { enabled: "true", filter: "bot-panel-limit", port: "http,https", logpath: "/var/log/nginx/error.log", backend: "auto", maxretry: "50", findtime: "1m", bantime: "1h", inc: "true", max: "1d" },
        );
        assert.ok(!/^banaction/m.test(s), "the machine's own ban action is kept");
        assert.strictEqual(kv.ignoreip, "127.0.0.1/8 ::1 10.88.0.0/24 198.51.100.4");
        assert.ok(!s.includes("%"), "a stock fail2ban has no [DEFAULT] ignoreip for known/ to fall back to");
        assert.match(f2b.renderJail(["10.88.0.0/24"], true), /^ignoreip = %\(known\/ignoreip\)s 127\.0\.0\.1\/8 ::1 10\.88\.0\.0\/24$/m);
    });

    await test("deterministic; loopback not listed twice", () => {
        assert.strictEqual(f2b.renderJail(["198.51.100.4"]), f2b.renderJail(["198.51.100.4"]));
        assert.ok(f2b.renderJail(["::1", "127.0.0.1/8"]).includes("ignoreip = 127.0.0.1/8 ::1\n"));
        assert.ok(f2b.renderJail(["::1", "127.0.0.1/8"], true).includes("ignoreip = %(known/ignoreip)s 127.0.0.1/8 ::1\n"));
        assert.strictEqual(f2b.renderJail([], true).split("%").length - 1, 1, "only %(known/ignoreip)s");
    });

    await test("with the admin's list kept: byte for byte the file agent 1.17.0 wrote (no reload after the update)", () => {
        const v1170 = "# Written by the bot-panel agent (agent/services/fail2ban.js). Edits here are overwritten.\n#\n# An address the nginx rate limits refuse 50 times within 1m is shut out of ports\n# 80/443 for 1h; again, longer each time, up to 1d. SSH and the agent port are never\n# blocked by this jail. Never banned: what this machine's fail2ban already ignores, loopback,\n# every node of the panel and the WireGuard overlay.\n[bot-panel-limit]\nenabled = true\nfilter = bot-panel-limit\nlogpath = /var/log/nginx/error.log\nbackend = auto\nport = http,https\nmaxretry = 50\nfindtime = 1m\nbantime = 1h\nbantime.increment = true\nbantime.maxtime = 1d\nignoreip = %(known/ignoreip)s 127.0.0.1/8 ::1 10.88.0.0/24 198.51.100.4\n";
        assert.strictEqual(f2b.renderJail(["10.88.0.0/24", "198.51.100.4"], true), v1170);
    });

    // Ubuntu's jail.conf (0.11.2 and 1.0.2): the list is there only as a comment.
    const STOCK = "[INCLUDES]\nbefore = paths-debian.conf\n\n[DEFAULT]\n#\n# \"ignoreself\" specifies whether the local resp. own IP addresses should be ignored\n#ignoreself = true\n#ignoreip = 127.0.0.1/8 ::1\nignorecommand =\nbantime  = 10m\n\n[sshd]\nport    = ssh\n";
    const DEBIAN = "[sshd]\nbackend = systemd\nenabled = true\n";

    await test("[DEFAULT] ignoreip: found only as an option of [DEFAULT], in any of the files", () => {
        assert.strictEqual(f2b.setsDefaultIgnore([STOCK, DEBIAN]), false, "stock: commented out only");
        assert.strictEqual(f2b.setsDefaultIgnore([STOCK, DEBIAN, "[DEFAULT]\nignoreip = 127.0.0.1/8 ::1 192.0.2.10\n"]), true, "an admin file");
        assert.strictEqual(f2b.setsDefaultIgnore([STOCK, null, "[DEFAULT]\nIgnoreIP: 192.0.2.10\n"]), true, "case and ':' as fail2ban reads them; unreadable file skipped");
        assert.strictEqual(f2b.setsDefaultIgnore([STOCK, "[sshd]\nignoreip = 192.0.2.10\n"]), false, "one jail's own list is not known/ to ours");
        assert.strictEqual(f2b.setsDefaultIgnore(["[DEFAULT]\n; ignoreip = 192.0.2.10\n# ignoreip = 192.0.2.11\n"]), false, "comments");
        assert.strictEqual(f2b.setsDefaultIgnore(["[sshd]\nenabled = true\n[DEFAULT]\nignoreip =\n"]), true, "a later [DEFAULT], even empty");
        assert.strictEqual(f2b.setsDefaultIgnore(["ignoreip = 192.0.2.10\n"]), false, "no section (fail2ban refuses such a file anyway)");
        assert.strictEqual(f2b.setsDefaultIgnore([]), false);
    });

    await test("the files read: jail.conf, jail.d/*.conf, jail.local, jail.d/*.local — never ours, nor other names", () => {
        const cfg = path.join(tmp, "cfg");
        fs.mkdirSync(path.join(cfg, "jail.d"), { recursive: true });
        fs.writeFileSync(path.join(cfg, "jail.conf"), "jail.conf");
        fs.writeFileSync(path.join(cfg, "jail.local"), "jail.local");
        for (const f of ["defaults-debian.conf", "99-admin.conf", "bot-panel.conf", "z.local", "old.conf.bak"]) fs.writeFileSync(path.join(cfg, "jail.d", f), f);
        const io = f2b._io;
        const keep = { configDir: io.configDir, jailFile: io.jailFile };
        io.configDir = cfg;
        io.jailFile = `${cfg}/jail.d/bot-panel.conf`;
        try {
            assert.deepStrictEqual(io.jailConfigs(), ["jail.conf", "99-admin.conf", "defaults-debian.conf", "jail.local", "z.local"]);
        } finally {
            Object.assign(io, keep);
        }
    });

    console.log("fail2ban-client output");

    await test("jail status counters and the address list", () => {
        const out = [
            "Status for the jail: bot-panel-limit",
            "|- Filter",
            "|  |- Currently failed:\t3",
            "|  |- Total failed:\t1204",
            "|  `- File list:\t/var/log/nginx/error.log",
            "`- Actions",
            "   |- Currently banned:\t2",
            "   |- Total banned:\t7",
            "   `- Banned IP list:\t203.0.113.7 2001:db8::7",
        ].join("\n");
        assert.deepStrictEqual(f2b.parseJailStatus(out), { currentlyFailed: 3, totalFailed: 1204, currentlyBanned: 2, totalBanned: 7, bannedList: ["203.0.113.7", "2001:db8::7"] });
        assert.deepStrictEqual(f2b.parseJailStatus("`- Banned IP list:\t").bannedList, []);
    });

    await test("ban list with times, read in the machine's local time", () => {
        const out = "203.0.113.7 \t2026-12-05 10:00:00 + 3600 = 2026-12-05 11:00:00\n2001:db8::7 \t2026-12-05 09:30:00 + 7200 = 2026-12-05 11:30:00\nnot-an-ip \t2026-12-05 09:30:00 + 7200 = 2026-12-05 11:30:00\n";
        const at = new Date("2026-12-05T10:00:00").getTime();
        assert.deepStrictEqual(f2b.parseBanList(out), [
            { ip: "203.0.113.7", at, until: at + 3600_000 },
            { ip: "2001:db8::7", at: new Date("2026-12-05T09:30:00").getTime(), until: new Date("2026-12-05T11:30:00").getTime() },
        ]);
        assert.strictEqual(f2b.parseBanList("203.0.113.7 \t2026-12-05 10:00:00 + -1 = 9999-12-31 23:59:59")[0].until, null);
        assert.deepStrictEqual(f2b.parseBanList(""), []);
    });

    await test("an error reads the same every time (fail2ban's time and pid dropped); sudo refusals named", () => {
        // What `fail2ban-client -t` printed on a node whose admin left a jail.d file without a section.
        const at = (t, pid) => Object.assign(new Error("Command failed"), {
            stderr: `file: '/etc/fail2ban/jail.d/x.conf', line: 1\n'ignoreip = 127.0.0.1/8\\n'\n2026-12-04 17:50:${t},175 fail2ban                [${pid}]: ERROR   ERROR: test configuration failed\n`,
        });
        const a = f2b._clientError(at("06", 593864)).message;
        assert.strictEqual(a, f2b._clientError(at("59", 12)).message);
        assert.strictEqual(a, "file: '/etc/fail2ban/jail.d/x.conf', line: 1 | 'ignoreip = 127.0.0.1/8\\n' | ERROR ERROR: test configuration failed");
        const sudo = f2b._clientError(Object.assign(new Error("x"), { stderr: "sudo: a password is required\n" }));
        assert.strictEqual(sudo.sudo, true);
        assert.match(sudo.message, /may not run fail2ban-client through sudo/);
    });

    console.log("ensure / status / unban against a pretend fail2ban");

    const io = f2b._io;
    const real = { ...io };
    const dir = path.join(tmp, "etc");
    fs.mkdirSync(dir, { recursive: true });
    io.jailFile = path.join(dir, "bot-panel.conf");
    io.filterFile = path.join(dir, "bot-panel-limit.conf");
    io.errorLog = path.join(dir, "error.log");
    fs.writeFileSync(io.errorLog, "");
    io.putFile = async (dest, content) => fs.writeFileSync(dest, content);
    io.removeFile = async (file) => fs.rmSync(file, { force: true });

    // The pretend fail2ban-client: what it was asked, and how it answers.
    let calls = [];
    let pretend;
    const reset = (over = {}) => {
        calls = [];
        pretend = { installed: true, running: true, jailLoaded: false, testFails: null, reloadFails: null, sudo: false, banned: "", unbanned: "1", configs: [STOCK, DEBIAN], ...over };
    };
    io.installed = async () => pretend.installed;
    io.jailConfigs = () => pretend.configs;
    io.client = async (args) => {
        calls.push(args);
        if (pretend.sudo) {
            const e = new Error("the agent's user may not run fail2ban-client through sudo");
            e.sudo = true;
            throw e;
        }
        if (args === "ping") {
            if (!pretend.running) throw new Error("Failed to access socket path: /var/run/fail2ban/fail2ban.sock. Is fail2ban running?");
            return "Server replied: pong";
        }
        if (args === "-t") {
            if (pretend.testFails) throw new Error(pretend.testFails);
            return "OK: configuration test is successful";
        }
        if (args === "status bot-panel-limit") {
            if (!pretend.jailLoaded) throw new Error("Sorry but the jail 'bot-panel-limit' does not exist");
            return "|  |- Currently failed:\t0\n|  |- Total failed:\t0\n   |- Currently banned:\t1\n   |- Total banned:\t1\n   `- Banned IP list:\t203.0.113.7";
        }
        if (args === "reload --if-exists bot-panel-limit") {
            if (pretend.reloadFails) throw new Error(pretend.reloadFails);
            pretend.jailLoaded = true;
            return "OK";
        }
        if (args === "stop bot-panel-limit") {
            pretend.jailLoaded = false;
            return "Jail stopped";
        }
        if (args === "get bot-panel-limit banip --with-time") return pretend.banned;
        if (args.startsWith("set bot-panel-limit unbanip ")) return pretend.unbanned;
        throw new Error(`unexpected: fail2ban-client ${args}`);
    };
    const files = () => ({ jail: fs.existsSync(io.jailFile) ? fs.readFileSync(io.jailFile, "utf8") : null, filter: fs.existsSync(io.filterFile) ? fs.readFileSync(io.filterFile, "utf8") : null });
    const clear = () => { fs.rmSync(io.jailFile, { force: true }); fs.rmSync(io.filterFile, { force: true }); };

    await test("no fail2ban: nothing written, nothing asked, no error", async () => {
        reset({ installed: false });
        clear();
        const r = await f2b.ensure({ trusted: ["198.51.100.4"] });
        assert.deepStrictEqual(r, { installed: false, running: false, active: false, changed: false, error: null });
        assert.deepStrictEqual(files(), { jail: null, filter: null });
        assert.deepStrictEqual(calls, []);
    });

    await test("first time: both files written, the config tested, only this jail reloaded", async () => {
        reset();
        clear();
        const r = await f2b.ensure({ trusted: ["198.51.100.4"] });
        assert.deepStrictEqual(r, { installed: true, running: true, active: true, changed: true, error: null });
        assert.deepStrictEqual(files(), { jail: f2b.renderJail(["198.51.100.4"]), filter: f2b.renderFilter() });
        assert.deepStrictEqual(calls, ["ping", "status bot-panel-limit", "-t", "reload --if-exists bot-panel-limit", "status bot-panel-limit"]);
    });

    await test("unchanged and running: nothing written, no reload", async () => {
        reset({ jailLoaded: true });
        const mtime = fs.statSync(io.jailFile).mtimeMs;
        const r = await f2b.ensure({ trusted: ["198.51.100.4"] });
        assert.deepStrictEqual(r, { installed: true, running: true, active: true, changed: false, error: null });
        assert.deepStrictEqual(calls, ["ping", "status bot-panel-limit"]);
        assert.strictEqual(fs.statSync(io.jailFile).mtimeMs, mtime);
    });

    await test("unchanged but not loaded (fail2ban restarted without it): reloaded, files untouched", async () => {
        reset({ jailLoaded: false });
        const r = await f2b.ensure({ trusted: ["198.51.100.4"] });
        assert.strictEqual(r.active, true);
        assert.deepStrictEqual(calls, ["ping", "status bot-panel-limit", "reload --if-exists bot-panel-limit", "status bot-panel-limit"]);
    });

    await test("a new exempt list: rewritten and reloaded", async () => {
        reset({ jailLoaded: true });
        const r = await f2b.ensure({ trusted: ["198.51.100.4", "198.51.100.5"] });
        assert.strictEqual(r.changed, true);
        assert.match(files().jail, /ignoreip = .* 198\.51\.100\.4 198\.51\.100\.5$/m);
        assert.ok(calls.includes("reload --if-exists bot-panel-limit"));
    });

    await test("fail2ban refuses the config: the files go back, nothing reloaded", async () => {
        reset({ jailLoaded: true, testFails: "ERROR  No section: 'Definition'" });
        const before = files();
        const r = await f2b.ensure({ trusted: ["203.0.113.99"] });
        assert.strictEqual(r.active, true, "the running jail stays as it was");
        assert.match(r.error, /rejected the jail: ERROR {2}No section/);
        assert.deepStrictEqual(files(), before);
        assert.ok(!calls.includes("reload --if-exists bot-panel-limit"));
    });

    await test("a new jail fail2ban cannot load: files removed and the jail stopped", async () => {
        reset({ jailLoaded: false, reloadFails: "ERROR  Failed during configuration: Have not found any log file" });
        clear();
        const r = await f2b.ensure({ trusted: [] });
        assert.match(r.error, /could not load the jail/);
        assert.deepStrictEqual(files(), { jail: null, filter: null });
        assert.strictEqual(calls.at(-1), "stop bot-panel-limit");
        assert.strictEqual(r.active, false);
    });

    await test("fail2ban stopped: the files are written (read when it starts), and it says so", async () => {
        reset({ running: false });
        clear();
        const r = await f2b.ensure({ trusted: [] });
        assert.deepStrictEqual({ running: r.running, active: r.active, changed: r.changed }, { running: false, active: false, changed: true });
        assert.match(r.error, /not running/);
        assert.notStrictEqual(files().jail, null);
        assert.ok(!calls.some((c) => c.startsWith("reload")));
    });

    await test("not allowed through sudo: said plainly, nothing written", async () => {
        reset({ sudo: true });
        clear();
        const r = await f2b.ensure({ trusted: [] });
        assert.match(r.error, /may not run fail2ban-client through sudo/);
        assert.deepStrictEqual(files(), { jail: null, filter: null });
    });

    await test("no nginx error log: nothing to watch, nothing written", async () => {
        reset();
        clear();
        fs.rmSync(io.errorLog);
        const r = await f2b.ensure({ trusted: [] });
        assert.match(r.error, /nothing to watch/);
        assert.deepStrictEqual(files(), { jail: null, filter: null });
        fs.writeFileSync(io.errorLog, "");
    });

    await test("without a list: the one the nginx limits keep", async () => {
        fs.writeFileSync(process.env.NGINX_LIMITS_STATE_PATH, JSON.stringify({ trusted: ["10.88.0.0/24"] }));
        reset({ jailLoaded: true });
        await f2b.ensure();
        assert.match(files().jail, /^ignoreip = 127\.0\.0\.1\/8 ::1 10\.88\.0\.0\/24$/m);
    });

    await test("the admin adds a [DEFAULT] list: kept from the next push on; taken away: dropped again", async () => {
        const admin = "[DEFAULT]\nignoreip = 127.0.0.1/8 ::1 192.0.2.10\n";
        reset({ jailLoaded: true, configs: [STOCK, DEBIAN, admin] });
        let r = await f2b.ensure({ trusted: ["10.88.0.0/24"] });
        assert.strictEqual(r.changed, true);
        assert.match(files().jail, /^ignoreip = %\(known\/ignoreip\)s 127\.0\.0\.1\/8 ::1 10\.88\.0\.0\/24$/m);
        assert.deepStrictEqual(calls, ["ping", "status bot-panel-limit", "-t", "reload --if-exists bot-panel-limit", "status bot-panel-limit"]);

        reset({ jailLoaded: true, configs: [STOCK, DEBIAN, admin] });
        r = await f2b.ensure({ trusted: ["10.88.0.0/24"] });
        assert.strictEqual(r.changed, false, "unchanged: no reload");

        // Left in place, the reference would stop fail2ban at its next start.
        reset({ jailLoaded: true, configs: [STOCK, DEBIAN] });
        r = await f2b.ensure({ trusted: ["10.88.0.0/24"] });
        assert.strictEqual(r.changed, true);
        assert.ok(!files().jail.includes("known/"));
        assert.ok(calls.includes("reload --if-exists bot-panel-limit"));
    });

    await test("status: counters and bans, newest first", async () => {
        reset({ jailLoaded: true, banned: "203.0.113.7 \t2026-12-05 09:00:00 + 3600 = 2026-12-05 10:00:00\n198.51.100.20 \t2026-12-05 09:30:00 + 3600 = 2026-12-05 10:30:00" });
        const s = await f2b.status();
        assert.deepStrictEqual({ installed: s.installed, running: s.running, active: s.active }, { installed: true, running: true, active: true });
        assert.deepStrictEqual(s.banned.map((b) => b.ip), ["198.51.100.20", "203.0.113.7"]);
        assert.strictEqual(s.counters.currentlyBanned, 1);
        assert.deepStrictEqual(s.policy, f2b.POLICY);
    });

    await test("status: a fail2ban without ban times still lists the addresses", async () => {
        reset({ jailLoaded: true });
        const client = io.client;
        io.client = async (args) => {
            if (args.includes("--with-time")) throw new Error("Invalid command");
            return client(args);
        };
        const s = await f2b.status();
        io.client = client;
        assert.deepStrictEqual(s.banned, [{ ip: "203.0.113.7", at: null, until: null }]);
    });

    await test("status: not installed / stopped / jail not loaded", async () => {
        reset({ installed: false });
        assert.deepStrictEqual(((s) => [s.installed, s.active, s.banned])(await f2b.status()), [false, false, []]);
        reset({ running: false });
        assert.match((await f2b.status()).error, /not running/);
        reset({ jailLoaded: false });
        const s = await f2b.status();
        assert.strictEqual(s.active, false);
        assert.ok(s.error);
    });

    await test("unban: an IP only, this jail only", async () => {
        reset({ jailLoaded: true });
        assert.deepStrictEqual(await f2b.unban(" 203.0.113.7 "), { ip: "203.0.113.7", unbanned: true });
        assert.deepStrictEqual(calls, ["set bot-panel-limit unbanip 203.0.113.7"]);
        reset({ unbanned: "0" });
        assert.strictEqual((await f2b.unban("2001:db8::7")).unbanned, false);
        for (const bad of ["203.0.113.7; reboot", "", "example.com", undefined, ["203.0.113.7"]]) {
            reset();
            await assert.rejects(f2b.unban(bad), (e) => e.status === 400);
            assert.deepStrictEqual(calls, []);
        }
        reset({ installed: false });
        await assert.rejects(f2b.unban("203.0.113.7"), (e) => e.status === 409);
    });

    console.log("routes");

    const express = require("express");
    const app = express();
    app.use(express.json());
    app.use("/nginx", require("../routes/nginx"));
    app.use("/fail2ban", require("../routes/fail2ban"));
    app.use((err, req, res, _next) => res.status(err.status || 500).json({ error: err.message }));
    const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
    const call = (method, url, body) => new Promise((resolve, reject) => {
        const data = body === undefined ? "" : JSON.stringify(body);
        const req = http.request({ host: "127.0.0.1", port: server.address().port, path: url, method, headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data) } }, (res) => {
            let s = "";
            res.on("data", (d) => (s += d)).on("end", () => resolve({ status: res.statusCode, body: JSON.parse(s || "{}") }));
        });
        req.on("error", reject);
        req.end(data);
    });

    if (!fs.existsSync("/etc/nginx/sites-enabled")) {
        await test("POST /nginx/limits sets the jail up with the same list and says who is banned", async () => {
            reset({ jailLoaded: true, banned: "203.0.113.7 \t2026-12-05 09:00:00 + 3600 = 2026-12-05 10:00:00" });
            const r = await call("POST", "/nginx/limits", { trusted: ["10.88.0.0/24", "198.51.100.4"] });
            assert.strictEqual(r.status, 200, JSON.stringify(r.body));
            assert.match(files().jail, /ignoreip = .* 10\.88\.0\.0\/24 198\.51\.100\.4$/m);
            assert.strictEqual(r.body.fail2ban.active, true);
            assert.deepStrictEqual(r.body.fail2ban.banned.map((b) => b.ip), ["203.0.113.7"]);
        });

        await test("POST /nginx/limits on a node without fail2ban: banned is empty, nothing fails", async () => {
            reset({ installed: false });
            const r = await call("POST", "/nginx/limits", { trusted: [] });
            assert.strictEqual(r.status, 200);
            assert.deepStrictEqual(r.body.fail2ban, { installed: false, running: false, active: false, changed: false, error: null, banned: [] });
        });
    } else {
        console.log("  --  skipped: this machine has nginx; POST /nginx/limits would write to it");
    }

    await test("GET /fail2ban and POST /fail2ban/unban", async () => {
        reset({ jailLoaded: true });
        const s = await call("GET", "/fail2ban");
        assert.strictEqual(s.status, 200);
        assert.strictEqual(s.body.jail, "bot-panel-limit");
        assert.deepStrictEqual((await call("POST", "/fail2ban/unban", { ip: "203.0.113.7" })).body, { ip: "203.0.113.7", unbanned: true });
        const bad = await call("POST", "/fail2ban/unban", { ip: "1.2.3.4 && reboot" });
        assert.strictEqual(bad.status, 400);
    });

    server.close();
    Object.assign(io, real);
    fs.rmSync(tmp, { recursive: true, force: true });

    if (failures) {
        console.error(`\n${failures} check(s) failed`);
        process.exit(1);
    }
    console.log("\nall checks passed");
})();
