const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { mkdtemp, writeFile, readFile, rm, stat } = require("node:fs/promises");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const os = require("node:os");
const path = require("node:path");

const execFileAsync = promisify(execFile);

const { mixBakeKey, parseMixBakeKey, genreMixBakeKey, parseGenreMixBakeKey } = require("../dist/audio/listenMix");
const {
    stripVisualBakeKey,
    withVisualBakeKey,
    wantVisualBake,
    sanitizePlaylistField,
    buildLumibakePlaylist,
    concatTrackWavs,
    bakeVisualMp4,
    visualBakerConfigured,
} = require("../dist/audio/visualBake");
const { ffmpegBinary } = require("../dist/audio/albumBake");

describe("visual bake keys", () => {
    it("keeps still and visual capability keys apart", () => {
        assert.equal(withVisualBakeKey("alb1", false), "alb1");
        assert.equal(withVisualBakeKey("alb1", true), "alb1:viz2");
        assert.deepEqual(stripVisualBakeKey("alb1:viz2"), { bakeKey: "alb1", visualize: true });
        assert.deepEqual(stripVisualBakeKey("alb1:viz"), { bakeKey: "alb1", visualize: true });
        assert.deepEqual(stripVisualBakeKey("alb1"), { bakeKey: "alb1", visualize: false });
    });

    it("still parses mix and genre keys after the viz suffix is stripped", () => {
        const mix = withVisualBakeKey(mixBakeKey("alb1", "seed9", 20), true);
        const stripped = stripVisualBakeKey(mix);
        assert.equal(stripped.visualize, true);
        assert.deepEqual(parseMixBakeKey(stripped.bakeKey), {
            albumId: "alb1",
            seed: "seed9",
            count: 20,
        });
        const genre = withVisualBakeKey(genreMixBakeKey("lib1", "jazz", "seed9", 40), true);
        const genreStripped = stripVisualBakeKey(genre);
        assert.equal(genreStripped.visualize, true);
        assert.deepEqual(parseGenreMixBakeKey(genreStripped.bakeKey), {
            genre: "lib1|jazz",
            seed: "seed9",
            count: 40,
        });
    });

    it("treats only a true visualize flag as a visual bake request", () => {
        assert.equal(wantVisualBake(true), true);
        assert.equal(wantVisualBake("true"), true);
        assert.equal(wantVisualBake(false), false);
        assert.equal(wantVisualBake(undefined), false);
        assert.equal(wantVisualBake("yes"), false);
    });
});

describe("lumibake playlist", () => {
    it("strips pipes so HUD fields stay in four columns", () => {
        assert.equal(sanitizePlaylistField("Wow | Flutter"), "Wow / Flutter");
        assert.equal(sanitizePlaylistField(null), "");
    });

    it("writes artist|title|album|duration lines in seconds", () => {
        const text = buildLumibakePlaylist(
            [
                { artist: "Stereolab", name: "Ping Pong", album: "Mars Audiac Quintet" },
                { artist: "A|B", name: "Track 2", album: null },
            ],
            [183730, 1000],
        );
        assert.equal(
            text,
            "Stereolab|Ping Pong|Mars Audiac Quintet|183.73\nA/B|Track 2||1\n",
        );
    });

    it("adds a fifth art column when a cover file is named", () => {
        const text = buildLumibakePlaylist(
            [
                { artist: "Enigma", name: "Sadeness", album: "MCMXC a.D.", art: "art-000.jpg" },
                { artist: "Enigma", name: "Mea Culpa", album: "MCMXC a.D.", art: "art-001.jpg" },
            ],
            [240000, 180000],
        );
        assert.equal(
            text,
            "Enigma|Sadeness|MCMXC a.D.|240|art-000.jpg\nEnigma|Mea Culpa|MCMXC a.D.|180|art-001.jpg\n",
        );
    });
});

describe("bakeVisualMp4", () => {
    let dir;
    const prevBin = process.env.LUMIBAKE_BIN;
    const prevUrl = process.env.LUMIBAKE_BAKE_URL;
    const prevUrls = process.env.LUMIBAKE_BAKE_URLS;

    before(async () => {
        dir = await mkdtemp(path.join(os.tmpdir(), "visual-bake-"));
    });

    after(async () => {
        if (prevBin === undefined) delete process.env.LUMIBAKE_BIN;
        else process.env.LUMIBAKE_BIN = prevBin;
        if (prevUrl === undefined) delete process.env.LUMIBAKE_BAKE_URL;
        else process.env.LUMIBAKE_BAKE_URL = prevUrl;
        if (prevUrls === undefined) delete process.env.LUMIBAKE_BAKE_URLS;
        else process.env.LUMIBAKE_BAKE_URLS = prevUrls;
        await rm(dir, { recursive: true, force: true });
    });

    it("reports whether a local baker or remote baker URL is configured", () => {
        delete process.env.LUMIBAKE_BIN;
        delete process.env.LUMIBAKE_BAKE_URL;
        delete process.env.LUMIBAKE_BAKE_URLS;
        assert.equal(visualBakerConfigured(), false);
        process.env.LUMIBAKE_BIN = "/bin/true";
        assert.equal(visualBakerConfigured(), true);
        delete process.env.LUMIBAKE_BIN;
        process.env.LUMIBAKE_BAKE_URLS = "http://127.0.0.1:9,http://127.0.0.1:8";
        assert.equal(visualBakerConfigured(), true);
        delete process.env.LUMIBAKE_BAKE_URLS;
    });

    it("concats normalized wavs then asks lumibake for a 1280x720 MP4", async () => {
        const wavA = path.join(dir, "a.wav");
        const wavB = path.join(dir, "b.wav");
        const joined = path.join(dir, "join.wav");
        const playlist = path.join(dir, "playlist.txt");
        const output = path.join(dir, "out.mp4");
        const stub = path.join(dir, "fake-lumibake.sh");
        await execFileAsync(ffmpegBinary(), [
            "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=0.4",
            "-ac", "2", "-ar", "44100", wavA,
        ]);
        await execFileAsync(ffmpegBinary(), [
            "-y", "-f", "lavfi", "-i", "sine=frequency=880:duration=0.4",
            "-ac", "2", "-ar", "44100", wavB,
        ]);
        await concatTrackWavs([wavA, wavB], joined, dir);
        const joinedStat = await stat(joined);
        assert.ok(joinedStat.size > 1000);
        await writeFile(playlist, "A|One||0.4\nB|Two||0.4\n", "utf8");
        await writeFile(
            stub,
            `#!/bin/sh
set -eu
test -f "$1"
test -f "$5"
printf 'fake-mp4' > "$2"
`,
            { mode: 0o755 },
        );
        process.env.LUMIBAKE_BIN = stub;
        delete process.env.LUMIBAKE_BAKE_URL;
        await bakeVisualMp4({
            audioPath: joined,
            playlistPath: playlist,
            outputPath: output,
        });
        assert.equal(await readFile(output, "utf8"), "fake-mp4");
    });

    it("posts wav and playlist to the LAN baker and writes the returned MP4", async () => {
        const wav = path.join(dir, "remote.wav");
        const playlist = path.join(dir, "remote.txt");
        const output = path.join(dir, "remote.mp4");
        const stub = path.join(dir, "fake-remote-lumibake.sh");
        await execFileAsync(ffmpegBinary(), [
            "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=0.3",
            "-ac", "2", "-ar", "44100", wav,
        ]);
        await writeFile(playlist, "A|One||0.3|art-000.jpg\n", "utf8");
        await writeFile(path.join(dir, "art-000.jpg"), "cover-bytes-for-hud", "utf8");
        await writeFile(
            stub,
            `#!/bin/sh
set -eu
test -f "$(dirname "$5")/art-000.jpg"
grep -q 'art-000.jpg' "$5"
printf 'remote-mp4-payload-xxxxxxxx-yyyyyyyy' > "$2"
`,
            { mode: 0o755 },
        );
        const port = 18765;
        const token = "test-token";
        const server = require("node:child_process").spawn(
            "python3",
            [path.join(__dirname, "../scripts/lumibake-bake-server.py")],
            {
                env: {
                    ...process.env,
                    LUMIBAKE_BIN: stub,
                    LUMIBAKE_BAKE_TOKEN: token,
                    LUMIBAKE_BAKE_HOST: "127.0.0.1",
                    LUMIBAKE_BAKE_PORT: String(port),
                    LUMIBAKE_BAKE_WORKDIR: path.join(dir, "remote-jobs"),
                },
                stdio: ["ignore", "pipe", "pipe"],
            },
        );
        try {
            const deadline = Date.now() + 5000;
            let healthy = false;
            while (Date.now() < deadline) {
                try {
                    const ping = await fetch(`http://127.0.0.1:${port}/healthz`);
                    if (ping.ok) {
                        healthy = true;
                        break;
                    }
                } catch {
                    await new Promise((r) => setTimeout(r, 50));
                }
            }
            assert.equal(healthy, true);
            delete process.env.LUMIBAKE_BIN;
            delete process.env.LUMIBAKE_BAKE_URLS;
            process.env.LUMIBAKE_BAKE_URL = `http://127.0.0.1:${port}`;
            process.env.LUMIBAKE_BAKE_TOKEN = token;
            await bakeVisualMp4({
                audioPath: wav,
                playlistPath: playlist,
                outputPath: output,
            });
            assert.equal(await readFile(output, "utf8"), "remote-mp4-payload-xxxxxxxx-yyyyyyyy");
        } finally {
            server.kill("SIGTERM");
        }
    });

    it("sends a measured body, never chunked, so the baker can read it", async () => {
        // form-data cannot total a raw stream, and without a total node-fetch
        // falls back to chunked encoding. The baker is a BaseHTTPRequestHandler
        // that reads Content-Length and nothing else, so a chunked upload
        // looks like an empty body: it answers 400 and closes the socket
        // mid-send, which surfaces as a bare EPIPE partway through hundreds
        // of megabytes. Pin the headers rather than rediscover that.
        const wav = path.join(dir, "measured.wav");
        const playlist = path.join(dir, "measured.txt");
        const output = path.join(dir, "measured.mp4");
        await execFileAsync(ffmpegBinary(), [
            "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=0.3",
            "-ac", "2", "-ar", "44100", wav,
        ]);
        await writeFile(playlist, "A|One||0.3|art-000.jpg\n", "utf8");
        await writeFile(path.join(dir, "art-000.jpg"), "cover-bytes", "utf8");

        const http = require("node:http");
        let seen = null;
        let bodyBytes = 0;
        const server = http.createServer((req, res) => {
            if (req.url.replace(/\/$/, "") === "/healthz") {
                res.writeHead(200);
                res.end("ok");
                return;
            }
            seen = { ...req.headers };
            req.on("data", (c) => (bodyBytes += c.length));
            req.on("end", () => {
                res.writeHead(200, { "Content-Type": "video/mp4" });
                res.end("remote-mp4-payload-xxxxxxxx-yyyyyyyy");
            });
        });
        await new Promise((r) => server.listen(0, "127.0.0.1", r));
        const port = server.address().port;
        const prev = process.env.LUMIBAKE_BAKE_URLS;
        const prevBin = process.env.LUMIBAKE_BIN;
        delete process.env.LUMIBAKE_BIN;
        process.env.LUMIBAKE_BAKE_URLS = `http://127.0.0.1:${port}`;
        try {
            await bakeVisualMp4({ audioPath: wav, playlistPath: playlist, outputPath: output });
            assert.ok(seen, "the baker was called");
            assert.ok(seen["content-length"], "a Content-Length is sent");
            assert.equal(
                seen["transfer-encoding"],
                undefined,
                "the body must not be chunked - the baker cannot read that",
            );
            assert.equal(
                Number(seen["content-length"]),
                bodyBytes,
                "the declared length matches what actually arrived",
            );
            const written = await readFile(output, "utf8");
            assert.match(written, /remote-mp4-payload/, "the returned MP4 is streamed to disk");
        } finally {
            if (prev === undefined) delete process.env.LUMIBAKE_BAKE_URLS;
            else process.env.LUMIBAKE_BAKE_URLS = prev;
            if (prevBin !== undefined) process.env.LUMIBAKE_BIN = prevBin;
            server.close();
        }
    });

    it("rings down to the next healthy baker URL", async () => {
        const wav = path.join(dir, "ring.wav");
        const playlist = path.join(dir, "ring.txt");
        const output = path.join(dir, "ring.mp4");
        const stub = path.join(dir, "fake-ring-lumibake.sh");
        await execFileAsync(ffmpegBinary(), [
            "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=0.3",
            "-ac", "2", "-ar", "44100", wav,
        ]);
        await writeFile(playlist, "A|One||0.3\n", "utf8");
        await writeFile(
            stub,
            `#!/bin/sh
set -eu
printf 'ring-mp4-payload-xxxxxxxx-yyyyyyyy' > "$2"
`,
            { mode: 0o755 },
        );
        const port = 18766;
        const token = "test-token";
        const server = require("node:child_process").spawn(
            "python3",
            [path.join(__dirname, "../scripts/lumibake-bake-server.py")],
            {
                env: {
                    ...process.env,
                    LUMIBAKE_BIN: stub,
                    LUMIBAKE_BAKE_TOKEN: token,
                    LUMIBAKE_BAKE_HOST: "127.0.0.1",
                    LUMIBAKE_BAKE_PORT: String(port),
                    LUMIBAKE_BAKE_WORKDIR: path.join(dir, "ring-jobs"),
                },
                stdio: ["ignore", "pipe", "pipe"],
            },
        );
        try {
            const deadline = Date.now() + 5000;
            let healthy = false;
            while (Date.now() < deadline) {
                try {
                    const ping = await fetch(`http://127.0.0.1:${port}/healthz`);
                    if (ping.ok) {
                        healthy = true;
                        break;
                    }
                } catch {
                    await new Promise((r) => setTimeout(r, 50));
                }
            }
            assert.equal(healthy, true);
            delete process.env.LUMIBAKE_BIN;
            delete process.env.LUMIBAKE_BAKE_URL;
            process.env.LUMIBAKE_BAKE_URLS = `http://127.0.0.1:9,http://127.0.0.1:${port}`;
            process.env.LUMIBAKE_BAKE_TOKEN = token;
            await bakeVisualMp4({
                audioPath: wav,
                playlistPath: playlist,
                outputPath: output,
            });
            assert.equal(await readFile(output, "utf8"), "ring-mp4-payload-xxxxxxxx-yyyyyyyy");
        } finally {
            server.kill("SIGTERM");
        }
    });
});
