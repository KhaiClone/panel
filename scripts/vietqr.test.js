#!/usr/bin/env node
/**
 * Checks for Tools → VietQR (client/src/pages/tools/vietqr.js): the payload is the same,
 * character for character, as ArnTo-Auto's functions/vietQr.js builds (copied below as the
 * reference — Auto's matches api.vietqr.io's QR); CRC-16/CCITT-FALSE gives its standard
 * check value; a QR without an amount is the static kind (01 = 11, no field 54); notes lose
 * accents and symbols like on api.vietqr.io; bad input says what is wrong; a payload reads
 * back, and a changed one fails its CRC; the qrcode package encodes it. Also the shared bank
 * list (services/vietqrBanks.js) through GET /api/tools/vietqr/banks.
 * Run:  node scripts/vietqr.test.js
 */

const path = require("path");
const http = require("http");
const assert = require("assert");
const express = require("express");
const { pathToFileURL } = require("url");

// ── ArnTo-Auto's functions/vietQr.js, verbatim (the reference) ──────────────
const _tlv = (id, value) => `${id}${String(value.length).padStart(2, "0")}${value}`;
const _crc16 = (str) => {
    let crc = 0xffff;
    for (const byte of Buffer.from(str, "utf8")) {
        crc ^= byte << 8;
        for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
    return crc.toString(16).toUpperCase().padStart(4, "0");
};
const _payload = (bin, account, amount, addInfo) => {
    const body =
        _tlv("00", "01") +
        _tlv("01", "12") +
        _tlv("38", _tlv("00", "A000000727") + _tlv("01", _tlv("00", bin) + _tlv("01", account)) + _tlv("02", "QRIBFTTA")) +
        _tlv("53", "704") +
        _tlv("54", String(amount)) +
        _tlv("58", "VN") +
        _tlv("62", _tlv("08", addInfo)) +
        "6304";
    return body + _crc16(body);
};

// ── The bank list, from a stubbed VietQR ─────────────────────────────────────
let bankCalls = 0;
global.fetch = async (url) => {
    assert.strictEqual(String(url), "https://api.vietqr.io/v2/banks");
    bankCalls++;
    return { json: async () => ({ data: [{ shortName: "MBBank", bin: 970422, name: "Ngân hàng TMCP Quân đội", logo: "https://cdn/mb.png" }] }) };
};
const stub = (rel, exports) => {
    const p = require.resolve(path.join(__dirname, "..", "server", rel));
    require.cache[p] = { id: p, filename: p, loaded: true, exports };
};
stub("services/botTools", {});
stub("services/videoDownloader", {});
stub("services/fxRates", {});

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
    console.log("VietQR");
    const q = await import(pathToFileURL(path.join(__dirname, "../client/src/pages/tools/vietqr.js")).href);

    await test("CRC-16/CCITT-FALSE: the standard check value", () => {
        assert.strictEqual(q.crc16("123456789"), "29B1");
    });

    await test("the same string as ArnTo-Auto, character for character", () => {
        for (const [bin, account, amount, note] of [
            ["970422", "0123456789", 150000, "ARNTO 123"],
            ["970436", "1012345678", 1, "QUEST 77 ab"],
            ["970418", "AB12CD", 99999999, "x"],
        ]) {
            assert.strictEqual(q.buildPayload({ bin, account, amount, note }), _payload(bin, account, amount, note));
        }
    });

    await test("no amount: a static QR (01 = 11, no field 54); no note: no field 62", () => {
        const s = q.buildPayload({ bin: "970422", account: "0123456789" });
        assert.ok(s.startsWith("000201010211"));
        const r = q.parsePayload(s);
        assert.strictEqual(r.amount, null);
        assert.strictEqual(r.note, null);
        assert.ok(!/62\d\d08/.test(s));
        assert.strictEqual(r.crcOk, true);
    });

    await test("a card number goes as QRIBFTTC", () => {
        const r = q.parsePayload(q.buildPayload({ bin: "970422", account: "9704221234567890", card: true, amount: 5000 }));
        assert.strictEqual(r.card, true);
        assert.strictEqual(r.service, "QRIBFTTC");
    });

    await test("notes: accents and symbols out, as bank apps want", () => {
        assert.deepStrictEqual(q.cleanNote("Chuyển tiền đơn #123!"), { note: "Chuyen tien don 123", changed: true });
        assert.deepStrictEqual(q.cleanNote("  ARNTO   42 "), { note: "ARNTO 42", changed: false });
        assert.strictEqual(q.cleanNote("x".repeat(80)).note.length, q.NOTE_MAX);
        const r = q.parsePayload(q.buildPayload({ bin: "970422", account: "1", amount: 10, note: "Đặt hàng: Nitro 1 tháng" }));
        assert.strictEqual(r.note, "Dat hang Nitro 1 thang");
    });

    await test("bad input says what is wrong", () => {
        const bad = (o, re) => assert.throws(() => q.buildPayload(o), (e) => e instanceof q.VietQrError && re.test(e.message));
        bad({ bin: "", account: "1" }, /Pick the bank/);
        bad({ bin: "970422", account: "" }, /account number/);
        bad({ bin: "970422", account: "12-34" }, /letters and digits/);
        bad({ bin: "970422", account: "1".repeat(20) }, /19 at most/);
        bad({ bin: "970422", account: "1", amount: 1.5 }, /whole number/);
        bad({ bin: "970422", account: "1", amount: 0 }, /whole number/);
        bad({ bin: "970422", account: "1", amount: 1e14 }, /too large/);
    });

    await test("reading back, and a changed string fails its CRC", () => {
        const s = q.buildPayload({ bin: "970422", account: "0123456789", amount: 150000, note: "ARNTO 123" });
        assert.deepStrictEqual(q.parsePayload(s), {
            napas: true, bin: "970422", account: "0123456789", card: false, service: "QRIBFTTA",
            amount: 150000, currency: "704", note: "ARNTO 123", crcOk: true,
        });
        const tampered = s.replace("150000", "950000");
        assert.strictEqual(q.parsePayload(tampered).crcOk, false);
        assert.strictEqual(q.parsePayload(tampered).amount, 950000);
        assert.throws(() => q.parsePayload("hello"), /Not an EMVCo QR|breaks off/);
        assert.throws(() => q.parsePayload("000201010212381"), /breaks off/);
        assert.throws(() => q.parsePayload(""), /Paste/);
    });

    await test("the qrcode package encodes it", async () => {
        const QRCode = require(path.join(__dirname, "../client/node_modules/qrcode"));
        const s = q.buildPayload({ bin: "970422", account: "0123456789", amount: 150000, note: "x".repeat(50) });
        const url = await QRCode.toDataURL(s, { errorCorrectionLevel: "M" });
        assert.ok(url.startsWith("data:image/png;base64,"));
    });

    await test("route: GET /vietqr/banks, kept a day", async () => {
        const { panel } = require("../server/routes/tools");
        const app = express();
        app.use("/api/tools", panel);
        const server = await new Promise((res) => {
            const s = app.listen(0, () => res(s));
        });
        const get = () =>
            new Promise((resolve, reject) => {
                http.get({ port: server.address().port, path: "/api/tools/vietqr/banks" }, (res) => {
                    let b = "";
                    res.on("data", (c) => (b += c));
                    res.on("end", () => resolve(JSON.parse(b)));
                }).on("error", reject);
            });
        const a = await get();
        await get();
        server.close();
        assert.deepStrictEqual(a.banks, [{ code: "MBBank", bin: "970422", name: "Ngân hàng TMCP Quân đội", logo: "https://cdn/mb.png" }]);
        assert.strictEqual(bankCalls, 1);
    });

    console.log(failures ? `\n${failures} failed` : "\nall passed");
    process.exit(failures ? 1 : 0);
})();
