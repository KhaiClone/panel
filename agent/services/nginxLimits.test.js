/**
 * Standalone checks for the per-address rate limits the agent puts in nginx
 * (services/nginxLimits.js + the vhosts of services/nginx.js) — no test
 * framework, no nginx: the renderers are pure, and on a machine without
 * /etc/nginx ensure() reports "not installed" without touching anything.
 * Run:  node agent/services/nginxLimits.test.js
 *
 * Why (2026-12-04): nothing limited how fast one address could call the panel
 * or a customer site — no CDN, no limit_req, no Express limiter.
 * Covered:
 *   - the exempt list only takes IPs / narrow ranges (it is written into nginx)
 *   - the zones file is deterministic and always exempts loopback
 *   - site vhosts: the include after every server_name when on and installed,
 *     the off marker when the owner turned it off, nothing while not installed
 *   - patching vhosts from before: every server block, certbot's too, once only
 *   - the panel's vhost: zones per path, polling paths left under /api/, the
 *     JSON 429, and no zone named at all while the limits are not installed
 *   - POST /nginx/limits refuses a bad list and answers on a node without nginx
 */

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agent-limits-"));
process.env.BOTS_ROOT_DIR = path.join(tmp, "bots");
process.env.SITES_ROOT_DIR = path.join(tmp, "sites");
process.env.NGINX_LIMITS_STATE_PATH = path.join(tmp, "limits.json");

const limits = require("./nginxLimits");
const nginx = require("./nginx");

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

const INCLUDE = `include ${limits.SITE_SNIPPET};`;
const count = (s, needle) => s.split(needle).length - 1;
const balanced = (s) => assert.strictEqual(count(s, "{"), count(s, "}"), "braces do not balance");

(async () => {
    console.log("validTrusted");

    await test("IPs and narrow ranges pass, sorted and without duplicates", () => {
        const r = limits.validTrusted(["10.88.0.0/24", "203.0.113.7", " 203.0.113.7 ", "2001:DB8::1", "2001:db8::/64"]);
        assert.strictEqual(r.error, undefined);
        assert.deepStrictEqual(r.list, ["10.88.0.0/24", "2001:db8::/64", "2001:db8::1", "203.0.113.7"]);
    });

    await test("anything else is refused — hostnames, wide ranges, nginx syntax", () => {
        for (const bad of [["panel.example.com"], ["10.0.0.0/8"], ["0.0.0.0/0"], ["::/0"], ["1.2.3.4; deny all"], ["1.2.3.4/24/1"], [42], "1.2.3.4"]) {
            assert.ok(limits.validTrusted(bad).error, `accepted ${JSON.stringify(bad)}`);
        }
        assert.ok(limits.validTrusted(new Array(257).fill("1.2.3.4")).error);
    });

    console.log("renderZones / renderSiteSnippet");

    await test("the zones file is deterministic and always exempts loopback", () => {
        const a = limits.renderZones(["10.88.0.0/24", "203.0.113.7"]);
        assert.strictEqual(a, limits.renderZones(["10.88.0.0/24", "203.0.113.7"]));
        for (const line of ["127.0.0.0/8 1;", "::1 1;", "10.88.0.0/24 1;", "203.0.113.7 1;"]) assert.ok(a.includes(line), line);
        for (const zone of ["zone=bp_api:", "zone=bp_auth:", "zone=bp_public:", "zone=bp_site:", "zone=bp_conn:", "zone=bp_site_conn:"]) {
            assert.ok(a.includes(zone), zone);
        }
        assert.ok(a.includes(`rate=${limits.LIMITS.api.rate}`) && a.includes(`rate=${limits.LIMITS.auth.rate}`));
        // loopback sent again by the panel is not listed twice (nginx refuses duplicates in geo)
        assert.strictEqual(count(limits.renderZones(["127.0.0.0/8", "::1"]), "127.0.0.0/8 1;"), 1);
        assert.strictEqual(count(limits.renderZones(["127.0.0.0/8", "::1"]), "::1 1;"), 1);
        balanced(a);
    });

    await test("the site snippet limits per address and answers 429", () => {
        const s = limits.renderSiteSnippet();
        assert.ok(s.includes(`limit_req zone=bp_site burst=${limits.LIMITS.site.burst} nodelay;`));
        assert.ok(s.includes(`limit_conn bp_site_conn ${limits.LIMITS.siteConn};`));
        assert.ok(s.includes("limit_req_status 429;") && s.includes("limit_conn_status 429;"));
    });

    console.log("site vhosts (nginx.buildConfig)");

    const blocks = (conf) => conf.split(/\n(?=server \{)/).map((b) => b.trim()).filter(Boolean);
    const siteOpts = {
        api: { mode: "api", port: 3002, apiPort: 7149, domain: "api.example.com" },
        fullstack: { mode: "fullstack", port: 3002, apiPort: 7149, distFolder: "/x/dist", domain: "a.example.com" },
        static: { mode: "static", distFolder: "/x/site", domain: "s.example.com" },
    };

    await test("on and installed → the include right after server_name in every block", () => {
        for (const [mode, opts] of Object.entries(siteOpts)) {
            const conf = nginx.buildConfig({ ...opts, rateLimit: true, limitsReady: true });
            for (const b of blocks(conf)) {
                assert.match(b, new RegExp(`server_name [^;]+;\\n\\s+${INCLUDE.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}`), `${mode}: ${b}`);
            }
            assert.strictEqual(count(conf, INCLUDE), blocks(conf).length, mode);
        }
    });

    await test("turned off → the marker and no include; not installed → neither", () => {
        for (const opts of Object.values(siteOpts)) {
            const off = nginx.buildConfig({ ...opts, rateLimit: false, limitsReady: true });
            assert.ok(!off.includes(INCLUDE));
            assert.strictEqual(count(off, limits.OFF_MARK), blocks(off).length);
            const notYet = nginx.buildConfig({ ...opts, rateLimit: true, limitsReady: false });
            assert.ok(!notYet.includes(INCLUDE) && !notYet.includes(limits.OFF_MARK));
        }
    });

    console.log("addSiteInclude (vhosts from before the limits)");

    await test("every server block of a plain vhost gets the include, once", () => {
        const before = nginx.buildConfig({ ...siteOpts.api, limitsReady: false });
        const after = limits.addSiteInclude(before);
        assert.strictEqual(count(after, INCLUDE), 2);
        assert.strictEqual(limits.addSiteInclude(after), null, "patched twice");
        // what the renderer itself writes when installed
        assert.strictEqual(after, nginx.buildConfig({ ...siteOpts.api, rateLimit: true, limitsReady: true }));
    });

    await test("a vhost certbot edited: its blocks all get it, nothing else moves", () => {
        const certbot = [
            "server {",
            "    listen 3002;",
            "    server_name _;",
            "    location / { proxy_pass http://127.0.0.1:7149; }",
            "}",
            "server {",
            "    server_name api.example.com;",
            "    location / { proxy_pass http://127.0.0.1:7149; }",
            "    listen 443 ssl; # managed by Certbot",
            "    ssl_certificate /etc/letsencrypt/live/api.example.com/fullchain.pem; # managed by Certbot",
            "}",
            "server {",
            "    if ($host = api.example.com) {",
            "        return 301 https://$host$request_uri;",
            "    } # managed by Certbot",
            "    listen 80;",
            "    server_name api.example.com;",
            "    return 404; # managed by Certbot",
            "}",
            "",
        ].join("\n");
        const after = limits.addSiteInclude(certbot);
        assert.strictEqual(count(after, INCLUDE), 3);
        assert.strictEqual(after.replace(new RegExp(`\\n\\s+${INCLUDE.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}`, "g"), ""), certbot);
        balanced(after);
    });

    await test("a site turned off, or a file without server_name, is left alone", () => {
        assert.strictEqual(limits.addSiteInclude(nginx.buildConfig({ ...siteOpts.api, rateLimit: false, limitsReady: true })), null);
        assert.strictEqual(limits.addSiteInclude("# nothing here\n"), null);
    });

    console.log("the panel's vhost (nginx.buildPanelSites)");

    const sites = [
        { domain: "panel.example.com", mode: "proxy", port: 1975 },
        { domain: "panel-b.example.com", mode: "redirect", to: "https://panel.example.com" },
    ];
    const ctx = (limitsOn, certs = new Set(["panel.example.com"])) => ({ certs, options: true, dhparam: true, limits: limitsOn });
    // The server block of the proxied panel (443 with a certificate).
    const panelBlock = (out) => blocks(out).find((b) => b.includes("listen 443 ssl;"));
    const location = (block, match) => {
        const i = block.indexOf(`location ${match} {`);
        assert.ok(i >= 0, `no location ${match}`);
        return block.slice(i, block.indexOf("\n    }", i));
    };

    await test("each path gets its zone; the app's files only the connection limit", () => {
        const b = panelBlock(nginx.buildPanelSites(sites, ctx(true)));
        const L = limits.LIMITS;
        assert.ok(!location(b, "/").includes("limit_req"));
        assert.ok(location(b, "/api/").includes(`limit_req zone=bp_api burst=${L.api.burst} nodelay;`));
        for (const m of ["= /api/auth/login", "= /api/auth/discord", "= /api/auth/discord/start", "= /api/cli-access/login"]) {
            assert.ok(location(b, m).includes(`limit_req zone=bp_auth burst=${L.auth.burst} nodelay;`), m);
        }
        for (const m of ["= /api/health", "/api/public/", "/api/join/", "/api/node-removal/"]) {
            assert.ok(location(b, m).includes(`limit_req zone=bp_public burst=${L.public.burst} nodelay;`), m);
        }
        // every location still reaches the panel, WebSocket and SSE included
        assert.strictEqual(count(b, "proxy_pass http://127.0.0.1:1975;"), 10);
        assert.strictEqual(count(b, "proxy_read_timeout 3600s;"), 10);
        assert.strictEqual(count(b, "proxy_set_header Upgrade $http_upgrade;"), 10);
        assert.ok(b.includes(`limit_conn bp_conn ${L.panelConn};`));
        balanced(b);
    });

    await test("the polling paths are not exact matches — they stay under /api/", () => {
        const b = panelBlock(nginx.buildPanelSites(sites, ctx(true)));
        for (const p of ["/api/auth/login/pending", "/api/auth/verify", "/api/cli-access/login/poll"]) {
            assert.ok(!b.includes(`location = ${p}`) && !b.includes(`location ${p}`), p);
        }
    });

    await test("a refused request gets the JSON every /api error has", () => {
        const b = panelBlock(nginx.buildPanelSites(sites, ctx(true)));
        assert.ok(b.includes("error_page 429 = @bp_too_many;"));
        assert.ok(b.includes("limit_req_status 429;") && b.includes("limit_conn_status 429;"));
        const named = location(b, "@bp_too_many");
        assert.ok(named.includes("default_type application/json;"));
        const json = /return 429 '([^']+)';/.exec(named)[1];
        assert.strictEqual(JSON.parse(json).error, "Too many requests - try again in a moment");
    });

    await test("not installed → no zone is named (nginx -t would fail every reload on the node)", () => {
        for (const certs of [new Set(), new Set(["panel.example.com"])]) {
            const out = nginx.buildPanelSites(sites, ctx(false, certs));
            assert.ok(!/limit_req|limit_conn|bp_|error_page 429/.test(out), out);
            assert.strictEqual(count(out, "proxy_pass http://127.0.0.1:1975;"), 1);
        }
    });

    await test("the timeouts and upload size are on the proxied server either way; redirects get nothing", () => {
        for (const on of [true, false]) {
            const out = nginx.buildPanelSites(sites, ctx(on));
            const b = panelBlock(out);
            for (const d of ["client_max_body_size 30m;", "client_header_timeout 15s;", "client_body_timeout 30s;"]) {
                assert.strictEqual(count(b, d), 1, d);
            }
            const redirect = blocks(out).find((x) => x.includes("panel-b.example.com"));
            assert.ok(!/limit_|client_/.test(redirect), redirect);
        }
    });

    console.log("ensure / POST /nginx/limits on a machine without nginx");

    const hasNginx = fs.existsSync("/etc/nginx/sites-enabled");

    if (!hasNginx) {
        await test("ensure: not installed, nothing written but the exempt list", async () => {
            const r = await limits.ensure({ trusted: ["203.0.113.7"] });
            assert.deepStrictEqual({ ready: r.ready, changed: r.changed }, { ready: false, changed: false });
            assert.match(r.error, /not installed/);
            assert.deepStrictEqual(JSON.parse(fs.readFileSync(process.env.NGINX_LIMITS_STATE_PATH, "utf8")).trusted, ["203.0.113.7"]);
            assert.deepStrictEqual(limits.status().trusted, ["203.0.113.7"]);
            assert.strictEqual(await limits.readyForVhost(), false);
            assert.deepStrictEqual(await limits.patchSites(), { patched: [], error: null });
        });
    } else {
        console.log("  --  skipped: this machine has nginx; ensure() would write to it");
    }

    const express = require("express");
    const app = express();
    app.use(express.json());
    app.use("/nginx", require("../routes/nginx"));
    app.use((err, req, res, _next) => res.status(500).json({ error: err.message }));
    const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
    const call = (method, body) => new Promise((resolve, reject) => {
        const data = body === undefined ? "" : JSON.stringify(body);
        const req = http.request({ host: "127.0.0.1", port: server.address().port, path: "/nginx/limits", method, headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data) } }, (res) => {
            let s = "";
            res.on("data", (d) => (s += d)).on("end", () => resolve({ status: res.statusCode, body: JSON.parse(s || "{}") }));
        });
        req.on("error", reject);
        req.end(data);
    });

    await test("a list with a hostname or a wide range is refused, and not kept", async () => {
        const before = fs.readFileSync(process.env.NGINX_LIMITS_STATE_PATH, "utf8");
        const r = await call("POST", { trusted: ["10.0.0.0/8"] });
        assert.strictEqual(r.status, 400);
        assert.match(r.body.error, /too wide/);
        assert.strictEqual((await call("POST", {})).status, 400);
        assert.strictEqual(fs.readFileSync(process.env.NGINX_LIMITS_STATE_PATH, "utf8"), before);
    });

    if (!hasNginx) {
        await test("a valid list is kept and answered with the node's state", async () => {
            const r = await call("POST", { trusted: ["10.88.0.0/24", "198.51.100.4"] });
            assert.strictEqual(r.status, 200, JSON.stringify(r.body));
            assert.deepStrictEqual({ ready: r.body.ready, patched: r.body.patched }, { ready: false, patched: [] });
            const s = await call("GET");
            assert.deepStrictEqual(s.body.trusted, ["10.88.0.0/24", "198.51.100.4"]);
            assert.strictEqual(s.body.ready, false);
        });
    }

    server.close();

    console.log("ensure / patchSites against a pretend nginx (temporary folder)");

    // The files go to a temporary /etc/nginx; `nginx -t` fails when told to,
    // or when a site's own directives clash with the include (like nginx does
    // with a duplicate limit_req_status).
    const etc = path.join(tmp, "etc-nginx");
    const io = limits._io;
    Object.assign(io, {
        sitesEnabled: path.join(etc, "sites-enabled"),
        zonesFile: path.join(etc, "sites-enabled", "00-bot-panel-limits.conf"),
        snippetsDir: path.join(etc, "snippets"),
        siteSnippet: path.join(etc, "snippets", "bot-panel-site-limits.conf"),
    });
    fs.mkdirSync(io.sitesEnabled, { recursive: true });
    let nginxBroken = false;
    let reloads = 0;
    let writes = 0;
    Object.assign(io, {
        putFile: async (f, c) => { writes++; fs.writeFileSync(f, c); },
        removeFile: async (f) => fs.rmSync(f, { force: true }),
        mkdir: async (d) => fs.mkdirSync(d, { recursive: true }),
        reload: async () => { reloads++; },
        nginxTest: async () => {
            if (nginxBroken) return "nginx: [emerg] pretend failure";
            for (const f of fs.readdirSync(io.sitesEnabled)) {
                const c = fs.readFileSync(path.join(io.sitesEnabled, f), "utf8");
                if (c.includes(INCLUDE) && c.includes("limit_req_status")) return `nginx: [emerg] "limit_req_status" directive is duplicate in ${f}`;
            }
            return null;
        },
    });
    const read = (f) => (fs.existsSync(f) ? fs.readFileSync(f, "utf8") : null);
    const site = (name, extra = "") => {
        const conf = nginx.buildConfig({ mode: "api", port: 3002, apiPort: 7149, domain: `${name}.example.com`, extraConfig: extra, limitsReady: false });
        fs.writeFileSync(path.join(io.sitesEnabled, `panel-${name}.conf`), conf);
        return conf;
    };

    await test("first run: both files written, nginx reloaded once; the same again changes nothing", async () => {
        const r = await limits.ensure({ trusted: ["203.0.113.7"] });
        assert.deepStrictEqual({ ready: r.ready, changed: r.changed, error: r.error }, { ready: true, changed: true, error: null });
        assert.strictEqual(read(io.zonesFile), limits.renderZones(["203.0.113.7"]));
        assert.strictEqual(read(io.siteSnippet), limits.renderSiteSnippet());
        assert.strictEqual(reloads, 1);
        const w = writes;
        const again = await limits.ensure({ trusted: ["203.0.113.7"] });
        assert.deepStrictEqual({ ready: again.ready, changed: again.changed }, { ready: true, changed: false });
        assert.strictEqual(await limits.readyForVhost(), true);
        assert.deepStrictEqual([writes, reloads], [w, 1]);
    });

    await test("a new list rewrites the zones; one nginx refuses is rolled back, the old pair stays in use", async () => {
        await limits.ensure({ trusted: ["203.0.113.7", "198.51.100.4"] });
        assert.ok(read(io.zonesFile).includes("198.51.100.4 1;"));
        const good = read(io.zonesFile);
        nginxBroken = true;
        const r = await limits.ensure({ trusted: ["192.0.2.1"] });
        nginxBroken = false;
        assert.strictEqual(r.ready, true, "the previous files are still valid");
        assert.match(r.error, /nginx rejected the rate limits: .*pretend failure/);
        assert.strictEqual(read(io.zonesFile), good);
        assert.strictEqual(limits.status().error, r.error);
    });

    await test("refused with nothing there before: the files go, and vhosts are written without limits", async () => {
        fs.rmSync(io.zonesFile);
        fs.rmSync(io.siteSnippet);
        nginxBroken = true;
        const r = await limits.ensure();
        nginxBroken = false;
        assert.strictEqual(r.ready, false);
        assert.strictEqual(read(io.zonesFile), null);
        assert.strictEqual(read(io.siteSnippet), null);
        assert.deepStrictEqual(await limits.patchSites(), { patched: [], error: null }, "patched while not installed");
        // and the next try, with nginx fine again, installs them
        assert.strictEqual((await limits.ensure()).ready, true);
    });

    await test("patchSites: sites from before get it; off, the panel's own and foreign files are left alone", async () => {
        const plain = site("shop");
        const off = nginx.buildConfig({ mode: "api", port: 3003, apiPort: 7150, domain: "off.example.com", rateLimit: false, limitsReady: true });
        fs.writeFileSync(path.join(io.sitesEnabled, "panel-off.conf"), off);
        const self = "server {\n    listen 80;\n    server_name panel.example.com;\n}\n";
        fs.writeFileSync(path.join(io.sitesEnabled, "panel-self.conf"), self);
        fs.writeFileSync(path.join(io.sitesEnabled, "default"), self);
        const before = reloads;
        const r = await limits.patchSites();
        assert.deepStrictEqual(r, { patched: ["shop"], error: null });
        assert.strictEqual(read(path.join(io.sitesEnabled, "panel-shop.conf")), limits.addSiteInclude(plain));
        assert.strictEqual(read(path.join(io.sitesEnabled, "panel-off.conf")), off);
        assert.strictEqual(read(path.join(io.sitesEnabled, "panel-self.conf")), self);
        assert.strictEqual(read(path.join(io.sitesEnabled, "default")), self);
        assert.strictEqual(reloads, before + 1);
        assert.deepStrictEqual(await limits.patchSites(), { patched: [], error: null }, "patched twice");
        assert.strictEqual(reloads, before + 1);
    });

    await test("a site whose own directives clash keeps its file; the others are still patched", async () => {
        const clash = site("clash", "limit_req_status 503;");
        const fine = site("fine");
        const r = await limits.patchSites();
        assert.deepStrictEqual(r.patched, ["fine"]);
        assert.match(r.error, /in panel-clash\.conf \(left as they were\)/);
        assert.strictEqual(read(path.join(io.sitesEnabled, "panel-clash.conf")), clash);
        assert.strictEqual(read(path.join(io.sitesEnabled, "panel-fine.conf")), limits.addSiteInclude(fine));
        // the config nginx is left with passes
        assert.strictEqual(await io.nginxTest(), null);
    });

    await test("a vhost written now names the zones only while they are installed", async () => {
        // nginx.writeConfig asks readyForVhost first; here it is installed
        assert.strictEqual(await limits.readyForVhost(), true);
        fs.rmSync(io.zonesFile);
        nginxBroken = true; // the zones cannot come back
        assert.strictEqual(await limits.readyForVhost(), false);
        nginxBroken = false;
    });

    fs.rmSync(tmp, { recursive: true, force: true });
    if (failures) {
        console.error(`\n${failures} check(s) failed`);
        process.exit(1);
    }
    console.log("\nall checks passed");
})();
