const path = require("path");
require("dotenv").config({ path: path.join(__dirname, ".env") });

const express = require("express");
const auth = require("./middleware/auth");

const app = express();
app.disable("x-powered-by");
// Generous limit: fs/write sends whole file contents (panel caps reads at 10MB)
app.use(express.json({ limit: "15mb" }));

// Every route requires the shared agent key
app.use(auth);
// …and a panel that has since been replaced is refused (see services/panelLease.js)
app.use(require("./services/panelLease").middleware);

app.use("/", require("./routes/system"));
app.use("/lease", require("./routes/lease"));
app.use("/panel-host", require("./routes/panelHost"));
app.use("/self", require("./routes/self"));
app.use("/pm2", require("./routes/pm2"));
app.use("/git", require("./routes/git"));
app.use("/fs", require("./routes/fs"));
app.use("/logs", require("./routes/logs"));
app.use("/keys", require("./routes/keys"));
app.use("/nginx", require("./routes/nginx"));
app.use("/fail2ban", require("./routes/fail2ban"));
app.use("/ufw", require("./routes/ufw"));
app.use("/wg", require("./routes/wg"));
app.use("/logrotate", require("./routes/logrotate"));
app.use("/lavalink", require("./routes/lavalink"));
app.use("/node", require("./routes/node"));

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
    console.error("[Agent]", err.message);
    if (res.headersSent) return;
    res.status(err.status || 500).json({ error: err.message || "Internal agent error" });
});

const PORT = parseInt(process.env.AGENT_PORT) || 4200;
// Default 0.0.0.0 keeps every already-deployed agent behaving exactly as before.
// Set AGENT_BIND=127.0.0.1 on a node that only ever serves a panel on the same
// machine — but NOT on a node other machines reach for its CONNECT proxy.
const BIND = process.env.AGENT_BIND || "0.0.0.0";
const server = app.listen(PORT, BIND, () => {
    console.log(`[Agent] bot-panel agent listening on ${BIND}:${PORT}`);
    console.log(`[Agent] BOTS_ROOT_DIR = ${process.env.BOTS_ROOT_DIR}`);
    console.log(`[Agent] SITES_ROOT_DIR = ${process.env.SITES_ROOT_DIR || "(same as bots)"}`);
    console.log(`[Agent] LAVALINK_DIR = ${require("./services/lavalink").LAVALINK_DIR}`);
    const extra = require("./utils/paths").extraRoots();
    console.log(`[Agent] EXTRA_ROOTS = ${extra.length ? extra.join(", ") : "(none)"}`);
    if (!process.env.AGENT_API_KEY) {
        console.error("[Agent] WARNING: AGENT_API_KEY is not set — all requests will be rejected");
    }
});

// Interactive terminal (WebSocket upgrade on /term)
require("./services/term").createTermSocket(server);

// General-purpose authenticated HTTPS forward proxy (CONNECT) on the agent port.
require("./services/proxy").createProxy(server);

// Panel gateway: 127.0.0.1:PANEL_GATEWAY_PORT → wherever the panel runs now.
require("./services/panelGateway").start();

// pm2-logrotate in this agent's PM2, installed with defaults if missing
// (PM2_LOGROTATE=off opts out) — PM2 logs must never fill a node's disk.
require("./services/logrotate").ensureOnBoot();

// Per-address rate limits in nginx: the zones file, then the site vhosts from
// before them (services/nginxLimits.js). A node without nginx skips it.
require("./services/nginxLimits").startOnBoot();

// fail2ban's jail for addresses those limits keep refusing (services/fail2ban.js).
// Only when fail2ban is installed — the agent never installs it.
require("./services/fail2ban").startOnBoot();
