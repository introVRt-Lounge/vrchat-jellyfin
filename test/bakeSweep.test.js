// Bake storage: where bakes land, and what collects them (#217).
const { describe, it, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const { audioBakeDir } = require("../dist/audio/bakeDir");
const { sweepBakeDir, unreferencedBakeEntries } = require("../dist/audio/bakeSweep");

describe("audioBakeDir", () => {
    const prior = {};

    beforeEach(() => {
        prior.bake = process.env.AUDIO_BAKE_DIR;
        prior.store = process.env.PROXY_STORE_PATH;
    });

    afterEach(() => {
        for (const [key, value] of [
            ["AUDIO_BAKE_DIR", prior.bake],
            ["PROXY_STORE_PATH", prior.store],
        ]) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
    });

    it("sends bakes to AUDIO_BAKE_DIR when one is set", () => {
        // 1.7 GB an hour does not belong on whichever disk holds the JSON
        // stores; the deployment has to be able to say where it goes.
        process.env.PROXY_STORE_PATH = "/data/proxies.json";
        process.env.AUDIO_BAKE_DIR = "/mnt/drives/backup2_1tb/vrchat-jellyfin-bakes";
        assert.equal(audioBakeDir(), "/mnt/drives/backup2_1tb/vrchat-jellyfin-bakes");
    });

    it("keeps the old path beside the proxy store when AUDIO_BAKE_DIR is unset", () => {
        // An existing install must not lose track of its bakes on upgrade.
        delete process.env.AUDIO_BAKE_DIR;
        process.env.PROXY_STORE_PATH = "/data/proxies.json";
        assert.equal(audioBakeDir(), path.join("/data", "audio-bakes"));
    });

    it("ignores an empty AUDIO_BAKE_DIR rather than baking into the cwd", () => {
        process.env.PROXY_STORE_PATH = "/data/proxies.json";
        process.env.AUDIO_BAKE_DIR = "   ";
        assert.equal(audioBakeDir(), path.join("/data", "audio-bakes"));
    });
});

describe("unreferencedBakeEntries", () => {
    it("keeps a live bake and condemns one nothing points at", () => {
        const doomed = unreferencedBakeEntries(
            [
                { name: "20261214T160000Z-aaaabbbb.mp4", isDirectory: false },
                { name: "20261224T160000Z-ccccdddd.mp4", isDirectory: false },
            ],
            ["/bakes/20261224T160000Z-ccccdddd.mp4"],
            "/bakes",
        );
        assert.deepEqual(doomed, ["/bakes/20261214T160000Z-aaaabbbb.mp4"]);
    });

    it("removes a work directory abandoned by a killed render", () => {
        const doomed = unreferencedBakeEntries(
            [{ name: "20261214T160000Z-aaaabbbb", isDirectory: true }],
            [],
            "/bakes",
        );
        assert.deepEqual(doomed, ["/bakes/20261214T160000Z-aaaabbbb"]);
    });

    it("leaves anything that is not ours alone", () => {
        // AUDIO_BAKE_DIR is operator-set. A typo pointing it at a media folder
        // must cost nothing.
        const doomed = unreferencedBakeEntries(
            [
                { name: "holiday-photos", isDirectory: true },
                { name: "notes.txt", isDirectory: false },
                { name: "proxies.json", isDirectory: false },
            ],
            [],
            "/bakes",
        );
        assert.deepEqual(doomed, []);
    });
});

describe("sweepBakeDir", () => {
    let dir;

    beforeEach(async () => {
        dir = await fsp.mkdtemp(path.join(os.tmpdir(), "vj-bake-sweep-"));
    });

    afterEach(async () => {
        await fsp.rm(dir, { recursive: true, force: true });
    });

    it("deletes the expired bake's MP4 and keeps the live one", async () => {
        // The capability for `expired` is gone from the proxy store, so the
        // only thing standing between its 1.7 GB and the disk is this sweep.
        const expired = path.join(dir, "20261214T160000Z-aaaabbbb.mp4");
        const live = path.join(dir, "20261224T160000Z-ccccdddd.mp4");
        await fsp.writeFile(expired, "expired bake");
        await fsp.writeFile(live, "live bake");

        const removed = await sweepBakeDir(dir, [live]);

        assert.deepEqual(removed, [expired]);
        assert.equal(fs.existsSync(expired), false, "expired bake should be gone");
        assert.equal(fs.existsSync(live), true, "live bake must survive");
    });

    it("clears a work directory left behind by a killed container", async () => {
        const workDir = path.join(dir, "20261214T160000Z-aaaabbbb");
        await fsp.mkdir(workDir);
        await fsp.writeFile(path.join(workDir, "track-01.wav"), "pcm");

        await sweepBakeDir(dir, []);

        assert.equal(fs.existsSync(workDir), false);
    });

    it("returns nothing when the bake directory does not exist yet", async () => {
        const removed = await sweepBakeDir(path.join(dir, "never-baked"), []);
        assert.deepEqual(removed, []);
    });
});
