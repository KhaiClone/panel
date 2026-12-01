#!/usr/bin/env node
/**
 * Checks for Tools → Encode / Decode (client/src/pages/tools/codecs.js): known vectors
 * (RFC 4648 Base32, Base64, Morse…), Vietnamese and emoji surviving every byte codec and
 * every option, readable errors for input a codec cannot read (never a thrown error out of
 * runCodec), the JWT reader, and number bases past 64 bits.
 * Run:  node scripts/codecs.test.js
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
    const lib = await import(pathToFileURL(path.join(__dirname, "../client/src/pages/tools/codecs.js")).href);
    const { CODECS, codecById, runCodec, parseInBase, toBases } = lib;
    const enc = (id, text, opts) => runCodec(codecById(id), "encode", text, opts);
    const dec = (id, text, opts) => runCodec(codecById(id), "decode", text, opts);
    const SAMPLE = "Xin chào, Tiếng Việt đây! 😀 <a&b> \"q\" 'x' 100% ok\n\ttab";

    console.log("Encode / Decode");

    test("the list: unique ids, every codec can do something", () => {
        assert.strictEqual(new Set(CODECS.map((c) => c.id)).size, CODECS.length);
        for (const c of CODECS) assert.ok(c.custom || c.decode, c.id);
        for (const c of CODECS) assert.ok(c.custom || c.decodeOnly || c.encode, c.id);
    });

    test("every two-way codec gives back the text, with every option", () => {
        for (const c of CODECS.filter((x) => x.encode && x.decode && x.id !== "morse")) {
            const combos = [{}];
            for (const o of c.options || []) {
                const values = o.type === "toggle" ? [true, false] : o.type === "select" ? o.choices.map((ch) => ch.value) : [o.min, o.default, o.max];
                for (const v of values) combos.push({ [o.key]: v });
            }
            for (const opts of combos) {
                const e = enc(c.id, SAMPLE, opts);
                assert.strictEqual(e.error, null, `${c.id} ${JSON.stringify(opts)}: ${e.error}`);
                const d = dec(c.id, e.value, opts);
                assert.strictEqual(d.error, null, `${c.id} ${JSON.stringify(opts)}: ${d.error}`);
                assert.strictEqual(d.value, SAMPLE, `${c.id} ${JSON.stringify(opts)}`);
            }
        }
    });

    test("Base64: vectors, URL-safe, spaces, errors", () => {
        assert.strictEqual(enc("base64", "Hello").value, "SGVsbG8=");
        assert.strictEqual(enc("base64", "đ?>", { urlSafe: true }).value, "xJE_Pg");
        assert.strictEqual(dec("base64", "xJE_Pg").value, "đ?>");
        assert.strictEqual(dec("base64", "SGVs\n bG8=").value, "Hello");
        assert.match(dec("base64", "SGV$bG8=").error, /only A–Z/);
        assert.match(dec("base64", "SG=VsbG8").error, /pad the end/);
        assert.match(dec("base64", "SGVsb").error, /too many or too few/);
        assert.match(dec("base64", "/w==").warning, /not UTF-8/);
    });

    test("Base32: RFC 4648 vectors", () => {
        const v = { "": "", f: "MY======", fo: "MZXQ====", foo: "MZXW6===", foob: "MZXW6YQ=", fooba: "MZXW6YTB", foobar: "MZXW6YTBOI======" };
        for (const [plain, b32] of Object.entries(v)) {
            assert.strictEqual(enc("base32", plain).value, b32);
            assert.strictEqual(dec("base32", b32).value, plain);
        }
        assert.strictEqual(dec("base32", "mzxw 6ytb oi").value, "foobar");
        assert.match(dec("base32", "MZX1").error, /"1"/);
    });

    test("Hex and binary", () => {
        assert.strictEqual(enc("hex", "Hi").value, "48 69");
        assert.strictEqual(enc("hex", "Hi", { separator: "", upper: true }).value, "4869");
        assert.strictEqual(dec("hex", "0x48,0x69").value, "Hi");
        assert.strictEqual(dec("hex", "48:69").value, "Hi");
        assert.match(dec("hex", "486").error, /two digits/);
        assert.match(dec("hex", "4g").error, /"g"/);
        assert.strictEqual(enc("binary", "A").value, "01000001");
        assert.strictEqual(enc("binary", "đ").value, "11000100 10010001");
        assert.strictEqual(dec("binary", "0100000101000010").value, "AB");
        assert.match(dec("binary", "0100001").error, /7 bits/);
        assert.match(dec("binary", "0102").error, /"2"/);
    });

    test("ASCII / Unicode codes", () => {
        assert.strictEqual(enc("charcodes", "Hi").value, "72 105");
        assert.strictEqual(enc("charcodes", "Hi😀", { format: "hex" }).value, "U+0048 U+0069 U+1F600");
        assert.strictEqual(enc("charcodes", "😀").value, "128512");
        assert.strictEqual(dec("charcodes", "U+1F600, 0x41 66").value, "😀AB");
        assert.strictEqual(dec("charcodes", "48 69", { format: "hex" }).value, "Hi");
        assert.match(dec("charcodes", "4a").error, /hex digits/);
        assert.match(dec("charcodes", "U+110000").error, /U\+10FFFF/);
        assert.match(dec("charcodes", "7z").error, /"7z"/);
    });

    test("Morse", () => {
        assert.strictEqual(enc("morse", "SOS").value, "... --- ...");
        assert.strictEqual(enc("morse", "Hello  World").value, ".... . .-.. .-.. --- / .-- --- .-. .-.. -..");
        assert.strictEqual(dec("morse", ".... . .-.. .-.. --- / .-- --- .-. .-.. -..").value, "HELLO WORLD");
        assert.strictEqual(dec("morse", "•••/−−−").value, "S O");
        const vn = enc("morse", "Đi đâu?");
        assert.strictEqual(vn.value, "-.. .. / -.. .- ..- ..--..");
        assert.match(vn.warning, /^Accents were dropped/);
        assert.match(enc("morse", "a*b").warning, /"\*"/);
        const unk = dec("morse", "... ........ ...");
        assert.strictEqual(unk.value, "S#S");
        assert.match(unk.warning, /\.\.\.\.\.\.\.\./);
        assert.match(dec("morse", "...x").error, /"x"/);
    });

    test("URL, HTML, escapes", () => {
        assert.strictEqual(enc("url", "a b&c=đ").value, "a%20b%26c%3D%C4%91");
        assert.strictEqual(enc("url", "a b", { plus: true }).value, "a+b");
        assert.strictEqual(dec("url", "a+b", { plus: true }).value, "a b");
        assert.strictEqual(dec("url", "a+b").value, "a+b");
        assert.match(dec("url", "%E0%A4%A").error, /percent-encoding/);
        assert.strictEqual(enc("html", `<a href="x">Tom & 'J'</a>`).value, "&lt;a href=&quot;x&quot;&gt;Tom &amp; &#39;J&#39;&lt;/a&gt;");
        assert.strictEqual(enc("html", "đ😀", { nonAscii: true }).value, "&#273;&#128512;");
        assert.strictEqual(dec("html", "&lt;b&gt; &#273; &#x1F600; &copy; &AMP; &unknown; &#99999999;").value, "<b> đ 😀 © & &unknown; &#99999999;");
        assert.strictEqual(enc("escapes", "Xin chào\n\\").value, "Xin ch\\u00e0o\\n\\\\");
        assert.strictEqual(dec("escapes", "\\u{1F600}\\x41\\t\\q").value, "😀A\tq");
        assert.match(dec("escapes", "abc\\").error, /lone/);
        assert.match(dec("escapes", "\\u12").error, /4 hex digits/);
        assert.match(dec("escapes", "\\u{110000}").error, /Not valid/);
    });

    test("ROT13 / Caesar", () => {
        assert.strictEqual(enc("caesar", "Hello, World!").value, "Uryyb, Jbeyq!");
        assert.strictEqual(enc("caesar", "abc xyz", { shift: 3 }).value, "def abc");
        assert.strictEqual(dec("caesar", "def abc", { shift: 3 }).value, "abc xyz");
        assert.strictEqual(enc("caesar", "Việt", { shift: 1 }).value, "Wjệu", "only A–Z letters move");
    });

    test("JWT: header, payload, times, the signature warning", () => {
        const b64url = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
        const token = [b64url({ alg: "HS256", typ: "JWT" }), b64url({ sub: "42", name: "Khải", exp: 1700000000 }), "c2ln"].join(".");
        const r = dec("jwt", `Bearer ${token}`);
        assert.strictEqual(r.error, null);
        assert.match(r.value, /"alg": "HS256"/);
        assert.match(r.value, /"name": "Khải"/);
        assert.match(r.value, /exp: 2023-11-14 22:13:20 UTC — expired/);
        assert.match(r.warning, /signature is not checked/);
        assert.match(dec("jwt", "abc").error, /three parts/);
        assert.match(dec("jwt", "e30.!!!.x").error, /payload/);
        assert.strictEqual(codecById("jwt").encode, undefined);
    });

    test("number bases", () => {
        assert.strictEqual(parseInBase("0xff", 16), 255n);
        assert.strictEqual(parseInBase("1111_1111", 2), 255n);
        assert.strictEqual(parseInBase("zz", 36), 1295n);
        assert.strictEqual(parseInBase("-0o17", 8), -15n);
        assert.deepStrictEqual(toBases(255n), { 2: "11111111", 8: "377", 10: "255", 16: "FF" });
        assert.deepStrictEqual(toBases(35n, 36), { 2: "100011", 8: "43", 10: "35", 16: "23", 36: "Z" });
        const big = parseInBase("123456789012345678901234567890", 10);
        assert.strictEqual(toBases(big)[16], "18EE90FF6C373E0EE4E3F0AD2");
        assert.throws(() => parseInBase("129", 8), /"9" is not a digit in base 8/);
        assert.throws(() => parseInBase("", 10), /Type a number/);
    });

    test("runCodec never throws on bad input", () => {
        for (const c of CODECS.filter((x) => x.decode)) {
            for (const junk of ["%%%", "\\", "&#;", "@@@", "....... / x", "U+ZZZZ", "\u0000￿"]) {
                const r = runCodec(c, "decode", junk);
                assert.ok(typeof r.value === "string", `${c.id} ${JSON.stringify(junk)}`);
            }
        }
    });

    console.log(failures ? `\n${failures} failed` : "\nall passed");
    process.exit(failures ? 1 : 0);
})();
