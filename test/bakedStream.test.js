const { describe, it, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const fsp = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const express = require("express");

const {
    isBakedAudioProxy,
    bakedAudioFilePath,
    isSafeBakedPath,
} = require("../dist/audio/bakedStream");
const { allowedBakeRoots, audioBakeDir, legacyAudioBakeDir } = require("../dist/audio/bakeDir");

describe("baked audio capability helpers", () => {
    it("detects album-bake proxies and returns the file path", () => {
        const baked = {
            itemId: "alb1",
            options: { bakedFilePath: "/data/audio-bakes/alb1.mp4" },
        };
        const video = { itemId: "mov1", options: { subtitleStreamIndex: 2 } };
        assert.equal(isBakedAudioProxy(baked), true);
        assert.equal(bakedAudioFilePath(baked), "/data/audio-bakes/alb1.mp4");
        assert.equal(isBakedAudioProxy(video), false);
        assert.equal(bakedAudioFilePath(video), null);
        assert.equal(isBakedAudioProxy(null), false);
    });
});

// #221: AUDIO_BAKE_DIR moved in production and every outstanding capability
// 404'd, including a mix already handed to the operator. The files had not
// moved; only the directory the containment check compared against had.
describe("isSafeBakedPath containment", () => {
    it("accepts a bake under the configured directory", () => {
        assert.equal(isSafeBakedPath("/bakes/20261224T160000Z-ccccdddd.mp4", ["/bakes"]), true);
    });

    it("accepts a legacy bake when the configured directory has moved", () => {
        const roots = ["/bakes", "/data/audio-bakes"];
        assert.equal(isSafeBakedPath("/data/audio-bakes/old.mp4", roots), true);
    });

    it("refuses a path outside every allowed root", () => {
        const roots = ["/bakes", "/data/audio-bakes"];
        assert.equal(isSafeBakedPath("/etc/shadow", roots), false);
        assert.equal(isSafeBakedPath("/data/proxies.json", roots), false);
        // A sibling that merely shares a prefix is not inside the root.
        assert.equal(isSafeBakedPath("/bakes-elsewhere/x.mp4", roots), false);
    });

    it("refuses traversal out of an allowed root", () => {
        const roots = ["/bakes", "/data/audio-bakes"];
        assert.equal(isSafeBakedPath("/bakes/../etc/shadow", roots), false);
        assert.equal(isSafeBakedPath("/data/audio-bakes/../../etc/shadow", roots), false);
        assert.equal(isSafeBakedPath("/bakes/sub/../../etc/passwd", roots), false);
    });

    it("allows nothing when the root set is empty", () => {
        assert.equal(isSafeBakedPath("/bakes/x.mp4", []), false);
        assert.equal(isSafeBakedPath("/bakes/x.mp4", ["", "   "]), false);
    });

    it("still takes a single directory, as the sweep passes it", () => {
        assert.equal(isSafeBakedPath("/bakes/x.mp4", "/bakes"), true);
        assert.equal(isSafeBakedPath("/etc/shadow", "/bakes"), false);
    });
});

describe("a capability minted before AUDIO_BAKE_DIR moved", () => {
    const prior = {};
    let tmpRoot;
    let legacyDir;
    let newBakeDir;

    beforeEach(async () => {
        prior.bake = process.env.AUDIO_BAKE_DIR;
        prior.store = process.env.PROXY_STORE_PATH;
        tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "vj-bake-move-"));
        legacyDir = path.join(tmpRoot, "data", "audio-bakes");
        newBakeDir = path.join(tmpRoot, "bakes");
        await fsp.mkdir(legacyDir, { recursive: true });
        await fsp.mkdir(newBakeDir, { recursive: true });
        process.env.PROXY_STORE_PATH = path.join(tmpRoot, "data", "proxies.json");
    });

    afterEach(async () => {
        for (const [key, value] of [
            ["AUDIO_BAKE_DIR", prior.bake],
            ["PROXY_STORE_PATH", prior.store],
        ]) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
        await fsp.rm(tmpRoot, { recursive: true, force: true });
    });

    it("is still inside the allowed roots once AUDIO_BAKE_DIR points elsewhere", () => {
        const minted = path.join(legacyDir, "20261214T160000Z-aaaabbbb.mp4");
        delete process.env.AUDIO_BAKE_DIR;
        assert.equal(isSafeBakedPath(minted, allowedBakeRoots()), true, "before the move");

        process.env.AUDIO_BAKE_DIR = newBakeDir;
        assert.equal(audioBakeDir(), newBakeDir);
        assert.equal(legacyAudioBakeDir(), legacyDir);
        assert.equal(isSafeBakedPath(minted, allowedBakeRoots()), true, "after the move");
        // And the new directory works too, for everything minted since.
        assert.equal(
            isSafeBakedPath(path.join(newBakeDir, "20261224T160000Z-ccccdddd.mp4"), allowedBakeRoots()),
            true,
        );
    });

    it("serves 206 for a range request after the move", async () => {
        // The production symptom was a dead URL for a file sitting right
        // there, so prove the bytes come back, not just the predicate.
        const minted = path.join(legacyDir, "20261214T160000Z-aaaabbbb.mp4");
        const body = "0123456789abcdef";
        await fsp.writeFile(minted, body);
        process.env.AUDIO_BAKE_DIR = newBakeDir;

        const app = express();
        app.get("/v/:id", (req, res) => {
            // Same guard as the real /v/:id baked branch.
            const proxy = { itemId: "alb1", options: { bakedFilePath: minted } };
            const filePath = bakedAudioFilePath(proxy);
            const bakeRoots = allowedBakeRoots();
            if (!filePath || !isSafeBakedPath(filePath, bakeRoots)) {
                res.status(404).send("Album bake not found or expired. Mint a new URL from the UI.");
                return;
            }
            res.setHeader("Content-Type", "video/mp4");
            res.setHeader("Accept-Ranges", "bytes");
            res.sendFile(path.resolve(filePath));
        });

        const server = await new Promise((resolve) => {
            const s = http.createServer(app).listen(0, "127.0.0.1", () => resolve(s));
        });
        try {
            const port = server.address().port;
            const res = await fetch(`http://127.0.0.1:${port}/v/cap1`, {
                headers: { Range: "bytes=4-9" },
            });
            assert.equal(res.status, 206);
            assert.equal(await res.text(), body.slice(4, 10));
        } finally {
            await new Promise((resolve) => server.close(resolve));
        }
    });

    it("still 404s a record pointing outside every allowed root", () => {
        process.env.AUDIO_BAKE_DIR = newBakeDir;
        const roots = allowedBakeRoots();
        assert.equal(isSafeBakedPath("/etc/shadow", roots), false);
        assert.equal(isSafeBakedPath(path.join(tmpRoot, "data", "proxies.json"), roots), false);
    });
});
