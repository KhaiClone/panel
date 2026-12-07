#!/usr/bin/env node
/**
 * Checks for the Facebook page-source reader of Tools → Video downloader
 * (client/src/pages/tools/fbSource.js): the three ways a page carries a video (one MP4
 * with sound, DASH objects with nested segments, a DASH XML manifest), JSON escapes and
 * HTML-escaped copies, only https fbcdn.net links kept, the same file under two signatures
 * counted once, the link's expiry, the choices offered (picture joined with the best
 * sound, the MP4s, sound only), and a 5 MB page read quickly. The fixtures are built in
 * the shapes Facebook uses; no real page or link is in this file.
 * Run:  node scripts/fbSource.test.js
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

// A signed CDN link as it sits in the page's JSON: "\/" and "%" escapes.
const OE = "6760a1b2"; // hex seconds
const cdn = (file, sig = "abc") => `https://video.fsgn2-9.fna.fbcdn.net/v/t42.1790-2/${file}?_nc_cat=1&efg=eyJ2Ijoi%3D&oh=00_${sig}&oe=${OE}`;
const esc = (url) => JSON.stringify(url).slice(1, -1).replace(/\//g, "\\/").replace(/%/g, "\\u0025");

(async () => {
    const fb = await import(pathToFileURL(path.join(__dirname, "../client/src/pages/tools/fbSource.js")).href);
    console.log("Facebook page source");

    test("one MP4 with sound: HD and SD, escapes undone", () => {
        const page = `<html><script type="application/json" data-sjs>{"require":[["x",{"video":{"browser_native_hd_url":"${esc(cdn("hd_n.mp4"))}","browser_native_sd_url":"${esc(cdn("sd_n.mp4"))}","id":"123"}}]]}</script></html>`;
        const f = fb.parsePageSource(page);
        assert.deepStrictEqual(f.progressive.map((p) => p.quality), ["HD", "SD"]);
        assert.strictEqual(f.progressive[0].url, cdn("hd_n.mp4"));
        assert.strictEqual(f.progressive[0].expiresAt, parseInt(OE, 16) * 1000);
        assert.strictEqual(f.markers.browser_native_hd_url, 1);
    });

    test("older keys and the same file under two signatures counted once", () => {
        const page = `"playable_url":"${esc(cdn("a_n.mp4", "s1"))}" "playable_url_quality_hd":"${esc(cdn("a_n.mp4", "s2"))}" "sd_src":"${esc(cdn("b_n.mp4"))}"`;
        const f = fb.parsePageSource(page);
        assert.strictEqual(f.progressive.length, 2);
        assert.strictEqual(f.progressive.find((p) => p.url.includes("a_n")).quality, "HD", "the HD label wins for the same file");
    });

    test("DASH objects, nested segments, picture and sound apart", () => {
        const rep = (o) => JSON.stringify(o).replace(/\//g, "\\/");
        const page =
            `"all_video_dash_prefetch_representations":[{"representations":[` +
            rep({ base_url: cdn("v720_n.mp4"), bandwidth: 900000, codecs: "avc1.64001F", height: 720, mime_type: "video/mp4", segments: [{ start: 0, end: 822 }, { start: 823, end: 9000 }], width: 1280 }) +
            "," +
            rep({ base_url: cdn("v1080_n.mp4"), bandwidth: 2500000, height: 1080, mime_type: "video/mp4", segments: [{ start: 0, end: 1 }], width: 1920 }) +
            "," +
            rep({ base_url: cdn("a_hi_n.mp4"), bandwidth: 128000, codecs: "mp4a.40.2", height: 0, mime_type: "audio/mp4", width: 0 }) +
            "," +
            rep({ base_url: cdn("a_lo_n.mp4"), bandwidth: 48000, height: 0, mime_type: "audio/mp4", width: 0 }) +
            `],"video_id":"123"}]`;
        const f = fb.parsePageSource(page);
        assert.deepStrictEqual(f.video.map((v) => v.height), [1080, 720]);
        assert.deepStrictEqual(f.audio.map((a) => a.bandwidth), [128000, 48000]);
        const c = fb.choicesFrom(f);
        assert.deepStrictEqual(c.map((x) => x.label), ["1080p with sound", "720p with sound", "Sound only"]);
        assert.deepStrictEqual(c[0].parts, [{ url: cdn("v1080_n.mp4"), kind: "video" }, { url: cdn("a_hi_n.mp4"), kind: "audio" }]);
    });

    test("DASH XML manifest inside a JSON string", () => {
        const xml =
            `<?xml version="1.0"?><MPD><Period><AdaptationSet mimeType="video/mp4">` +
            `<Representation id="1" bandwidth="700000" width="854" height="480" FBQualityLabel="480p"><BaseURL>${cdn("x480_n.mp4").replace(/&/g, "&amp;")}</BaseURL></Representation>` +
            `</AdaptationSet><AdaptationSet contentType="audio"><Representation id="2" bandwidth="96000" mimeType="audio/mp4"><BaseURL>${cdn("xa_n.mp4").replace(/&/g, "&amp;")}</BaseURL></Representation></AdaptationSet></Period></MPD>`;
        const page = `{"dash_manifest":${JSON.stringify(xml)}}`;
        const f = fb.parsePageSource(page);
        assert.strictEqual(f.video[0].height, 480);
        assert.strictEqual(f.video[0].url, cdn("x480_n.mp4"), "&amp; undone");
        assert.strictEqual(f.audio[0].url, cdn("xa_n.mp4"));
    });

    test("an HTML-escaped copy (saved page, DevTools) reads the same", () => {
        const page = `<div data-store="{&quot;hd_src&quot;:&quot;${esc(cdn("e_n.mp4")).replace(/&/g, "&amp;")}&quot;}"></div>`;
        const f = fb.parsePageSource(page);
        assert.strictEqual(f.progressive.length, 1);
        assert.strictEqual(f.progressive[0].url, cdn("e_n.mp4"));
    });

    test("only https fbcdn.net links; nothing found says what was seen", () => {
        const page = `"browser_native_hd_url":"https:\\/\\/evil.example\\/v.mp4" "playable_url":"http:\\/\\/video.fbcdn.net\\/x.mp4" "base_url":"https:\\/\\/fbcdn.net.evil.example\\/y.mp4"`;
        const f = fb.parsePageSource(page);
        assert.deepStrictEqual([f.progressive.length, f.video.length, f.audio.length], [0, 0, 0]);
        assert.strictEqual(f.markers.browser_native_hd_url, 1);
        assert.deepStrictEqual(fb.choicesFrom(f), []);
        assert.strictEqual(fb.isFbCdn("https://scontent.fsgn2-1.fna.fbcdn.net/a.mp4"), true);
        assert.strictEqual(fb.isFbCdn("https://fbcdn.net.evil.example/a.mp4"), false);
        assert.deepStrictEqual(fb.parsePageSource("").markers, {});
    });

    test("picture streams without any sound are offered as such", () => {
        const page = `{"base_url":"${esc(cdn("only_n.mp4"))}","height":360,"mime_type":"video\\/mp4"}`;
        const c = fb.choicesFrom(fb.parsePageSource(page));
        assert.deepStrictEqual(c.map((x) => x.label), ["360p, no sound"]);
    });

    test("a page saved as one .mhtml file (quoted-printable) reads the same", () => {
        const line = `"browser_native_hd_url":"${esc(cdn("mh_n.mp4"))}"`;
        // Quoted-printable: "=" written =3D, lines cut at 40 with a soft "=" break.
        const qp = line.replace(/=/g, "=3D").match(/.{1,40}/g).join("=\r\n");
        const page = `From: <Saved by Blink>\r\nContent-Type: text/html\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n<html>${qp}</html>`;
        const f = fb.parsePageSource(page);
        assert.strictEqual(f.progressive.length, 1);
        assert.strictEqual(f.progressive[0].url, cdn("mh_n.mp4"));
    });

    test("the page title, without counters and the Facebook suffix", () => {
        assert.strictEqual(fb.titleOf("<title>(20+) Clip của nhóm &amp; bạn | Facebook</title>"), "Clip của nhóm & bạn");
        assert.strictEqual(fb.titleOf("<html>no title</html>"), "");
    });

    test("a 5 MB page is read in well under a second", () => {
        const filler = `<script>{"x":"${"a".repeat(1000)}"}</script>`.repeat(5000);
        const page = filler + `"browser_native_sd_url":"${esc(cdn("big_n.mp4"))}"` + filler;
        const t0 = Date.now();
        const f = fb.parsePageSource(page);
        const ms = Date.now() - t0;
        assert.strictEqual(f.progressive.length, 1);
        assert.ok(ms < 1000, `${ms} ms`);
    });

    console.log(failures ? `\n${failures} failed` : "\nall passed");
    process.exit(failures ? 1 : 0);
})();
