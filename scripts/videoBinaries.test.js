#!/usr/bin/env node
/**
 * Checks for the programs behind Tools → Video downloader (server/services/videoBinaries.js):
 * yt-dlp and ffmpeg/ffprobe are installed from their GitHub releases only when the file
 * matches the SHA-256 the release publishes (a mismatch installs nothing and says so);
 * ffmpeg is unpacked with the system tar and only ffmpeg + ffprobe are kept; one install
 * serves every caller at once; yt-dlp is looked at again at most once a day (or on demand)
 * and swapped for the newest release; programs run with a stripped environment; wipe()
 * removes data/tools. GitHub (fetch) and the programs (child_process.spawn) are stubbed.
 * Run:  node scripts/videoBinaries.test.js
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const assert = require("assert");
const childProcess = require("child_process");
const { EventEmitter } = require("events");
const { PassThrough } = require("stream");

const { Response } = globalThis; // Node's own fetch Response, for the fake GitHub

const TMPROOT = fs.mkdtempSync(path.join(os.tmpdir(), "video-bins-test-"));
process.env.VIDEO_TOOLS_DIR = path.join(TMPROOT, "tools");
process.env.SOME_PANEL_SECRET = "never-passed-on";

const T = { "linux-x64": ["yt-dlp_linux", "ffmpeg-master-latest-linux64-gpl.tar.xz"], "linux-arm64": ["yt-dlp_linux_aarch64", "ffmpeg-master-latest-linuxarm64-gpl.tar.xz"], "win32-x64": ["yt-dlp.exe", "ffmpeg-master-latest-win64-gpl.zip"] }[`${process.platform}-${process.arch}`];
if (!T) {
    console.log(`skipped: no release assets for ${process.platform}-${process.arch}`);
    process.exit(0);
}
const [YT_ASSET, FF_ASSET] = T;
const EXE = process.platform === "win32" ? ".exe" : "";

// ── GitHub ───────────────────────────────────────────────────────────────────
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
const release = {
    latestTag: "2026.11.23",
    ytdlp: { "2026.11.23": Buffer.from("yt-dlp 2026.11.23 binary"), "2026.12.01": Buffer.from("yt-dlp 2026.12.01 binary") },
    ffmpeg: Buffer.from("pretend this is an archive"),
    badSum: false,
};
const fetched = [];
global.fetch = async (url, opts = {}) => {
    fetched.push(url);
    const u = String(url);
    if (u === "https://github.com/yt-dlp/yt-dlp/releases/latest" && opts.redirect === "manual") {
        return new Response(null, { status: 302, headers: { location: `https://github.com/yt-dlp/yt-dlp/releases/tag/${release.latestTag}` } });
    }
    let m = u.match(/^https:\/\/github\.com\/yt-dlp\/yt-dlp\/releases\/(?:latest\/download|download\/([^/]+))\/(.+)$/);
    if (m) {
        const tag = m[1] || release.latestTag;
        const bin = release.ytdlp[tag];
        if (m[2] === "SHA2-256SUMS") {
            const sum = release.badSum ? "0".repeat(64) : sha(bin);
            return new Response(`${sha(Buffer.from("other"))}  yt-dlp_macos\n${sum}  ${YT_ASSET}\n`);
        }
        if (m[2] === YT_ASSET) return new Response(bin, { headers: { "content-length": String(bin.length) } });
    }
    m = u.match(/^https:\/\/github\.com\/yt-dlp\/FFmpeg-Builds\/releases\/latest\/download\/(.+)$/);
    if (m) {
        if (m[1] === "checksums.sha256") return new Response(`${sha(release.ffmpeg)}  ${FF_ASSET}\n`);
        if (m[1] === FF_ASSET) return new Response(release.ffmpeg);
    }
    return new Response("not found", { status: 404 });
};

// ── The programs ─────────────────────────────────────────────────────────────
const spawned = [];
childProcess.spawn = (file, args, opts) => {
    spawned.push({ file, args, env: opts?.env });
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.exitCode = null;
    child.pid = 99;
    setImmediate(() => {
        let code = 0;
        if (/tar(\.exe)?$/.test(file)) {
            // Unpacks one folder with bin/ffmpeg, ffprobe, ffplay (+ docs).
            const dest = args[args.indexOf("-C") + 1];
            const bin = path.join(dest, "ffmpeg-master-latest-x-gpl", "bin");
            fs.mkdirSync(bin, { recursive: true });
            for (const n of ["ffmpeg", "ffprobe", "ffplay"]) fs.writeFileSync(path.join(bin, n + EXE), n);
            fs.mkdirSync(path.join(dest, "ffmpeg-master-latest-x-gpl", "doc"), { recursive: true });
        } else if (args[0] === "--version") {
            const content = fs.readFileSync(file, "utf8");
            child.stdout.write(`${content.split(" ")[1]}\n`);
        } else if (args[0] === "-version") {
            child.stdout.write("ffmpeg version N-129419-gtest Copyright (c) 2000-2026\n");
        } else code = 1;
        child.stdout.end();
        child.stderr.end();
        child.exitCode = code;
        child.emit("close", code);
    });
    return child;
};

const bins = require("../server/services/videoBinaries");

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
    console.log("Video downloader programs");

    await test("checksum lists are read in both formats", async () => {
        const a = "a".repeat(64);
        const b = "B".repeat(64);
        assert.deepStrictEqual(bins.parseSums(`${a}  yt-dlp_linux\r\n${b} *ffmpeg.zip\n\njunk line\n`), { "yt-dlp_linux": a, "ffmpeg.zip": b.toLowerCase() });
    });

    await test("a checksum mismatch installs nothing", async () => {
        release.badSum = true;
        try {
            await assert.rejects(bins.ensure(), (err) => err.status === 502 && /does not match the checksum/.test(err.message));
            assert.ok(!fs.existsSync(bins.YTDLP));
            assert.ok(!fs.existsSync(`${bins.YTDLP}.part`), "a bad download is not left behind");
            const s = bins.status();
            assert.strictEqual(s.installed, false);
            assert.match(s.error, /does not match/);
            assert.strictEqual(s.busy, false);
        } finally {
            release.badSum = false;
        }
    });

    await test("first use installs yt-dlp and ffmpeg — once, for every caller", async () => {
        fetched.length = 0;
        await Promise.all([bins.ensure(), bins.ensure(), bins.ensure()]);
        assert.strictEqual(fetched.filter((u) => u.endsWith(`/${YT_ASSET}`)).length, 1);
        assert.strictEqual(fetched.filter((u) => u.endsWith(`/${FF_ASSET}`)).length, 1);
        assert.deepStrictEqual(fs.readdirSync(bins.BIN).sort(), [`ffmpeg${EXE}`, `ffprobe${EXE}`, "versions.json", `yt-dlp${EXE}`].sort(), "ffplay and docs are not kept");
        const s = bins.status();
        assert.strictEqual(s.installed, true);
        assert.strictEqual(s.ytdlp, "2026.11.23");
        assert.strictEqual(s.ffmpeg, "N-129419-gtest");
        assert.strictEqual(s.error, null);
        assert.deepStrictEqual(fs.existsSync(bins.TMP) ? fs.readdirSync(bins.TMP) : [], [], "the archive and the unpacked folder are gone");
        if (process.platform !== "win32") assert.strictEqual(fs.statSync(bins.YTDLP).mode & 0o111, 0o111);
        // Installed → nothing is fetched again.
        fetched.length = 0;
        await bins.ensure();
        assert.strictEqual(fetched.length, 0);
    });

    await test("programs get a stripped environment", async () => {
        const env = spawned.find((s) => s.args[0] === "--version").env;
        assert.strictEqual(env.SOME_PANEL_SECRET, undefined);
        assert.strictEqual(env.PYTHONIOENCODING, "utf-8");
        assert.ok(env.PATH || env.Path === undefined);
    });

    await test("update: at most once a day, then the newest release", async () => {
        fetched.length = 0;
        const r = await bins.update();
        assert.deepStrictEqual(r, { updated: false, version: "2026.11.23" });
        assert.strictEqual(fetched.length, 0, "checked minutes ago: not asked again");
        release.latestTag = "2026.12.01";
        const forced = await bins.update({ force: true });
        assert.deepStrictEqual(forced, { updated: true, version: "2026.12.01" });
        assert.ok(fetched.some((u) => u.endsWith(`/download/2026.12.01/${YT_ASSET}`)));
        assert.strictEqual(fs.readFileSync(bins.YTDLP, "utf8"), "yt-dlp 2026.12.01 binary");
        const again = await bins.update({ force: true });
        assert.deepStrictEqual(again, { updated: false, version: "2026.12.01" });
        // A day later it looks by itself.
        const meta = JSON.parse(fs.readFileSync(path.join(bins.BIN, "versions.json"), "utf8"));
        fs.writeFileSync(path.join(bins.BIN, "versions.json"), JSON.stringify({ ...meta, checkedAt: Date.now() - 25 * 3600 * 1000 }));
        fetched.length = 0;
        await bins.update();
        assert.ok(fetched.includes("https://github.com/yt-dlp/yt-dlp/releases/latest"));
    });

    await test("a missing ffmpeg (deleted by hand) is installed again alone", async () => {
        fs.rmSync(path.join(bins.BIN, `ffprobe${EXE}`));
        fetched.length = 0;
        await bins.ensure();
        assert.ok(fetched.some((u) => u.endsWith(FF_ASSET)));
        assert.ok(!fetched.some((u) => u.endsWith(YT_ASSET)));
        assert.strictEqual(bins.status().installed, true);
    });

    await test("wipe removes data/tools", async () => {
        bins.wipe();
        assert.ok(!fs.existsSync(bins.ROOT));
        assert.strictEqual(bins.status().installed, false);
    });

    fs.rmSync(TMPROOT, { recursive: true, force: true });
    console.log(failures ? `\n${failures} failed` : "\nall passed");
    process.exit(failures ? 1 : 0);
})();
