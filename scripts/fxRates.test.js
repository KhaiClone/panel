#!/usr/bin/env node
/**
 * Checks for Tools → Currency converter: the rate sources (server/services/fxRates.js)
 * read ExchangeRate-API's JSON and Vietcombank's XML ("-" = not quoted, its clock in
 * Vietnam time), are cached (the market until its next update, the bank 15 minutes),
 * fetched once for callers arriving together, keep answering with their last list —
 * marked stale — when a source fails, and one failing source never hides the other;
 * GET /api/tools/fx/rates answers through routes/tools.js. The page's maths
 * (client/src/pages/tools/fx.js): amounts people type (1,500,000 · 500k · 2tr), cross
 * rates, and Vietcombank's buy / sell quotes. Both sources are a stubbed fetch.
 * Run:  node scripts/fxRates.test.js
 */

const path = require("path");
const http = require("http");
const assert = require("assert");
const express = require("express");
const { pathToFileURL } = require("url");

const stub = (rel, exports) => {
    const p = require.resolve(path.join(__dirname, "..", "server", rel));
    require.cache[p] = { id: p, filename: p, loaded: true, exports };
};
// routes/tools.js also serves the other tools; they are not part of this.
stub("services/botTools", {});
stub("services/videoDownloader", {});

// ── The two sources ──────────────────────────────────────────────────────────
const NOW = Math.floor(Date.now() / 1000);
let marketBody = JSON.stringify({
    result: "success",
    provider: "https://www.exchangerate-api.com",
    time_last_update_unix: NOW - 3600,
    time_next_update_unix: NOW + 20 * 3600,
    base_code: "USD",
    rates: { USD: 1, VND: 25971.157624, EUR: 0.919351, JPY: 151.2, bad: 3, ZZZ: -1 },
});
const BANK_XML = `<!--For reference only. Only one request every 5 minutes!-->
<ExrateList>
  <DateTime>12/2/2026 3:05:19 PM</DateTime>
  <Exrate CurrencyCode="DKK" CurrencyName="DANISH KRONE        " Buy="-" Transfer="3,728.26" Sell="3,870.86" />
  <Exrate CurrencyCode="EUR" CurrencyName="EURO                " Buy="27,656.72" Transfer="27,936.08" Sell="29,115.04" />
  <Exrate CurrencyCode="USD" CurrencyName="US DOLLAR           " Buy="25,880.00" Transfer="25,910.00" Sell="26,270.00" />
  <Source>Joint Stock Commercial Bank for Foreign Trade of Vietnam - Vietcombank</Source>
</ExrateList>`;
let bankBody = BANK_XML;
let down = { market: false, bank: false };
let slow = 0;
const calls = { market: 0, bank: 0 };
global.fetch = async (url) => {
    const which = String(url).includes("er-api") ? "market" : "bank";
    calls[which]++;
    if (slow) await new Promise((r) => setTimeout(r, slow));
    if (down[which]) throw Object.assign(new Error("connect ETIMEDOUT"), { name: "TypeError" });
    const body = which === "market" ? marketBody : bankBody;
    return { ok: true, status: 200, text: async () => body };
};

const fx = require("../server/services/fxRates");
const { panel } = require("../server/routes/tools");

let failures = 0;
const test = async (name, fn) => {
    try {
        await fn();
        console.log(`  ✓ ${name}`);
    } catch (err) {
        failures++;
        console.log(`  ✗ ${name}\n    ${err.stack}`);
    }
};

(async () => {
    console.log("Currency converter");
    const lib = await import(pathToFileURL(path.join(__dirname, "../client/src/pages/tools/fx.js")).href);

    await test("Vietcombank's XML: rates, '-' as not quoted, its time in Vietnam", () => {
        const b = fx.parseBank(BANK_XML);
        assert.deepStrictEqual(b.rows[0], { code: "DKK", buyCash: null, buyTransfer: 3728.26, sell: 3870.86 });
        assert.deepStrictEqual(b.rows[2], { code: "USD", buyCash: 25880, buyTransfer: 25910, sell: 26270 });
        assert.strictEqual(new Date(b.updatedAt).toISOString(), "2026-12-02T08:05:19.000Z", "3:05 PM in Vietnam = 08:05 UTC");
        assert.strictEqual(new Date(fx.bankTime("12/2/2026 12:30:00 AM")).toISOString(), "2026-12-01T17:30:00.000Z");
        assert.strictEqual(new Date(fx.bankTime("12/2/2026 12:30:00 PM")).toISOString(), "2026-12-02T05:30:00.000Z");
        assert.strictEqual(fx.bankTime("garbage"), null);
        assert.throws(() => fx.parseBank("<html>maintenance</html>"), /no rates/);
    });

    await test("ExchangeRate-API's JSON: only real codes and positive rates", () => {
        const m = fx.parseMarket(marketBody);
        assert.deepStrictEqual(Object.keys(m.rates).sort(), ["EUR", "JPY", "USD", "VND"]);
        assert.strictEqual(m.updatedAt, (NOW - 3600) * 1000);
        assert.throws(() => fx.parseMarket('{"result":"error","error-type":"quota-reached"}'), /quota-reached/);
        assert.throws(() => fx.parseMarket("<html>"), /not JSON/);
    });

    await test("both sources, fetched once for callers arriving together, then cached", async () => {
        slow = 30;
        const [a, b] = await Promise.all([fx.rates(), fx.rates()]);
        slow = 0;
        assert.deepStrictEqual(calls, { market: 1, bank: 1 });
        assert.strictEqual(a.market.rates.VND, 25971.157624);
        assert.strictEqual(a.bank.rows.length, 3);
        assert.strictEqual(a.marketError, null);
        assert.strictEqual(a.bankError, null);
        assert.strictEqual(a.market.stale, false);
        assert.deepStrictEqual(a, b);
        await fx.rates();
        assert.deepStrictEqual(calls, { market: 1, bank: 1 }, "cached: nobody is asked again");
    });

    await test("a source that fails keeps its last list, marked stale; the other is unaffected", async () => {
        // Past the bank's 15 minutes: pretend time moved on.
        const realNow = Date.now;
        Date.now = () => realNow() + 16 * 60 * 1000;
        try {
            down.bank = true;
            const r = await fx.rates();
            assert.strictEqual(calls.bank, 2, "asked again after 15 minutes");
            assert.strictEqual(calls.market, 1, "the market list is good until its next update (20 h away)");
            assert.strictEqual(r.bank.stale, true);
            assert.strictEqual(r.bank.rows.length, 3);
            assert.match(r.bankError, /Vietcombank did not answer/);
            assert.strictEqual(r.market.stale, false);
            down.bank = false;
            bankBody = BANK_XML.replace("26,270.00", "26,300.00");
            const back = await fx.rates();
            assert.strictEqual(back.bank.stale, false);
            assert.strictEqual(back.bank.rows[2].sell, 26300);
            assert.strictEqual(back.bankError, null);
        } finally {
            Date.now = realNow;
            down.bank = false;
        }
    });

    await test("route: GET /fx/rates", async () => {
        const app = express();
        app.use("/api/tools", panel);
        const server = await new Promise((res) => {
            const s = app.listen(0, () => res(s));
        });
        const body = await new Promise((resolve, reject) => {
            http.get({ port: server.address().port, path: "/api/tools/fx/rates" }, (res) => {
                let b = "";
                res.on("data", (c) => (b += c));
                res.on("end", () => resolve({ status: res.statusCode, json: JSON.parse(b) }));
            }).on("error", reject);
        });
        server.close();
        assert.strictEqual(body.status, 200);
        assert.ok(body.json.market.rates.EUR);
        assert.ok(body.json.bank.rows.length);
    });

    await test("amounts people type", () => {
        const p = lib.parseAmount;
        assert.strictEqual(p("1,500,000"), 1500000);
        assert.strictEqual(p(" 1.5m "), 1500000);
        assert.strictEqual(p("500k"), 500000);
        assert.strictEqual(p("2tr"), 2000000);
        assert.strictEqual(p("1ty"), 1e9);
        assert.strictEqual(p("1tỷ"), 1e9);
        assert.strictEqual(p(".5"), 0.5);
        assert.strictEqual(p(""), null);
        assert.ok(Number.isNaN(p("abc")));
        assert.ok(Number.isNaN(p("1.2.3")));
        assert.ok(Number.isNaN(p("-5")));
    });

    await test("conversion through the base, and Vietcombank's quotes", () => {
        const rates = { USD: 1, VND: 26000, EUR: 0.8 };
        assert.strictEqual(lib.convert(100, "USD", "VND", rates), 2600000);
        assert.strictEqual(lib.convert(2600000, "VND", "EUR", rates), 80);
        assert.strictEqual(lib.convert(1, "USD", "XXX", rates), null);
        const rows = fx.parseBank(BANK_XML).rows;
        assert.deepStrictEqual(lib.bankQuote(100, "USD", "VND", rows), {
            kind: "buy", code: "USD", cash: 2588000, transfer: 2591000, rateCash: 25880, rateTransfer: 25910,
        });
        const dkk = lib.bankQuote(10, "DKK", "VND", rows);
        assert.strictEqual(dkk.cash, null, "no cash rate quoted");
        assert.ok(Math.abs(dkk.transfer - 37282.6) < 1e-6);
        assert.deepStrictEqual(lib.bankQuote(2627000, "VND", "USD", rows), { kind: "sell", code: "USD", amount: 100, rate: 26270 });
        assert.strictEqual(lib.bankQuote(1, "USD", "EUR", rows), null, "neither side is VND");
        assert.strictEqual(lib.bankQuote(1, "VND", "JPY", rows), null, "not on the list");
    });

    await test("currency names and decimals", () => {
        assert.strictEqual(lib.minorUnits("VND"), 0);
        assert.strictEqual(lib.minorUnits("USD"), 2);
        assert.strictEqual(lib.minorUnits("KWD"), 3);
        assert.strictEqual(lib.currencyName("VND"), "Vietnamese Dong");
        assert.strictEqual(lib.currencyName("??"), "??");
    });

    console.log(failures ? `\n${failures} failed` : "\nall passed");
    process.exit(failures ? 1 : 0);
})();
