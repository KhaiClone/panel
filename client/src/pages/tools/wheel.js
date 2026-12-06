// The maths of Tools → Name wheel, apart from the page so scripts/wheel.test.js
// runs it in Node. No imports.
//
// Geometry: slice i spans [i·seg, (i+1)·seg) clockwise from the pointer, which
// sits at the top. Turning the wheel clockwise by r (radians) brings the slice
// whose start is at angle (−r mod 2π) under the pointer. The winner is drawn
// first — with crypto randomness, no modulo bias — and the spin is aimed at a
// random spot inside that slice, so the animation only shows a choice already
// made fairly.

export const MAX_ENTRIES = 1000;
const TAU = Math.PI * 2;

const mod = (a, n) => ((a % n) + n) % n;

/** One name per line, trimmed, blank lines dropped, at most MAX_ENTRIES. */
export const parseEntries = (text) =>
    String(text ?? "")
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, MAX_ENTRIES);

/** A uniform float in [0, 1) from the browser's (or Node's) crypto. */
export const cryptoRandom = () => {
    const a = new Uint32Array(1);
    globalThis.crypto.getRandomValues(a);
    return a[0] / 2 ** 32;
};

/** A uniform integer in [0, n): rejection sampling on 32-bit draws, so no index is favoured. */
export const randomInt = (n, draw32 = () => globalThis.crypto.getRandomValues(new Uint32Array(1))[0]) => {
    if (!Number.isInteger(n) || n < 1) throw new Error("randomInt needs n ≥ 1");
    const limit = Math.floor(2 ** 32 / n) * n;
    let x;
    do x = draw32();
    while (x >= limit);
    return x % n;
};

/** Fisher–Yates with randomInt: every order equally likely. */
export const shuffle = (list, rnd = randomInt) => {
    const a = [...list];
    for (let i = a.length - 1; i > 0; i--) {
        const j = rnd(i + 1);
        [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
};

/** First occurrence of each name kept (case and spacing as typed). */
export const dedupe = (list) => [...new Set(list)];

/** The slice under the pointer when the wheel is turned by `rotation`. */
export const sliceAt = (rotation, n) => {
    if (!n) return -1;
    const seg = TAU / n;
    return Math.min(n - 1, Math.floor(mod(-rotation, TAU) / seg));
};

/**
 * Where to stop so slice `index` is under the pointer: at least `turns` full
 * turns past `current`, landing at a random spot between 10% and 90% of the
 * slice (never on a line, where nobody could tell who won).
 */
export const targetRotation = (current, index, n, { turns = 6, rand = cryptoRandom } = {}) => {
    const seg = TAU / n;
    const within = 0.1 + rand() * 0.8;
    const want = -(index + within) * seg; // the rotation (mod 2π) that puts that spot under the pointer
    return current + turns * TAU + mod(want - current, TAU);
};

/** Ease-out (quartic): fast at first, a long slow finish — like a real wheel. */
export const easeOut = (t) => 1 - (1 - Math.min(1, Math.max(0, t))) ** 4;
