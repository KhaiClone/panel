const express = require("express");
const path = require("path");
const router = express.Router();
const nginx = require("../services/nginx");
const limits = require("../services/nginxLimits");
const fail2ban = require("../services/fail2ban");
const { resolveTarget } = require("../utils/paths");

// pm2Name becomes part of the config filename — never allow path characters.
const validName = (name) => typeof name === "string" && /^[\w.-]+$/.test(name);
// domain/email are interpolated into the certbot command line.
const validDomain = (d) => typeof d === "string" && /^[a-zA-Z0-9.-]+$/.test(d);
const validEmail = (e) => typeof e === "string" && /^[\w.+-]+@[a-zA-Z0-9.-]+$/.test(e);

/**
 * POST /nginx/config
 * body: { pm2Name, mode, port, apiPort, root, dir | absPath, distFolder, domain, extraConfig, rateLimit }
 * mode: "static" | "fullstack" | "api" (agent 1.14.3+; older agents serve "api"
 * as full-stack). distFolder is always relative to the project dir; the agent
 * resolves the project dir itself so panel-side absolute paths never leak onto
 * this VPS. An API site has no dist folder and ignores it.
 * rateLimit (1.16.0+): false = no per-address limits for this site; absent = on.
 */
router.post("/config", async (req, res, next) => {
    try {
        const { pm2Name, mode, port, apiPort, dir, absPath, distFolder, domain, extraConfig, rateLimit } = req.body;
        if (!validName(pm2Name)) return res.status(400).json({ error: "Valid pm2Name is required" });
        if (!dir && !absPath) return res.status(400).json({ error: "dir or absPath is required" });
        if (domain && !validDomain(domain)) return res.status(400).json({ error: "Invalid domain" });
        if (mode === "api" && !(parseInt(apiPort) > 0)) return res.status(400).json({ error: "apiPort is required for an API site" });

        const distAbs = path.isAbsolute(distFolder || "")
            ? (() => { throw new Error("distFolder must be relative to the project dir"); })()
            : resolveTarget(req.body, distFolder || "");

        await nginx.writeConfig(pm2Name, {
            mode,
            port: port ? parseInt(port) : undefined,
            apiPort: apiPort ? parseInt(apiPort) : undefined,
            distFolder: distAbs,
            domain: domain || null,
            extraConfig: extraConfig || "",
            rateLimit: rateLimit !== false,
        });
        res.json({ message: `nginx config written for ${pm2Name}` });
    } catch (err) {
        next(err);
    }
});

/**
 * DELETE /nginx/config/:pm2Name
 */
router.delete("/config/:pm2Name", async (req, res, next) => {
    try {
        if (!validName(req.params.pm2Name)) return res.status(400).json({ error: "Valid pm2Name is required" });
        await nginx.removeConfig(req.params.pm2Name);
        res.json({ message: `nginx config removed for ${req.params.pm2Name}` });
    } catch (err) {
        next(err);
    }
});

/**
 * GET /nginx/config/:pm2Name/exists
 */
router.get("/config/:pm2Name/exists", (req, res) => {
    if (!validName(req.params.pm2Name)) return res.status(400).json({ error: "Valid pm2Name is required" });
    res.json({ exists: nginx.configExists(req.params.pm2Name) });
});

/**
 * GET /nginx/list
 * pm2Names of every panel-managed nginx config on this node.
 */
router.get("/list", (req, res) => {
    res.json({ configs: nginx.listConfigs() });
});

/**
 * POST /nginx/ssl
 * body: { domain, email }
 */
router.post("/ssl", async (req, res, next) => {
    try {
        const { domain, email } = req.body;
        if (!validDomain(domain)) return res.status(400).json({ error: "Valid domain is required" });
        if (email && !validEmail(email)) return res.status(400).json({ error: "Invalid email" });
        await nginx.enableSSL(domain, email || null);
        res.json({ message: `SSL enabled for ${domain}` });
    } catch (err) {
        next(err);
    }
});

/**
 * POST /nginx/panel-config
 * body: { domains: string[], port: number }
 * Reverse-proxy the panel itself. An empty array removes the vhost.
 */
router.post("/panel-config", async (req, res, next) => {
    try {
        const { domains, port } = req.body;
        if (!Array.isArray(domains)) return res.status(400).json({ error: "domains must be an array" });
        for (const d of domains) {
            if (!validDomain(d)) return res.status(400).json({ error: `Invalid domain: "${d}"` });
        }
        const p = parseInt(port, 10);
        if (!p || p < 1 || p > 65535) return res.status(400).json({ error: "Valid port is required" });

        await nginx.writePanelConfig(domains, p);
        res.json({ message: domains.length ? `panel vhost written for ${domains.join(", ")}` : "panel vhost removed" });
    } catch (err) {
        next(err);
    }
});

// A redirect target is a bare origin: scheme, host, optional port — nothing
// that could smuggle nginx syntax into the config.
const validOrigin = (u) => typeof u === "string" && /^https?:\/\/[a-zA-Z0-9.-]+(:\d{1,5})?$/.test(u);

/**
 * POST /nginx/panel-sites
 * body: { sites: [{ domain, mode: "proxy", port } | { domain, mode: "redirect", to }] }
 * This node's share of the panel's domains (services/nginx.js writePanelSites).
 * An empty list removes the vhost. → { certs: [domains with a certificate here] }
 */
router.post("/panel-sites", async (req, res, next) => {
    try {
        const { sites } = req.body || {};
        if (!Array.isArray(sites)) return res.status(400).json({ error: "sites must be an array" });
        const clean = [];
        for (const s of sites) {
            if (!validDomain(s?.domain)) return res.status(400).json({ error: `Invalid domain: "${s?.domain}"` });
            if (s.mode === "proxy") {
                const p = parseInt(s.port, 10);
                if (!p || p < 1 || p > 65535) return res.status(400).json({ error: `Invalid port for ${s.domain}` });
                clean.push({ domain: s.domain, mode: "proxy", port: p });
            } else if (s.mode === "redirect") {
                if (!validOrigin(s.to)) return res.status(400).json({ error: `Invalid redirect target for ${s.domain}` });
                clean.push({ domain: s.domain, mode: "redirect", to: s.to });
            } else {
                return res.status(400).json({ error: `Unknown mode for ${s.domain}` });
            }
        }
        res.json(await nginx.writePanelSites(clean));
    } catch (err) {
        next(err);
    }
});

/**
 * GET /nginx/limits (1.16.0+) — the per-address rate limits on this node:
 * { ready, error, trusted, limits, files } (services/nginxLimits.js).
 */
router.get("/limits", (req, res) => {
    res.json(limits.status());
});

/**
 * POST /nginx/limits (1.16.0+)   body: { trusted: [ip | cidr] }
 * The addresses never limited (every node, the WireGuard overlay — the panel
 * sends them). Rewrites the zones only when something changed, then adds the
 * limits to site vhosts that lack them. → { ready, changed, error, patched, fail2ban }
 * fail2ban (1.17.0+): the jail banning what the limits keep refusing, given the
 * same list (services/fail2ban.js) — its state and who is banned now, so the
 * panel sees bans come and go without asking each node separately.
 */
router.post("/limits", async (req, res, next) => {
    try {
        const { list, error } = limits.validTrusted(req.body?.trusted);
        if (error) return res.status(400).json({ error });
        const r = await limits.ensure({ trusted: list });
        const p = r.ready ? await limits.patchSites() : { patched: [], error: null };
        const jail = await fail2ban.ensure({ trusted: list }).catch((err) => ({ installed: null, error: err.message }));
        const now = jail.active ? await fail2ban.status().catch(() => null) : null;
        res.json({
            ready: r.ready,
            changed: r.changed,
            error: r.error || p.error,
            patched: p.patched,
            fail2ban: { ...jail, banned: now?.banned || [] },
        });
    } catch (err) {
        next(err);
    }
});

/**
 * POST /nginx/panel-cert   body: { domain, email? }
 * certbot certonly for a panel domain (the vhost is rewritten by the panel afterwards).
 */
router.post("/panel-cert", async (req, res, next) => {
    try {
        const { domain, email } = req.body || {};
        if (!validDomain(domain)) return res.status(400).json({ error: "Valid domain is required" });
        if (email && !validEmail(email)) return res.status(400).json({ error: "Invalid email" });
        await nginx.issuePanelCert(domain, email || null);
        res.json({ ok: true, domain });
    } catch (err) {
        next(err);
    }
});

module.exports = router;
