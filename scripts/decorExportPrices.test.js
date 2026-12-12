#!/usr/bin/env node
/**
 * Checks for the Decors page "Export image" price choices
 * (client/src/components/decor/exportPrices.js), which copy the decor site's toolbar:
 * shop vs Discord price per card, one way at a time (decor not sold that way are "off"),
 * a decor sold no way stays "off" even with Discord prices (Orbs prices are not VND),
 * Discord's 0 = no price, the range uses the card's number and drops cards without one,
 * price sorts put unpriced cards last and keep page order on ties, typed prices parse.
 * Run:  node scripts/decorExportPrices.test.js
 */

const path = require("path");
const assert = require("assert");
const { pathToFileURL } = require("url");

let failures = 0;
const test = (name, fn) => {
    try {
        fn();
        console.log(`  ✓ ${name}`);
    } catch (err) {
        failures++;
        console.log(`  ✗ ${name}\n    ${err.stack}`);
    }
};

// Shapes as the panel's /api/decors gives them (prices = Discord, tierPrices = shop).
const avatar = {
    name: "Gấu Mèo", type: 0,
    prices: { withNitro: 66000, withoutNitro: 79000 },
    tierPrices: { loginWithNitro: 44000, loginWithoutNitro: 54000, gift: 53000 },
};
const bundle = {
    name: "Gói Gấu Mèo", type: 1000,
    prices: { withNitro: 146000, withoutNitro: 189000 },
    tierPrices: { loginWithNitro: 132000, loginWithoutNitro: 162000, giftBundle: 139000 },
};
const disxcore = { // Discord has no Nitro price; the shop sells it without Nitro only
    name: "Tai Nghe DISXCORE", type: 0, noLoginWithNitro: true, noGift: true,
    prices: { withNitro: 0, withoutNitro: 131000 },
    tierPrices: { loginWithNitro: 0, loginWithoutNitro: 104000, gift: 0 },
};
const orbs = { // sold no way; 3,500 is Orbs
    name: "Cổng Suy Ngẫm", type: 0, noLoginWithNitro: true, noLoginWithoutNitro: true, noGift: true,
    prices: { withNitro: 3500, withoutNitro: 3500 },
    tierPrices: {},
};
const noTier = { // on sale but the price table has no tier for it
    name: "Cinnamoroll", type: 1000,
    prices: { withNitro: 415000, withoutNitro: 560000 },
    tierPrices: {},
};

// The page's saleState(): on = ways sold, from = Login with Nitro while sold, else cheapest sold.
const sale = (d) => {
    const ways = [["loginWithNitro", "noLoginWithNitro"], ["loginWithoutNitro", "noLoginWithoutNitro"], ["gift", "noGift"]];
    const on = ways.filter(([, f]) => !d[f]).map(([k]) => k);
    const tier = (k) => (k === "gift" && d.type === 1000 ? d.tierPrices.giftBundle : d.tierPrices[k]) || 0;
    const priced = on.map(tier).filter(Boolean);
    const nitro = on.includes("loginWithNitro") ? tier("loginWithNitro") : 0;
    return { on: on.length, from: nitro || (priced.length ? Math.min(...priced) : 0) };
};

(async () => {
    const p = await import(pathToFileURL(path.join(__dirname, "../client/src/components/decor/exportPrices.js")).href);
    const price = (d, source, way) => p.cardPrice(d, sale(d), source, way);
    console.log("Decor export prices");

    test("shop, every way: the site's From price", () => {
        assert.deepStrictEqual(price(avatar, "shop", "all"), { kind: "from", value: 44000 });
        assert.deepStrictEqual(price(disxcore, "shop", "all"), { kind: "from", value: 104000 });
        assert.deepStrictEqual(price(noTier, "shop", "all"), { kind: "from", value: null });
    });

    test("Discord, every way: with and without Nitro, the cheaper one is the card's number", () => {
        assert.deepStrictEqual(price(avatar, "discord", "all"), { kind: "discord", nitro: 66000, plain: 79000, value: 66000 });
        assert.deepStrictEqual(price(disxcore, "discord", "all"), { kind: "discord", nitro: null, plain: 131000, value: 131000 });
    });

    test("a decor sold no way is off in both modes (its Discord 3,500 is Orbs)", () => {
        assert.deepStrictEqual(price(orbs, "shop", "all"), { kind: "off", value: null });
        assert.deepStrictEqual(price(orbs, "discord", "all"), { kind: "off", value: null });
    });

    test("one way: that way's price; not sold that way = off", () => {
        assert.deepStrictEqual(price(avatar, "shop", "gift"), { kind: "way", way: "gift", discord: false, value: 53000 });
        assert.deepStrictEqual(price(bundle, "shop", "gift"), { kind: "way", way: "gift", discord: false, value: 139000 });
        assert.deepStrictEqual(price(avatar, "discord", "loginWithoutNitro"), { kind: "way", way: "loginWithoutNitro", discord: true, value: 79000 });
        // Gift on Discord costs the Nitro price, a bundle too (as on the site)
        assert.deepStrictEqual(price(bundle, "discord", "gift"), { kind: "way", way: "gift", discord: true, value: 146000 });
        assert.strictEqual(price(disxcore, "shop", "gift").kind, "off");
        assert.strictEqual(price(disxcore, "discord", "loginWithNitro").kind, "off");
        assert.deepStrictEqual(price(noTier, "shop", "loginWithNitro"), { kind: "way", way: "loginWithNitro", discord: false, value: null });
    });

    test("range: inclusive, either order, no price is in no range, empty = everything", () => {
        assert.ok(p.inRange(50000, 50000, 100000));
        assert.ok(p.inRange(100000, 50000, 100000));
        assert.ok(!p.inRange(100001, 50000, 100000));
        assert.ok(p.inRange(70000, 100000, 50000));
        assert.ok(p.inRange(10, null, 50000));
        assert.ok(!p.inRange(null, null, 50000));
        assert.ok(!p.inRange(0, 0, null));
        assert.ok(p.inRange(null, null, null));
        assert.ok(p.inRange(250000, 200000, null));
    });

    test("sort: price either way puts no price last, ties keep page order; name in Vietnamese order", () => {
        const e = (name, value) => ({ decor: { name }, price: { value } });
        const list = [e("a", 50000), e("b", null), e("c", 30000), e("d", 50000), e("e", 0)];
        const names = (l) => l.map((x) => x.decor.name).join("");
        assert.strictEqual(names(p.sortEntries(list, "priceAsc")), "cadbe");
        assert.strictEqual(names(p.sortEntries(list, "priceDesc")), "adcbe");
        assert.strictEqual(p.sortEntries(list, "page"), list);
        assert.strictEqual(names(list), "abcde", "the input is not reordered");
        const viet = [e("Ác Quỷ", 1), e("Bóng", 1), e("A Long Nap", 1), e("Âm Phủ", 1)];
        assert.deepStrictEqual(p.sortEntries(viet, "name").map((x) => x.decor.name), ["A Long Nap", "Ác Quỷ", "Âm Phủ", "Bóng"]);
    });

    test("typed prices", () => {
        const cases = { "50k": 50000, "1.5m": 1500000, "1,5tr": 1500000, "50,000": 50000, "50.000": 50000, "50000": 50000, "50": 50000, "120 K": 120000, "99.000đ": 99000, "200,000 VND": 200000, "": null, "  ": null };
        for (const [raw, want] of Object.entries(cases)) assert.strictEqual(p.parsePrice(raw), want, raw);
        for (const bad of ["abc", "5.0000", "1..2", "-5", "50kk"]) assert.ok(Number.isNaN(p.parsePrice(bad)), bad);
        assert.strictEqual(p.parsePrice(null), null);
    });

    console.log(failures ? `\n${failures} failed` : "\nAll passed");
    process.exit(failures ? 1 : 0);
})();
