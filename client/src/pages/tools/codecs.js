// Text encoders / decoders for Tools → Encode / Decode. Pure functions, no DOM,
// so scripts/codecs.test.js runs them in Node. Each codec:
//
//   { id, name, description, keywords, options?, decodeOnly?, custom? ,
//     encode(text, opts) → string | { value, warning },
//     decode(text, opts) → string | { value, warning } }
//
// A codec that cannot read its input throws CodecError — the page shows the
// message under the box. Byte-based codecs (Base64, Base32, Hex, Binary) work
// on the UTF-8 bytes of the text, so Vietnamese and emoji round-trip.

export class CodecError extends Error {}
const fail = (message) => {
    throw new CodecError(message);
};

const utf8 = new TextEncoder();
const fromUtf8 = (bytes) => new TextDecoder("utf-8").decode(bytes); // bad bytes → U+FFFD
const badUtf8 = (text) => text.includes("�");
const bytesResult = (bytes) => {
    const value = fromUtf8(bytes);
    return badUtf8(value) ? { value, warning: "Some bytes are not UTF-8 text; they show as �." } : value;
};

// ── Base64 ───────────────────────────────────────────────────────────────────

const toBase64 = (bytes) => {
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(bin);
};

export const fromBase64 = (text) => {
    let t = String(text).replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/");
    if (/[^A-Za-z0-9+/=]/.test(t)) fail("Not Base64: only A–Z, a–z, 0–9, + / (or - _) and = can appear.");
    t = t.replace(/=+$/, "");
    if (t.includes("=")) fail("Not Base64: = can only pad the end.");
    if (t.length % 4 === 1) fail("Not Base64: one character too many or too few.");
    const bin = atob(t + "=".repeat((4 - (t.length % 4)) % 4));
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
};

// ── Base32 (RFC 4648) ────────────────────────────────────────────────────────

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

const toBase32 = (bytes) => {
    let out = "";
    let value = 0;
    let bits = 0;
    for (const b of bytes) {
        value = ((value << 8) | b) & 0xfff;
        bits += 8;
        while (bits >= 5) {
            out += B32[(value >>> (bits - 5)) & 31];
            bits -= 5;
        }
    }
    if (bits > 0) out += B32[(value << (5 - bits)) & 31];
    return out + "=".repeat((8 - (out.length % 8)) % 8);
};

const fromBase32 = (text) => {
    const t = String(text).replace(/\s+/g, "").toUpperCase().replace(/=+$/, "");
    const bad = t.match(/[^A-Z2-7]/);
    if (bad) fail(`Not Base32: "${bad[0]}" is not one of A–Z, 2–7.`);
    const out = [];
    let value = 0;
    let bits = 0;
    for (const c of t) {
        value = ((value << 5) | B32.indexOf(c)) & 0xfff;
        bits += 5;
        if (bits >= 8) {
            out.push((value >>> (bits - 8)) & 255);
            bits -= 8;
        }
    }
    return Uint8Array.from(out);
};

// ── Hex / binary bytes ───────────────────────────────────────────────────────

const toHex = (bytes, { separator = " ", upper = false } = {}) => {
    const out = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(separator);
    return upper ? out.toUpperCase() : out;
};

const fromHex = (text) => {
    const t = String(text).replace(/0x/gi, "").replace(/[\s:,\-]+/g, "");
    const bad = t.match(/[^0-9a-f]/i);
    if (bad) fail(`Not hex: "${bad[0]}" is not 0–9 or A–F.`);
    if (t.length % 2) fail("Not hex: every byte is two digits, and one is missing.");
    const out = new Uint8Array(t.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(t.slice(i * 2, i * 2 + 2), 16);
    return out;
};

const toBits = (bytes, { separator = " " } = {}) => Array.from(bytes, (b) => b.toString(2).padStart(8, "0")).join(separator);

const fromBits = (text) => {
    const t = String(text).replace(/[\s,]+/g, "");
    const bad = t.match(/[^01]/);
    if (bad) fail(`Not binary: "${bad[0]}" is not 0 or 1.`);
    if (t.length % 8) fail(`Not binary: ${t.length} bits is not a whole number of bytes (8 bits each).`);
    const out = new Uint8Array(t.length / 8);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(t.slice(i * 8, i * 8 + 8), 2);
    return out;
};

// ── Character codes ──────────────────────────────────────────────────────────

const toCodes = (text, { format = "dec" } = {}) =>
    Array.from(String(text), (ch) => {
        const cp = ch.codePointAt(0);
        return format === "hex" ? `U+${cp.toString(16).toUpperCase().padStart(4, "0")}` : String(cp);
    }).join(" ");

const fromCodes = (text, { format = "dec" } = {}) => {
    const tokens = String(text).split(/[\s,;]+/).filter(Boolean);
    return tokens
        .map((tok) => {
            const m = tok.match(/^(U\+|0x|\\u|&#x)?([0-9a-f]+);?$/i);
            if (!m) fail(`Not a character code: "${tok}".`);
            const hex = !!m[1] || format === "hex";
            if (!hex && /[a-f]/i.test(m[2])) fail(`"${tok}" has hex digits — switch to Hex or write it as U+${m[2].toUpperCase()}.`);
            const cp = parseInt(m[2], hex ? 16 : 10);
            if (!(cp >= 0 && cp <= 0x10ffff)) fail(`${tok} is past the last Unicode character (U+10FFFF).`);
            return String.fromCodePoint(cp);
        })
        .join("");
};

// ── Morse ────────────────────────────────────────────────────────────────────

const MORSE = {
    A: ".-", B: "-...", C: "-.-.", D: "-..", E: ".", F: "..-.", G: "--.", H: "....", I: "..", J: ".---", K: "-.-", L: ".-..", M: "--",
    N: "-.", O: "---", P: ".--.", Q: "--.-", R: ".-.", S: "...", T: "-", U: "..-", V: "...-", W: ".--", X: "-..-", Y: "-.--", Z: "--..",
    0: "-----", 1: ".----", 2: "..---", 3: "...--", 4: "....-", 5: ".....", 6: "-....", 7: "--...", 8: "---..", 9: "----.",
    ".": ".-.-.-", ",": "--..--", "?": "..--..", "'": ".----.", "!": "-.-.--", "/": "-..-.", "(": "-.--.", ")": "-.--.-", "&": ".-...",
    ":": "---...", ";": "-.-.-.", "=": "-...-", "+": ".-.-.", "-": "-....-", "_": "..--.-", '"': ".-..-.", $: "...-..-", "@": ".--.-.",
};
const FROM_MORSE = Object.fromEntries(Object.entries(MORSE).map(([k, v]) => [v, k]));

/** "Tiếng Việt" → "Tieng Viet": Morse has no accents. */
const stripAccents = (s) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D");

const toMorse = (text) => {
    const plain = stripAccents(String(text)).toUpperCase();
    const skipped = new Set();
    const words = plain
        .split(/\s+/)
        .filter(Boolean)
        .map((w) =>
            Array.from(w)
                .map((ch) => MORSE[ch] || (skipped.add(ch), null))
                .filter(Boolean)
                .join(" "),
        )
        .filter(Boolean);
    const value = words.join(" / ");
    const notes = [];
    if (plain !== String(text).toUpperCase()) notes.push("accents were dropped");
    if (skipped.size) notes.push(`no Morse code for ${[...skipped].map((c) => `"${c}"`).join(" ")} (left out)`);
    return notes.length ? { value, warning: `${notes.join("; ")}.`.replace(/^./, (c) => c.toUpperCase()) } : value;
};

const fromMorse = (text) => {
    const norm = String(text).replace(/[·•∙●]/g, ".").replace(/[−–—]/g, "-");
    const bad = norm.match(/[^.\-\s/|\\]/);
    if (bad) fail(`Not Morse: "${bad[0]}" — use dots and dashes, a space between letters and / between words.`);
    const unknown = new Set();
    const value = norm
        .split(/\s*[/|\\]\s*|\n+|\s{3,}/)
        .map((w) =>
            w
                .split(/\s+/)
                .filter(Boolean)
                .map((code) => FROM_MORSE[code] || (unknown.add(code), "#"))
                .join(""),
        )
        .filter(Boolean)
        .join(" ");
    return unknown.size ? { value, warning: `Unknown code${unknown.size > 1 ? "s" : ""} ${[...unknown].join(" ")} shown as #.` } : value;
};

// ── URL, HTML, escapes ───────────────────────────────────────────────────────

const toUrl = (text, { plus = false } = {}) => {
    const out = encodeURIComponent(String(text));
    return plus ? out.replace(/%20/g, "+") : out;
};

const fromUrl = (text, { plus = false } = {}) => {
    const t = plus ? String(text).replace(/\+/g, " ") : String(text);
    try {
        return decodeURIComponent(t);
    } catch {
        return fail("Not valid percent-encoding: a % must be followed by two hex digits that make UTF-8 text.");
    }
};

const ENTITIES = {
    amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", copy: "©", reg: "®", trade: "™", hellip: "…", mdash: "—", ndash: "–",
    lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", laquo: "«", raquo: "»", bull: "•", middot: "·", deg: "°", plusmn: "±", times: "×",
    divide: "÷", euro: "€", pound: "£", yen: "¥", cent: "¢", sect: "§", para: "¶", larr: "←", rarr: "→", uarr: "↑", darr: "↓", hearts: "♥",
};

const toHtml = (text, { nonAscii = false } = {}) => {
    const out = String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
    return nonAscii ? out.replace(/[^\x00-\x7e]/gu, (c) => `&#${c.codePointAt(0)};`) : out;
};

const fromHtml = (text) =>
    String(text).replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (all, body) => {
        if (body[0] === "#") {
            const cp = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
            return cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : all;
        }
        return ENTITIES[body.toLowerCase()] ?? all;
    });

const SHORT_ESCAPES = { "\n": "\\n", "\t": "\\t", "\r": "\\r", "\\": "\\\\" };

const toEscapes = (text, { all = false } = {}) => {
    let out = "";
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        const c = text.charCodeAt(i);
        if (!all && SHORT_ESCAPES[ch]) out += SHORT_ESCAPES[ch];
        else if (all || c < 0x20 || c > 0x7e) out += `\\u${c.toString(16).padStart(4, "0")}`;
        else out += ch;
    }
    return out;
};

const fromEscapes = (text) => {
    const t = String(text);
    let out = "";
    for (let i = 0; i < t.length; i++) {
        if (t[i] !== "\\") {
            out += t[i];
            continue;
        }
        const n = t[++i];
        if (n === undefined) fail("Not valid: the text ends with a lone \\.");
        if (n === "u" && t[i + 1] === "{") {
            const end = t.indexOf("}", i);
            const hex = t.slice(i + 2, end);
            if (end < 0 || !/^[0-9a-f]{1,6}$/i.test(hex) || parseInt(hex, 16) > 0x10ffff) fail(`Not valid: \\u{${hex}…`);
            out += String.fromCodePoint(parseInt(hex, 16));
            i = end;
        } else if (n === "u" || n === "x") {
            const len = n === "u" ? 4 : 2;
            const hex = t.slice(i + 1, i + 1 + len);
            if (!new RegExp(`^[0-9a-f]{${len}}$`, "i").test(hex)) fail(`Not valid: \\${n}${hex} needs ${len} hex digits.`);
            out += String.fromCharCode(parseInt(hex, 16));
            i += len;
        } else {
            out += { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", v: "\v", 0: "\0" }[n] ?? n;
        }
    }
    return out;
};

// ── ROT13 / Caesar ───────────────────────────────────────────────────────────

const caesar = (text, shift) =>
    String(text).replace(/[a-z]/gi, (c) => {
        const base = c <= "Z" ? 65 : 97;
        return String.fromCharCode(((((c.charCodeAt(0) - base + shift) % 26) + 26) % 26) + base);
    });

// ── JWT (read only) ──────────────────────────────────────────────────────────

const readJwt = (token) => {
    const parts = String(token).trim().replace(/^Bearer\s+/i, "").split(".");
    if (parts.length < 2 || parts.length > 3) fail("Not a JWT: it has three parts joined by dots (header.payload.signature).");
    const part = (p, name) => {
        try {
            return JSON.parse(fromUtf8(fromBase64(p)));
        } catch {
            return fail(`Not a JWT: its ${name} is not Base64url JSON.`);
        }
    };
    const header = part(parts[0], "header");
    const payload = part(parts[1], "payload");
    const lines = ["// Header", JSON.stringify(header, null, 2), "", "// Payload", JSON.stringify(payload, null, 2)];
    const times = ["iat", "nbf", "exp"].filter((k) => Number.isFinite(payload?.[k]));
    if (times.length) {
        lines.push("");
        for (const k of times) {
            const at = new Date(payload[k] * 1000);
            const late = k === "exp" && at.getTime() < Date.now() ? " — expired" : "";
            lines.push(`// ${k}: ${at.toISOString().replace("T", " ").replace(/\.\d+Z$/, " UTC")}${late}`);
        }
    }
    return { value: lines.join("\n"), warning: "The signature is not checked — anyone can write a token that reads like this." };
};

// ── Number bases ─────────────────────────────────────────────────────────────

const DIGITS = "0123456789abcdefghijklmnopqrstuvwxyz";

/** A whole number written in `base` (2–36) → BigInt. Accepts 0b / 0o / 0x prefixes, _ and spaces. */
export const parseInBase = (text, base) => {
    let t = String(text).trim().toLowerCase().replace(/[\s_,]/g, "");
    let neg = false;
    if (t.startsWith("-")) {
        neg = true;
        t = t.slice(1);
    }
    const prefix = { 2: "0b", 8: "0o", 16: "0x" }[base];
    if (prefix && t.startsWith(prefix)) t = t.slice(2);
    if (!t) fail("Type a number.");
    let n = 0n;
    for (const ch of t) {
        const d = DIGITS.indexOf(ch);
        if (d < 0 || d >= base) fail(`"${ch}" is not a digit in base ${base}.`);
        n = n * BigInt(base) + BigInt(d);
    }
    return neg ? -n : n;
};

/** n → { 2, 8, 10, 16, [extra] }. */
export const toBases = (n, extra) => {
    const out = { 2: n.toString(2), 8: n.toString(8), 10: n.toString(10), 16: n.toString(16).toUpperCase() };
    if (extra && !out[extra]) out[extra] = n.toString(extra).toUpperCase();
    return out;
};

// ── The list ─────────────────────────────────────────────────────────────────

const bytes = (toText, fromText) => ({
    encode: (text, o) => toText(utf8.encode(String(text)), o),
    decode: (text, o) => bytesResult(fromText(text, o)),
});

export const CODECS = [
    {
        id: "base64",
        name: "Base64",
        description: "Bytes as A–Z a–z 0–9 + /. URL-safe uses - _ and drops the = padding.",
        keywords: ["b64", "base 64", "atob", "btoa", "base64url"],
        options: [{ key: "urlSafe", label: "URL-safe", type: "toggle" }],
        encode: (text, o = {}) => {
            const out = toBase64(utf8.encode(String(text)));
            return o.urlSafe ? out.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "") : out;
        },
        decode: (text) => bytesResult(fromBase64(text)),
    },
    {
        id: "base32",
        name: "Base32",
        description: "Bytes as A–Z and 2–7 (RFC 4648), as in 2FA secret keys.",
        keywords: ["base 32", "rfc4648", "totp", "2fa"],
        ...bytes(toBase32, fromBase32),
    },
    {
        id: "hex",
        name: "Hex",
        description: "Each UTF-8 byte as two hex digits.",
        keywords: ["hexadecimal", "base16", "base 16", "bytes"],
        options: [
            { key: "separator", label: "Between bytes", type: "select", choices: [{ value: " ", label: "Space" }, { value: "", label: "Nothing" }, { value: ":", label: "Colon" }], default: " " },
            { key: "upper", label: "Uppercase", type: "toggle" },
        ],
        ...bytes(toHex, fromHex),
    },
    {
        id: "binary",
        name: "Binary (bits)",
        description: "Each UTF-8 byte as 8 bits of 0 and 1.",
        keywords: ["bit", "bits", "binary", "base2", "nhi phan"],
        options: [{ key: "separator", label: "Between bytes", type: "select", choices: [{ value: " ", label: "Space" }, { value: "", label: "Nothing" }], default: " " }],
        ...bytes(toBits, fromBits),
    },
    {
        id: "charcodes",
        name: "ASCII / Unicode codes",
        description: "Each character as its code: 72 105, or U+0048 U+0069.",
        keywords: ["ascii", "char code", "charcode", "code point", "unicode", "ord", "chr"],
        options: [{ key: "format", label: "Write codes as", type: "select", choices: [{ value: "dec", label: "Decimal" }, { value: "hex", label: "Hex (U+)" }], default: "dec" }],
        encode: toCodes,
        decode: fromCodes,
    },
    {
        id: "morse",
        name: "Morse code",
        description: "Letters, digits and punctuation as dots and dashes; / between words.",
        keywords: ["morse", "telegraph", "dot dash"],
        encode: toMorse,
        decode: fromMorse,
    },
    {
        id: "url",
        name: "URL encoding",
        description: "Percent-encoding for a link or a query value (%20, %C3%A1…).",
        keywords: ["percent", "urlencode", "uri", "query string", "encodeURIComponent"],
        options: [{ key: "plus", label: "Spaces as +", type: "toggle" }],
        encode: toUrl,
        decode: fromUrl,
    },
    {
        id: "html",
        name: "HTML entities",
        description: "&amp; &lt; &gt; &quot; … and &#number; for any character.",
        keywords: ["html", "entity", "entities", "escape html", "xml"],
        options: [{ key: "nonAscii", label: "Also non-ASCII", type: "toggle" }],
        encode: toHtml,
        decode: fromHtml,
    },
    {
        id: "escapes",
        name: "Unicode escapes",
        description: "\\uXXXX, \\n, \\t … as in JSON and JavaScript strings.",
        keywords: ["escape", "unescape", "json string", "\\u", "javascript"],
        options: [{ key: "all", label: "Escape every character", type: "toggle" }],
        encode: toEscapes,
        decode: fromEscapes,
    },
    {
        id: "caesar",
        name: "ROT13 / Caesar",
        description: "Shifts each letter along the alphabet; 13 is ROT13.",
        keywords: ["rot13", "rot 13", "caesar", "shift cipher"],
        options: [{ key: "shift", label: "Shift", type: "number", min: 1, max: 25, default: 13 }],
        encode: (text, o = {}) => caesar(text, Number(o.shift) || 13),
        decode: (text, o = {}) => caesar(text, 26 - (Number(o.shift) || 13)),
    },
    {
        id: "jwt",
        name: "JWT (read)",
        description: "Shows a JSON Web Token's header and payload. Decoding only.",
        keywords: ["jwt", "json web token", "bearer", "token"],
        decodeOnly: true,
        decode: readJwt,
    },
    {
        id: "bases",
        name: "Number bases",
        description: "A whole number in binary, octal, decimal, hex — or any base 2–36.",
        keywords: ["base", "radix", "binary", "octal", "decimal", "hex", "bin", "oct", "dec", "bit", "he co so"],
        custom: true,
    },
];

export const codecById = (id) => CODECS.find((c) => c.id === id) || null;

/** Defaults of a codec's options. */
export const defaultOptions = (codec) => Object.fromEntries((codec?.options || []).map((o) => [o.key, o.default ?? (o.type === "toggle" ? false : "")]));

/** Run one direction: { value, warning, error } — never throws a CodecError. */
export const runCodec = (codec, direction, text, opts) => {
    const fn = codec?.[direction];
    if (!fn) return { value: "", warning: null, error: null };
    try {
        const r = fn(String(text ?? ""), { ...defaultOptions(codec), ...(opts || {}) });
        return typeof r === "string" ? { value: r, warning: null, error: null } : { value: r.value, warning: r.warning || null, error: null };
    } catch (err) {
        if (err instanceof CodecError) return { value: "", warning: null, error: err.message };
        throw err;
    }
};
