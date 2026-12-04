const express = require("express");
const router = express.Router();
const decorService = require("../services/decorService");
const decorUpcoming = require("../services/decorUpcoming");

// Public, read-only: what the decor site (decor.thunderbolt.io.vn) shows. Its
// Vercel function (decor-site/api/_panel.js) finds the active panel and asks
// here on every visit, cached about a minute at Vercel's edge. These are the
// same lists the site's data/*.json snapshot holds, so nothing here is private.

// Anyone can call these without a login, and the decor list computes every price
// on each call: answers are kept 30 seconds, so a flood of them costs one build
// per half minute (nginx also limits each address — agent services/nginxLimits.js).
// The site's own edge cache is a minute, so this hides nothing from it.
const CACHE_MS = 30_000;
const cached = (fn) => {
    let at = 0;
    let pending = null;
    return () => {
        if (!pending || Date.now() - at > CACHE_MS) {
            at = Date.now();
            const p = Promise.resolve().then(fn);
            pending = p;
            // A failure is not kept: the next call tries again.
            p.catch(() => { if (pending === p) pending = null; });
        }
        return pending;
    };
};
const listDecors = cached(() => decorService.listDecors());
const listCategories = cached(() => decorService.listCategories());

/** GET /api/public/decors — all decors (loaded + imported) with computed prices */
router.get("/", async (req, res, next) => {
    try {
        res.json(await listDecors());
    } catch (err) {
        next(err);
    }
});

/** GET /api/public/decors/categories — theme list (with banners) */
router.get("/categories", async (req, res, next) => {
    try {
        res.json(await listCategories());
    } catch (err) {
        next(err);
    }
});

/**
 * GET /api/public/decors/upcoming — the "Sắp ra mắt" themes the owner shows:
 * items with Discord's own prices, door and opening date (services/decorUpcoming.js).
 */
router.get("/upcoming", (req, res, next) => {
    try {
        res.json(decorUpcoming.publicList());
    } catch (err) {
        next(err);
    }
});

module.exports = router;
