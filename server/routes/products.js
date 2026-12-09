const express = require("express");
const menus = require("../services/ticketMenuService");

// Products (services/ticketMenuService.js) — their own page, a staff page like
// Ticket Menus (key "products" in staffService.PAGES; mounted with
// pageAuth("products") in server/index.js). A product is created/edited here;
// the Ticket Menus page only arranges existing products into services.
//
//   GET    /          the whole view — products, plus sellers (default-seller
//                     picker) and services (which menus it belongs to)
//   POST   /          { name, description, emoji, sellerId, suffix, services, enabled }
//   PUT    /:id
//   DELETE /:id       leaves every menu; tickets already opened keep their name
//   POST   /:id/move  { position }  — order is shared by every menu

const handle = (fn) => async (req, res) => {
    try {
        res.json(await fn(req));
    } catch (err) {
        res.status(err.status || 500).json({ error: err.message });
    }
};

const router = express.Router();
const opts = { notify: true }; // a page change tells the shop to re-read its menus

router.get("/", handle(() => menus.get()));
router.post("/", handle((req) => menus.createProduct(req.body || {}, opts)));
router.put("/:id", handle((req) => menus.updateProduct(req.params.id, req.body || {}, opts)));
router.delete("/:id", handle((req) => menus.deleteProduct(req.params.id, opts)));
router.post("/:id/move", handle((req) => menus.moveProduct(req.params.id, req.body?.position, opts)));

module.exports = router;
