const express = require("express");
const router = express.Router();
const fail2ban = require("../services/fail2ban");

// The agent's fail2ban jail (1.17.0+, services/fail2ban.js). The jail itself is
// written when the panel sends the nginx limits (POST /nginx/limits) and at
// agent start — no route takes a path or a config, only an address to unban.

/**
 * GET /fail2ban
 * { jail, policy, files, installed, running, active, error, counters, banned: [{ ip, at, until }] }
 */
router.get("/", async (req, res, next) => {
    try {
        res.json(await fail2ban.status());
    } catch (err) {
        next(err);
    }
});

/**
 * POST /fail2ban/unban   body: { ip }
 * Lift this jail's ban on one address (the machine's other jails are not touched).
 * → { ip, unbanned }
 */
router.post("/unban", async (req, res, next) => {
    try {
        res.json(await fail2ban.unban(req.body?.ip));
    } catch (err) {
        next(err);
    }
});

module.exports = router;
