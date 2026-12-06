#!/usr/bin/env node
/**
 * services/paymentAccountStore.js — danh sách tài khoản ngân hàng nhận tiền cho
 * các hệ thống thu tự động + tài khoản active. ArnTo-Auto đọc tài khoản active
 * qua /api/external/pricing; null = lùi về .env.
 * Run:  node scripts/paymentAccounts.test.js
 *
 * Stub server/db bằng một kv trong RAM (store chỉ dùng get/set một ô).
 */

const assert = require("assert");

// In-memory stand-in for server/db — the store keeps everything under one key.
const mem = {};
const dbPath = require.resolve("../server/db");
require.cache[dbPath] = {
    id: dbPath,
    filename: dbPath,
    loaded: true,
    exports: {
        get: async (k) => (k in mem ? mem[k] : null),
        set: async (k, v) => {
            mem[k] = v;
        },
    },
};

const store = require("../server/services/paymentAccountStore");

let failures = 0;
const test = async (name, fn) => {
    try {
        for (const k of Object.keys(mem)) delete mem[k];
        await fn();
        console.log(`  ✓ ${name}`);
    } catch (err) {
        failures++;
        console.log(`  ✗ ${name}\n    ${err.stack}`);
    }
};
const rejects = async (fn, status) => {
    try {
        await fn();
    } catch (err) {
        assert.strictEqual(err.status, status, `expected ${status}, got ${err.status}: ${err.message}`);
        return err;
    }
    throw new Error(`expected a ${status} error`);
};

const AcctA = { label: "TPBank main", bankCode: "TPB", bankAccount: "0123456789", bankHolder: "NGUYEN VAN A" };
const AcctB = { bankCode: "MB", bankAccount: "9988776655", bankHolder: "NGUYEN VAN B" };

(async () => {
    console.log("paymentAccountStore");

    await test("empty to start, no active, active() = null", async () => {
        const s = await store.list();
        assert.deepStrictEqual(s.accounts, []);
        assert.strictEqual(s.activeId, null);
        assert.strictEqual(await store.active(), null);
    });

    await test("the first account added becomes active", async () => {
        const s = await store.add(AcctA);
        assert.strictEqual(s.accounts.length, 1);
        assert.strictEqual(s.activeId, s.accounts[0].id);
        const a = await store.active();
        assert.strictEqual(a.bankAccount, "0123456789");
        assert.strictEqual(a.bankHolder, "NGUYEN VAN A");
        assert.strictEqual(a.label, "TPBank main");
    });

    await test("a second account does NOT steal active", async () => {
        const s1 = await store.add(AcctA);
        const firstId = s1.activeId;
        const s2 = await store.add(AcctB);
        assert.strictEqual(s2.accounts.length, 2);
        assert.strictEqual(s2.activeId, firstId);
    });

    await test("label defaults to the bank code when left blank", async () => {
        const s = await store.add(AcctB);
        assert.strictEqual(s.accounts[0].label, "MB");
    });

    await test("account number: spaces stripped, letters/digits only", async () => {
        const s = await store.add({ ...AcctA, bankAccount: "0123 4567 89" });
        assert.strictEqual(s.accounts[0].bankAccount, "0123456789");
        await rejects(() => store.add({ ...AcctA, bankAccount: "12-34" }), 400);
    });

    await test("missing required fields are rejected (400)", async () => {
        await rejects(() => store.add({ bankCode: "", bankAccount: "1", bankHolder: "X" }), 400);
        await rejects(() => store.add({ bankCode: "MB", bankAccount: "", bankHolder: "X" }), 400);
        await rejects(() => store.add({ bankCode: "MB", bankAccount: "1", bankHolder: "" }), 400);
    });

    await test("setActive switches the active account", async () => {
        await store.add(AcctA);
        const s = await store.add(AcctB);
        const secondId = s.accounts[1].id;
        const after = await store.setActive(secondId);
        assert.strictEqual(after.activeId, secondId);
        assert.strictEqual((await store.active()).bankCode, "MB");
        await rejects(() => store.setActive("nope"), 400);
    });

    await test("update edits fields, keeps id and active", async () => {
        const s = await store.add(AcctA);
        const id = s.accounts[0].id;
        const after = await store.update(id, { bankHolder: "NGUYEN VAN C", label: "renamed" });
        assert.strictEqual(after.accounts[0].id, id);
        assert.strictEqual(after.activeId, id);
        assert.strictEqual(after.accounts[0].bankHolder, "NGUYEN VAN C");
        assert.strictEqual(after.accounts[0].label, "renamed");
        await rejects(() => store.update("nope", { label: "x" }), 400);
    });

    await test("removing the active account moves active to the first remaining", async () => {
        const s1 = await store.add(AcctA); // active
        const activeId = s1.activeId;
        const s2 = await store.add(AcctB);
        const otherId = s2.accounts[1].id;
        const after = await store.remove(activeId);
        assert.strictEqual(after.accounts.length, 1);
        assert.strictEqual(after.activeId, otherId);
    });

    await test("removing the last account clears active (bot falls back to .env)", async () => {
        const s = await store.add(AcctA);
        const after = await store.remove(s.accounts[0].id);
        assert.deepStrictEqual(after.accounts, []);
        assert.strictEqual(after.activeId, null);
        assert.strictEqual(await store.active(), null);
        await rejects(() => store.remove("nope"), 400);
    });

    console.log(failures ? `\n${failures} test(s) failed` : "\nAll passed");
    process.exit(failures ? 1 : 0);
})();
