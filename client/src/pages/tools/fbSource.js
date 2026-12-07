// Video links out of a Facebook page's source, for posts the panel cannot open
// itself — private groups only their members see. The owner, signed in, copies
// the page source (Ctrl+U → Ctrl+A → Ctrl+C, or saves the page) and pastes it on
// Tools → Video downloader. It is read HERE, in the browser: the source carries
// the owner's Facebook session data, so it never goes to the panel — only the
// video links found in it do (the panel downloads https://*.fbcdn.net only).
// No imports, so scripts/fbSource.test.js runs it in Node.
//
// Facebook puts a video in the page three ways, all inside JSON strings:
//   - one MP4 with sound: browser_native_hd_url / _sd_url, playable_url(_quality_hd),
//     and the older hd_src / sd_src
//   - DASH, sound and picture apart: objects with base_url, mime_type, height…
//   - DASH as an XML manifest: <Representation …><BaseURL>…</BaseURL>
// A picture-only stream is offered merged with the best sound stream (the panel
// joins them with ffmpeg).

const PROGRESSIVE = {
    browser_native_hd_url: "HD",
    playable_url_quality_hd: "HD",
    hd_src_no_ratelimit: "HD",
    hd_src: "HD",
    browser_native_sd_url: "SD",
    playable_url: "SD",
    sd_src_no_ratelimit: "SD",
    sd_src: "SD",
};
const PROGRESSIVE_RE = new RegExp(`"(${Object.keys(PROGRESSIVE).join("|")})"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`, "g");
const MANIFEST_RE = /"(dash_manifest_xml_string|dash_manifest|manifest_xml)"\s*:\s*"((?:[^"\\]|\\.)*)"/g;
const BASE_URL_RE = /"base_url"\s*:\s*"/g;

/** A JSON string body ("https:\/\/…%…") as text, or null. */
const unjson = (s) => {
    try {
        return JSON.parse(`"${s}"`);
    } catch {
        return null;
    }
};

const unxml = (s) => s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'");

/** Only Facebook's video CDN, over https — what the panel will agree to download. */
export const isFbCdn = (url) => {
    try {
        const u = new URL(url);
        return u.protocol === "https:" && (u.hostname === "fbcdn.net" || u.hostname.endsWith(".fbcdn.net"));
    } catch {
        return false;
    }
};

/** When a signed link stops working: its `oe` parameter, hex seconds. */
export const expiresAt = (url) => {
    try {
        const t = parseInt(new URL(url).searchParams.get("oe"), 16);
        return Number.isFinite(t) && t > 1e9 ? t * 1000 : null;
    } catch {
        return null;
    }
};

// The same file under different signatures: same path.
const keyOf = (url) => {
    try {
        return new URL(url).pathname;
    } catch {
        return url;
    }
};

/** The JSON object around index `i` (walks out to its braces), parsed, or null. */
const objectAround = (src, i) => {
    let depth = 0;
    let start = -1;
    for (let k = i; k >= 0 && i - k < 20_000; k--) {
        const c = src[k];
        if (c === "}") depth++;
        else if (c === "{") {
            if (depth === 0) {
                start = k;
                break;
            }
            depth--;
        }
    }
    if (start < 0) return null;
    depth = 0;
    let inStr = false;
    for (let k = start; k < src.length && k - start < 50_000; k++) {
        const c = src[k];
        if (inStr) {
            if (c === "\\") k++;
            else if (c === '"') inStr = false;
        } else if (c === '"') inStr = true;
        else if (c === "{") depth++;
        else if (c === "}" && --depth === 0) {
            try {
                return JSON.parse(src.slice(start, k + 1));
            } catch {
                return null;
            }
        }
    }
    return null;
};

const kindOf = (mime) => (/^audio\//i.test(mime || "") ? "audio" : /^video\//i.test(mime || "") ? "video" : null);

/** <Representation> blocks of a DASH manifest → streams. */
const fromManifest = (xml, add) => {
    for (const set of xml.matchAll(/<AdaptationSet\b([^>]*)>([\s\S]*?)<\/AdaptationSet>/g)) {
        const setMime = (set[1].match(/\bmimeType="([^"]+)"/) || [])[1] || (set[1].match(/\bcontentType="([^"]+)"/) || [])[1];
        for (const rep of set[2].matchAll(/<Representation\b([^>]*)>([\s\S]*?)<\/Representation>/g)) {
            const attr = (name) => (rep[1].match(new RegExp(`\\b${name}="([^"]*)"`)) || [])[1];
            const base = (rep[2].match(/<BaseURL>([\s\S]*?)<\/BaseURL>/) || [])[1];
            if (!base) continue;
            const mime = attr("mimeType") || (setMime && !setMime.includes("/") ? `${setMime}/mp4` : setMime);
            add({ url: unxml(base.trim()), kind: kindOf(mime), height: Number(attr("height")) || null, width: Number(attr("width")) || null, bandwidth: Number(attr("bandwidth")) || null });
        }
    }
};

/**
 * A page saved as one file (.mhtml, Chrome's "Webpage, Single File") is
 * quoted-printable: lines cut with "=" and bytes written as "=3D". Undone here,
 * enough for the ASCII links; anything else is returned as it was.
 */
export const normalizeSource = (text) => {
    const s = String(text ?? "");
    if (!/Content-Transfer-Encoding:\s*quoted-printable/i.test(s.slice(0, 20_000))) return s;
    return s.replace(/=\r?\n/g, "").replace(/=([0-9A-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
};

/** The page's own title, without Facebook's counters and suffix. */
export const titleOf = (text) => {
    const raw = (String(text ?? "").match(/<title[^>]*>([^<]*)<\/title>/i) || [])[1];
    if (!raw) return "";
    return unxml(raw)
        .replace(/^\(\d+\+?\)\s*/, "")
        .replace(/\s*\|\s*Facebook\s*$/i, "")
        .trim()
        .slice(0, 120);
};

/**
 * Every video in a page source: { progressive: [{ quality, url, expiresAt }],
 * video: [{ height, width, bandwidth, url }], audio: [{ bandwidth, url }],
 * markers: { key: count } }. markers says what was seen even when no link was
 * usable — enough to tell "this is not a video page" from "Facebook changed".
 */
export const parsePageSource = (raw) => {
    const text = normalizeSource(raw);
    // Saved pages and DevTools copies can carry the JSON HTML-escaped.
    const sources = text.includes("&quot;") ? [text, text.replace(/&quot;/g, '"').replace(/&amp;/g, "&")] : [text];
    const progressive = new Map();
    const streams = new Map();
    const markers = {};
    const mark = (k) => (markers[k] = (markers[k] || 0) + 1);
    const addStream = (s) => {
        if (!s.url || !isFbCdn(s.url) || !s.kind) return;
        const k = keyOf(s.url);
        const prev = streams.get(k);
        if (!prev || (s.height || 0) > (prev.height || 0)) streams.set(k, s);
    };

    for (const src of sources) {
        for (const m of src.matchAll(PROGRESSIVE_RE)) {
            mark(m[1]);
            const url = unjson(m[2]);
            if (!url || !isFbCdn(url)) continue;
            const quality = PROGRESSIVE[m[1]];
            const k = keyOf(url);
            const prev = progressive.get(k);
            if (!prev || (prev.quality === "SD" && quality === "HD")) progressive.set(k, { quality, url });
        }
        for (const m of src.matchAll(MANIFEST_RE)) {
            mark(m[1]);
            const xml = unjson(m[2]);
            if (xml && xml.includes("<Representation")) fromManifest(xml, addStream);
        }
        for (const m of src.matchAll(BASE_URL_RE)) {
            mark("base_url");
            const o = objectAround(src, m.index);
            if (!o || typeof o.base_url !== "string") continue;
            addStream({ url: o.base_url, kind: kindOf(o.mime_type), height: Number(o.height) || null, width: Number(o.width) || null, bandwidth: Number(o.bandwidth) || null });
        }
    }

    const all = [...streams.values()];
    const byBandwidth = (a, b) => (b.bandwidth || 0) - (a.bandwidth || 0);
    return {
        progressive: [...progressive.values()]
            .sort((a, b) => (a.quality === b.quality ? 0 : a.quality === "HD" ? -1 : 1))
            .map((p) => ({ ...p, expiresAt: expiresAt(p.url) })),
        video: all.filter((s) => s.kind === "video").sort((a, b) => (b.height || 0) - (a.height || 0) || byBandwidth(a, b)),
        audio: all.filter((s) => s.kind === "audio").sort(byBandwidth),
        markers,
    };
};

/**
 * What the page can offer: [{ id, label, note, parts: [{ url, kind }] }] —
 * one MP4 with sound, or a picture stream joined with the best sound stream,
 * or the sound alone. Best first.
 */
export const choicesFrom = (found) => {
    const out = [];
    const bestAudio = found.audio[0] || null;
    const seen = new Set();
    for (const v of found.video) {
        const tag = v.height ? `${v.height}p` : "Video";
        if (seen.has(tag)) continue; // one per height: the best bitrate came first
        seen.add(tag);
        out.push(
            bestAudio
                ? { id: `dash-${tag}`, label: `${tag} with sound`, note: "Picture and sound are joined by the panel", parts: [{ url: v.url, kind: "video" }, { url: bestAudio.url, kind: "audio" }] }
                : { id: `dash-${tag}`, label: `${tag}, no sound`, note: "The page had no sound stream", parts: [{ url: v.url, kind: "video" }] },
        );
    }
    found.progressive.forEach((p, i) => {
        out.push({ id: `mp4-${p.quality}-${i}`, label: `${p.quality} MP4`, note: "One file with sound, as Facebook serves it", parts: [{ url: p.url, kind: "av" }] });
    });
    if (bestAudio) out.push({ id: "audio", label: "Sound only", note: "M4A", parts: [{ url: bestAudio.url, kind: "audio" }] });
    return out;
};
