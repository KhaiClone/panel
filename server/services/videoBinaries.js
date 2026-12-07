// ─────────────────────────────────────────────────────────────────────────────
//  The programs behind Tools → Video downloader: yt-dlp and ffmpeg/ffprobe,
//  kept by the panel itself on whichever machine runs it (the user's choice,
//  2026-12-01 — no node had them, and the panel moves).
//
//    data/tools/bin        yt-dlp, ffmpeg, ffprobe + versions.json
//    data/tools/downloads  one folder per download, deleted after an hour
//    data/tools/cache      yt-dlp's own cache (player signatures)
//    data/tools/tmp        archives being unpacked, per-run config files
//
//  data/tools is never backed up or carried by a panel move (those take named
//  .sqlite files only). On the machine a move leaves, it is deleted outright
//  when the old panel is fenced (videoDownloader registers that).
//
//  Downloads come from the projects' own GitHub releases and must match the
//  SHA-256 the release publishes, or nothing is installed:
//    yt-dlp  github.com/yt-dlp/yt-dlp        (SHA2-256SUMS)
//    ffmpeg  github.com/yt-dlp/FFmpeg-Builds  (checksums.sha256) — the builds
//            yt-dlp recommends; one static binary, no system packages.
//  yt-dlp breaks whenever a site changes, so it is checked for a new release
//  at most once a day, when the tool is used and nothing is downloading.
// ─────────────────────────────────────────────────────────────────────────────
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { Readable } = require("stream");
const { once } = require("events");
const { spawn } = require("child_process");

const ROOT = process.env.VIDEO_TOOLS_DIR || path.join(__dirname, "../../data/tools");
const BIN = path.join(ROOT, "bin");
const DOWNLOADS = path.join(ROOT, "downloads");
const CACHE = path.join(ROOT, "cache");
const TMP = path.join(ROOT, "tmp");
const META = path.join(BIN, "versions.json");

const EXE = process.platform === "win32" ? ".exe" : "";
const YTDLP = path.join(BIN, `yt-dlp${EXE}`);
const FFMPEG = path.join(BIN, `ffmpeg${EXE}`);
const FFPROBE = path.join(BIN, `ffprobe${EXE}`);

const YTDLP_RELEASES = "https://github.com/yt-dlp/yt-dlp/releases";
const FFMPEG_LATEST = "https://github.com/yt-dlp/FFmpeg-Builds/releases/latest/download";

// Release asset names per platform. Linux x64 is what every node runs today.
const TARGETS = {
    "linux-x64": { ytdlp: "yt-dlp_linux", ffmpeg: "ffmpeg-master-latest-linux64-gpl.tar.xz" },
    "linux-arm64": { ytdlp: "yt-dlp_linux_aarch64", ffmpeg: "ffmpeg-master-latest-linuxarm64-gpl.tar.xz" },
    "win32-x64": { ytdlp: "yt-dlp.exe", ffmpeg: "ffmpeg-master-latest-win64-gpl.zip" },
};
const target = () => TARGETS[`${process.platform}-${process.arch}`] || null;

const DAY = 24 * 60 * 60 * 1000;
const DOWNLOAD_TIMEOUT_MS = 15 * 60 * 1000;

const _err = (message, status = 400) => Object.assign(new Error(message), { status });

// ── State ────────────────────────────────────────────────────────────────────

// What the page shows while a first install or an update runs.
let progress = { busy: false, step: null, received: 0, total: 0, error: null };
let running = null; // the install / update in flight, shared by every caller

const readMeta = () => {
    try {
        return JSON.parse(fs.readFileSync(META, "utf8"));
    } catch {
        return {};
    }
};
const writeMeta = (patch) => {
    fs.mkdirSync(BIN, { recursive: true });
    fs.writeFileSync(META, JSON.stringify({ ...readMeta(), ...patch }, null, 2));
};

const installed = () => fs.existsSync(YTDLP) && fs.existsSync(FFMPEG) && fs.existsSync(FFPROBE);

const status = () => {
    const meta = readMeta();
    return {
        supported: !!target(),
        platform: `${process.platform}-${process.arch}`,
        installed: installed(),
        ytdlp: fs.existsSync(YTDLP) ? meta.ytdlp || "unknown" : null,
        ffmpeg: fs.existsSync(FFMPEG) ? meta.ffmpeg || "unknown" : null,
        checkedAt: meta.checkedAt || null,
        ...progress,
    };
};

// ── Running a program ────────────────────────────────────────────────────────

// Only what the programs need: never the panel's own secrets, and never a proxy
// from the host's environment (a proxy is given per run, in a config file).
const ENV_KEEP = ["PATH", "HOME", "USERPROFILE", "TEMP", "TMP", "TMPDIR", "SystemRoot", "SYSTEMROOT", "WINDIR", "LANG", "LC_ALL", "TZ"];
const toolEnv = () => {
    const env = {};
    for (const k of ENV_KEEP) if (process.env[k] !== undefined) env[k] = process.env[k];
    env.PYTHONIOENCODING = "utf-8";
    env.PYTHONUTF8 = "1";
    return env;
};

/**
 * Start `file args`. On Linux it gets its own process group, so killTree() also
 * stops the ffmpeg that yt-dlp starts under it.
 */
const start = (file, args, { cwd } = {}) =>
    spawn(file, args, {
        cwd: cwd || ROOT,
        env: toolEnv(),
        windowsHide: true,
        detached: process.platform !== "win32",
        stdio: ["ignore", "pipe", "pipe"],
    });

const killTree = (child) => {
    if (!child || child.exitCode !== null || child.killed) return;
    try {
        if (process.platform === "win32") {
            spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
        } else {
            process.kill(-child.pid, "SIGKILL");
        }
    } catch {
        try {
            child.kill("SIGKILL");
        } catch {
            /* already gone */
        }
    }
};

/** Run to the end: { code, stdout, stderr }. stdout is kept up to `maxStdout` bytes. */
const run = (file, args, { timeoutMs = 60_000, maxStdout = 1024 * 1024, cwd } = {}) =>
    new Promise((resolve, reject) => {
        let child;
        try {
            child = start(file, args, { cwd });
        } catch (err) {
            return reject(err);
        }
        const out = [];
        let outBytes = 0;
        let err = "";
        child.stdout.on("data", (c) => {
            if (outBytes < maxStdout) out.push(c);
            outBytes += c.length;
        });
        child.stderr.on("data", (c) => {
            err = (err + c).slice(-20_000);
        });
        const timer = setTimeout(() => killTree(child), timeoutMs);
        child.on("error", (e) => {
            clearTimeout(timer);
            reject(e);
        });
        child.on("close", (code, signal) => {
            clearTimeout(timer);
            resolve({ code: code ?? (signal ? -1 : 0), stdout: Buffer.concat(out).toString("utf8"), stderr: err, tooBig: outBytes > maxStdout });
        });
    });

// ── Downloading a release file ───────────────────────────────────────────────

/** Stream `url` into `dest`, hashing on the way: { sha256, size }. */
const fetchTo = async (url, dest, step) => {
    let res;
    try {
        res = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
    } catch (err) {
        throw new Error(`could not download ${path.basename(dest)} (${err?.name === "TimeoutError" ? "timed out" : err.message})`);
    }
    if (!res.ok || !res.body) throw new Error(`GitHub answered HTTP ${res.status} for ${url.split("/").pop()}`);
    progress = { ...progress, step, received: 0, total: Number(res.headers.get("content-length")) || 0 };
    const hash = crypto.createHash("sha256");
    const out = fs.createWriteStream(dest, { mode: 0o600 });
    let size = 0;
    try {
        for await (const chunk of Readable.fromWeb(res.body)) {
            hash.update(chunk);
            size += chunk.length;
            progress.received = size;
            if (!out.write(chunk)) await once(out, "drain");
        }
        out.end();
        await once(out, "finish");
    } catch (err) {
        out.destroy();
        fs.rmSync(dest, { force: true });
        throw new Error(`download of ${path.basename(dest)} broke off (${err.message})`);
    }
    return { sha256: hash.digest("hex"), size };
};

/** "<hex>  name" / "<hex> *name" lines → { name: hex }. */
const parseSums = (text) => {
    const sums = {};
    for (const line of String(text).split(/\r?\n/)) {
        const m = line.trim().match(/^([0-9a-f]{64})\s+\*?(.+)$/i);
        if (m) sums[m[2].trim()] = m[1].toLowerCase();
    }
    return sums;
};

const fetchSums = async (url) => {
    const res = await fetch(url, { signal: AbortSignal.timeout(60_000) }).catch((err) => {
        throw new Error(`could not read the release checksums (${err.message})`);
    });
    if (!res.ok) throw new Error(`GitHub answered HTTP ${res.status} for the release checksums`);
    return parseSums(await res.text());
};

const verify = (name, got, sums) => {
    const want = sums[name];
    if (!want) throw new Error(`the release lists no checksum for ${name}`);
    if (want !== got) throw new Error(`${name} does not match the checksum its release publishes — not installed`);
};

const versionOf = async (file, args, pick) => {
    try {
        const r = await run(file, args, { timeoutMs: 30_000 });
        return pick(r.stdout) || null;
    } catch {
        return null;
    }
};

// ── Installing ───────────────────────────────────────────────────────────────

/** yt-dlp from `tag` ("latest" or a release tag), checked, swapped in whole. */
const installYtdlp = async (tag = "latest") => {
    const t = target();
    const base = tag === "latest" ? `${YTDLP_RELEASES}/latest/download` : `${YTDLP_RELEASES}/download/${tag}`;
    fs.mkdirSync(BIN, { recursive: true });
    const part = `${YTDLP}.part`;
    try {
        const { sha256 } = await fetchTo(`${base}/${t.ytdlp}`, part, "Downloading yt-dlp");
        verify(t.ytdlp, sha256, await fetchSums(`${base}/SHA2-256SUMS`));
        fs.chmodSync(part, 0o755);
        fs.renameSync(part, YTDLP);
    } finally {
        fs.rmSync(part, { force: true }); // gone after the rename; a bad download never stays
    }
    const version = await versionOf(YTDLP, ["--version"], (s) => s.trim().split(/\s+/)[0]);
    writeMeta({ ytdlp: version, checkedAt: Date.now() });
    console.log(`[Tools] yt-dlp ${version || "?"} installed`);
    return version;
};

/** ffmpeg + ffprobe out of yt-dlp's FFmpeg build, checked, unpacked with the system tar. */
const installFfmpeg = async () => {
    const t = target();
    fs.mkdirSync(TMP, { recursive: true });
    const archive = path.join(TMP, t.ffmpeg);
    const unpack = path.join(TMP, "ffmpeg-unpack");
    try {
        const { sha256 } = await fetchTo(`${FFMPEG_LATEST}/${t.ffmpeg}`, archive, "Downloading ffmpeg");
        verify(t.ffmpeg, sha256, await fetchSums(`${FFMPEG_LATEST}/checksums.sha256`));
        progress = { ...progress, step: "Unpacking ffmpeg", received: 0, total: 0 };
        fs.rmSync(unpack, { recursive: true, force: true });
        fs.mkdirSync(unpack, { recursive: true });
        // Windows 10+ ships bsdtar (reads .zip); GNU tar on Linux reads .tar.xz.
        const tar = process.platform === "win32" ? path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe") : "tar";
        const r = await run(tar, ["-xf", archive, "-C", unpack], { timeoutMs: 10 * 60_000 });
        if (r.code !== 0) throw new Error(`could not unpack ffmpeg (${r.stderr.trim().split("\n").pop() || `tar exited ${r.code}`})`);
        // The archive holds one folder: <name>/bin/ffmpeg, ffprobe (and ffplay, not kept).
        const top = fs.readdirSync(unpack).map((d) => path.join(unpack, d, "bin")).find((d) => fs.existsSync(d));
        if (!top) throw new Error("the ffmpeg archive has no bin folder");
        fs.mkdirSync(BIN, { recursive: true });
        for (const name of [`ffmpeg${EXE}`, `ffprobe${EXE}`]) {
            const from = path.join(top, name);
            if (!fs.existsSync(from)) throw new Error(`the ffmpeg archive has no ${name}`);
            fs.chmodSync(from, 0o755);
            fs.renameSync(from, path.join(BIN, name));
        }
    } finally {
        fs.rmSync(unpack, { recursive: true, force: true });
        fs.rmSync(archive, { force: true });
    }
    const version = await versionOf(FFMPEG, ["-version"], (s) => (s.match(/ffmpeg version (\S+)/) || [])[1]);
    writeMeta({ ffmpeg: version });
    console.log(`[Tools] ffmpeg ${version || "?"} installed`);
    return version;
};

/** The newest yt-dlp release tag, from the redirect of /releases/latest. */
const latestYtdlpTag = async () => {
    const res = await fetch(`${YTDLP_RELEASES}/latest`, { redirect: "manual", signal: AbortSignal.timeout(30_000) });
    const tag = (res.headers.get("location") || "").split("/tag/")[1];
    if (!tag) throw new Error(`could not read the latest yt-dlp release (HTTP ${res.status})`);
    return decodeURIComponent(tag);
};

const single = (fn) => {
    if (running) return running;
    running = (async () => {
        progress = { busy: true, step: "Starting", received: 0, total: 0, error: null };
        try {
            return await fn();
        } catch (err) {
            progress.error = err.message;
            throw _err(`Could not set up the downloader: ${err.message}`, 502);
        } finally {
            progress = { ...progress, busy: false, step: null, received: 0, total: 0 };
            running = null;
        }
    })();
    return running;
};

/** Both programs present — installs what is missing (first use, or after a move). */
const ensure = async () => {
    if (!target()) throw _err(`The video downloader cannot run on ${process.platform}-${process.arch}`, 501);
    if (installed()) return;
    await single(async () => {
        if (!fs.existsSync(YTDLP)) await installYtdlp();
        if (!fs.existsSync(FFMPEG) || !fs.existsSync(FFPROBE)) await installFfmpeg();
    });
};

/**
 * A newer yt-dlp, if GitHub has one. `force` = the page's button; otherwise at
 * most once a day. The caller makes sure nothing is running yt-dlp right now.
 */
const update = async ({ force = false } = {}) => {
    await ensure();
    const meta = readMeta();
    if (!force && meta.checkedAt && Date.now() - meta.checkedAt < DAY) return { updated: false, version: meta.ytdlp };
    return single(async () => {
        progress.step = "Checking for a new yt-dlp";
        let tag;
        try {
            tag = await latestYtdlpTag();
        } finally {
            writeMeta({ checkedAt: Date.now() }); // a failed check waits a day too
        }
        if (tag === meta.ytdlp) return { updated: false, version: tag };
        const version = await installYtdlp(tag);
        return { updated: true, version };
    });
};

/** Delete everything under data/tools (the panel left this machine). */
const wipe = () => {
    fs.rmSync(ROOT, { recursive: true, force: true });
};

module.exports = {
    ROOT,
    BIN,
    DOWNLOADS,
    CACHE,
    TMP,
    YTDLP,
    FFMPEG,
    status,
    ensure,
    update,
    isBusy: () => !!running,
    run,
    start,
    killTree,
    wipe,
    parseSums,
};
