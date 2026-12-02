const express = require("express");
const router = express.Router();
const decorService = require("../services/decorService");
const decorImageProxy = require("../services/decorImageProxy");
const decorUpcoming = require("../services/decorUpcoming");

// Mounted behind authMiddleware (see index.js). The data is shared data owned by
// ArnTo-assistant and kept on the panel (services/decorService.js).

/**
 * GET /api/decors — all decors (loaded + imported) with computed prices, plus
 * `tierPrices` (each way's price ignoring the sale switches) for this page.
 */
router.get("/", async (req, res, next) => {
    try {
        res.json(await decorService.listDecors({ tierPrices: true }));
    } catch (err) {
        next(err);
    }
});

/** GET /api/decors/categories — theme list (with banners) for the theme picker */
router.get("/categories", async (req, res, next) => {
    try {
        res.json(await decorService.listCategories());
    } catch (err) {
        next(err);
    }
});

/**
 * GET /api/decors/image?url=… — one decor picture from Discord's CDN, for the
 * page's "Export image": the CDN sends no CORS header, and a canvas that draws a
 * cross-origin picture cannot be saved (services/decorImageProxy.js).
 */
router.get("/image", async (req, res, next) => {
    try {
        const { type, body } = await decorImageProxy.fetchImage(req.query.url);
        res.set({
            "Content-Type": type,
            "Cache-Control": "private, max-age=86400",
            // Never a document: opened directly, it cannot run anything.
            "Content-Security-Policy": "default-src 'none'; sandbox",
        });
        res.send(body);
    } catch (err) {
        // Answered here, not by errorHandler: a missing picture is not worth a panel-log line.
        if (err.status) return res.status(err.status).json({ error: err.message });
        next(err);
    }
});

/** GET /api/decors/prices — price tiers + how many decors use each tier */
router.get("/prices", async (req, res, next) => {
    try {
        res.json(await decorService.listPrices());
    } catch (err) {
        next(err);
    }
});

/** PUT /api/decors/prices — add or update one tier { type, original, price } (gift-bundle-set: original = 66000x2) */
router.put("/prices", async (req, res, next) => {
    try {
        res.json(await decorService.upsertPrice(req.body));
    } catch (err) {
        next(err);
    }
});

/** PUT /api/decors/prices/reseller — a gift / gift-bundle-set tier's reseller price { type, original, resellerPrice } */
router.put("/prices/reseller", async (req, res, next) => {
    try {
        res.json(await decorService.setResellerPrice(req.body));
    } catch (err) {
        next(err);
    }
});

/** DELETE /api/decors/prices/legacy-bundles — remove the old sum-keyed bundle tiers */
router.delete("/prices/legacy-bundles", async (req, res, next) => {
    try {
        res.json(await decorService.deleteLegacyBundlePrices());
    } catch (err) {
        next(err);
    }
});

/** DELETE /api/decors/prices/:type/:original — remove one tier (a bundle's original is its composition, 66000x2) */
router.delete("/prices/:type/:original", async (req, res, next) => {
    try {
        res.json(await decorService.deletePrice(req.params.type, req.params.original));
    } catch (err) {
        next(err);
    }
});

/** POST /api/decors/preview — normalize form fields without saving */
router.post("/preview", async (req, res, next) => {
    try {
        res.json(await decorService.previewDecor(req.body));
    } catch (err) {
        next(err);
    }
});

/** POST /api/decors/import — normalize + store into importedDecors */
router.post("/import", async (req, res, next) => {
    try {
        res.status(201).json(await decorService.importDecor(req.body));
    } catch (err) {
        next(err);
    }
});

// ── Upcoming decor (services/decorUpcoming.js) ───────────────────────────────

/** GET /api/decors/upcoming — themes with locked doors, the owner's settings, fetch status */
router.get("/upcoming", (req, res, next) => {
    try {
        res.json(decorUpcoming.list());
    } catch (err) {
        next(err);
    }
});

/** POST /api/decors/upcoming/refresh — ask the decor bot for the shop's locked doors now */
router.post("/upcoming/refresh", async (req, res, next) => {
    try {
        res.json(await decorUpcoming.refresh());
    } catch (err) {
        if (err.status) return res.status(err.status).json({ error: err.message });
        next(err);
    }
});

/** PUT /api/decors/upcoming/themes/:id — { show: true | false | null (auto), firstDay: "YYYY-MM-DD" | null } */
router.put("/upcoming/themes/:id", (req, res, next) => {
    try {
        res.json(decorUpcoming.setTheme(req.params.id, req.body || {}));
    } catch (err) {
        if (err.status) return res.status(err.status).json({ error: err.message });
        next(err);
    }
});

/**
 * PATCH /api/decors — the sale switches of many decors at once.
 * Body: { sku_ids: [...], noLoginWithNitro?, noLoginWithoutNitro?, noGift? }
 */
router.patch("/", async (req, res, next) => {
    try {
        const { sku_ids, ...flags } = req.body || {};
        res.json(await decorService.updateDecors(sku_ids, flags));
    } catch (err) {
        next(err);
    }
});

/**
 * PATCH /api/decors/:sku_id — one decor or bundle, loaded or imported.
 * Body: { noLoginWithNitro?, noLoginWithoutNitro?, noGift?, category_sku_id? (imported only) }
 * /import/:sku_id is the same, kept for older callers.
 */
router.patch(["/:sku_id", "/import/:sku_id"], async (req, res, next) => {
    try {
        res.json(await decorService.updateDecor(req.params.sku_id, req.body));
    } catch (err) {
        next(err);
    }
});

/** DELETE /api/decors/import/:sku_id — remove an imported decor */
router.delete("/import/:sku_id", async (req, res, next) => {
    try {
        res.json(await decorService.deleteDecor(req.params.sku_id));
    } catch (err) {
        next(err);
    }
});

module.exports = router;
