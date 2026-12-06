const express = require("express");
const router = express.Router();
const store = require("../services/paymentAccountStore");

// Mounted at /api/payment-accounts behind authMiddleware (OWNER ONLY — see
// index.js). Choosing where the auto systems' money lands is an owner decision
// (rule 30), so this never goes through pageAuth.
//
// The chosen (active) account is served to ArnTo-Auto read-only inside
// /api/external/pricing (routes/pricingExternal.js); there is no write endpoint
// on the external side.

/** GET / — { accounts, activeId } */
router.get("/", async (req, res, next) => {
    try {
        res.json(await store.list());
    } catch (err) {
        next(err);
    }
});

/** POST / { label?, bankCode, bankAccount, bankHolder } — add an account */
router.post("/", async (req, res, next) => {
    try {
        res.json(await store.add(req.body || {}));
    } catch (err) {
        if (err.status) return res.status(err.status).json({ error: err.message });
        next(err);
    }
});

/** PATCH /:id { ...fields } — edit an account */
router.patch("/:id", async (req, res, next) => {
    try {
        res.json(await store.update(req.params.id, req.body || {}));
    } catch (err) {
        if (err.status) return res.status(err.status).json({ error: err.message });
        next(err);
    }
});

/** POST /:id/activate — make this the account the auto systems use */
router.post("/:id/activate", async (req, res, next) => {
    try {
        res.json(await store.setActive(req.params.id));
    } catch (err) {
        if (err.status) return res.status(err.status).json({ error: err.message });
        next(err);
    }
});

/** DELETE /:id — remove an account */
router.delete("/:id", async (req, res, next) => {
    try {
        res.json(await store.remove(req.params.id));
    } catch (err) {
        if (err.status) return res.status(err.status).json({ error: err.message });
        next(err);
    }
});

module.exports = router;
