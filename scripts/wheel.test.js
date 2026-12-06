#!/usr/bin/env node
/**
 * Checks for Tools → Name wheel (client/src/pages/tools/wheel.js): entries are read one per
 * line; the winner is drawn without bias (rejection sampling) and the spin always lands
 * inside the drawn slice, never on a line, after the asked turns; the pointer reads the
 * slice the wheel stopped on; shuffle keeps every entry; the easing starts fast and ends at 1.
 * Run:  node scripts/wheel.test.js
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

(async () => {
    const w = await import(pathToFileURL(path.join(__dirname, "../client/src/pages/tools/wheel.js")).href);
    const TAU = Math.PI * 2;
    console.log("Name wheel");

    test("entries: one per line, trimmed, blanks dropped, capped", () => {
        assert.deepStrictEqual(w.parseEntries("  An \n\nBình\r\n  \nChi  "), ["An", "Bình", "Chi"]);
        assert.strictEqual(w.parseEntries("x\n".repeat(5000)).length, w.MAX_ENTRIES);
        assert.deepStrictEqual(w.parseEntries(""), []);
        assert.deepStrictEqual(w.dedupe(["a", "b", "a", "A"]), ["a", "b", "A"]);
    });

    test("randomInt: every value reachable, none beyond, no modulo bias", () => {
        // A fake 32-bit source walking the whole range near the top: values past the last
        // full multiple of n must be thrown away, not folded back onto the low indexes.
        const n = 3;
        const limit = Math.floor(2 ** 32 / n) * n;
        const draws = [limit, limit + 1, 2 ** 32 - 1, 5];
        let i = 0;
        assert.strictEqual(w.randomInt(n, () => draws[i++]), 5 % n);
        assert.strictEqual(i, 4, "the three draws at or past the limit were rejected");
        const counts = Array(7).fill(0);
        for (let k = 0; k < 70000; k++) counts[w.randomInt(7)]++;
        for (const c of counts) assert.ok(c > 9000 && c < 11000, `uneven: ${counts}`);
        assert.throws(() => w.randomInt(0), /n ≥ 1/);
    });

    test("the spin lands inside the chosen slice, never on a line, after the turns", () => {
        for (let trial = 0; trial < 5000; trial++) {
            const n = 1 + Math.floor(Math.random() * 60);
            const index = Math.floor(Math.random() * n);
            const current = (Math.random() - 0.5) * 100;
            const turns = 3 + Math.floor(Math.random() * 8);
            const end = w.targetRotation(current, index, n, { turns });
            assert.strictEqual(w.sliceAt(end, n), index, `n=${n} index=${index}`);
            assert.ok(end - current >= turns * TAU && end - current < (turns + 1) * TAU, "between turns and turns+1 full turns");
            const seg = TAU / n;
            const into = (((-end % TAU) + TAU) % TAU) / seg - index; // 0..1 across the slice
            assert.ok(into >= 0.1 - 1e-9 && into <= 0.9 + 1e-9, `too close to a line: ${into}`);
        }
    });

    test("the pointer reads the slice at the top", () => {
        assert.strictEqual(w.sliceAt(0, 4), 0);
        assert.strictEqual(w.sliceAt(-TAU / 4 - 0.01, 4), 1, "turning back a quarter brings slice 1 up");
        assert.strictEqual(w.sliceAt(TAU / 4 - 0.01, 4), 3);
        assert.strictEqual(w.sliceAt(123, 1), 0);
        assert.strictEqual(w.sliceAt(0, 0), -1);
    });

    test("shuffle keeps every entry; easing runs 0 → 1", () => {
        const list = Array.from({ length: 50 }, (_, i) => `n${i}`);
        const s = w.shuffle(list);
        assert.deepStrictEqual([...s].sort(), [...list].sort());
        assert.notDeepStrictEqual(s, list);
        assert.strictEqual(w.easeOut(0), 0);
        assert.strictEqual(w.easeOut(1), 1);
        assert.ok(w.easeOut(0.25) > 0.6, "most of the turning happens early");
        assert.strictEqual(w.easeOut(2), 1);
    });

    console.log(failures ? `\n${failures} failed` : "\nall passed");
    process.exit(failures ? 1 : 0);
})();
