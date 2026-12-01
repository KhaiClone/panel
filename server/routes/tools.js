const express = require("express");
const botTools = require("../services/botTools");

// The Tools page's small features (client/src/pages/tools), owner only (authMiddleware):
//
//   POST /bot-token/check        { token } → is it alive, whose bot, its servers
//                                (body, never the URL: tokens stay out of every log)
//   GET  /bot-invite/app/:id     the application behind a client ID, for an invite link

const router = express.Router();

const handle = (fn) => async (req, res, next) => {
    try {
        res.json(await fn(req));
    } catch (err) {
        if (err.status) return res.status(err.status).json({ error: err.message });
        next(err);
    }
};

router.post(
    "/bot-token/check",
    handle((req) => botTools.checkToken(req.body?.token)),
);
router.get(
    "/bot-invite/app/:id",
    handle((req) => botTools.lookupApp(req.params.id)),
);

module.exports = router;
