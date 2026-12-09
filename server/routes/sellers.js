const express = require("express");
const menus = require("../services/ticketMenuService");

// Sellers (services/ticketMenuService.js) — their own page, OWNER ONLY. A seller
// has a bank account (for the per-seller payment QR), and money is the owner's
// alone (CLAUDE.md rule 30), so this is NOT a staff-grantable page: it is mounted
// behind authMiddleware in server/index.js, never pageAuth.
//
//   GET    /          { sellers, products }  — products lets the page show / warn
//                     how many reference a seller before it is removed
//   POST   /          { id, name, bank: { bankCode, account, holder }, category, active }
//   PUT    /:id
//   DELETE /:id       the seller goes; products that named it keep the raw id

const handle = (fn) => async (req, res) => {
    try {
        res.json(await fn(req));
    } catch (err) {
        res.status(err.status || 500).json({ error: err.message });
    }
};

const router = express.Router();
const opts = { notify: true }; // a change here may move a ticket's category / QR → tell the shop

router.get(
    "/",
    handle(() => {
        const data = menus.get();
        return { sellers: data.sellers, products: data.products };
    }),
);
router.post("/", handle((req) => menus.createSeller(req.body || {}, opts)));
router.put("/:id", handle((req) => menus.updateSeller(req.params.id, req.body || {}, opts)));
router.delete("/:id", handle((req) => menus.deleteSeller(req.params.id, opts)));

module.exports = router;
