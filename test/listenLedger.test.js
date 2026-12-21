const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const {
    LEDGER_MAX_ENTRIES,
    describeBakeKey,
    entryLabel,
    entryStatusAt,
    ledgerEntryFromJob,
    ledgerStorePath,
    recentEntries,
    withDerivedStatus,
} = require("../dist/audio/listenLedger");
const { cartBakeKey } = require("../dist/audio/listenCart");
const { mixBakeKey, genreMixBakeKey } = require("../dist/audio/listenMix");
const { composeBakeKey } = require("../dist/audio/bakeReuse");

const read = (relative) => fs.readFileSync(path.join(__dirname, "..", relative), "utf8");

function job(overrides = {}) {
    return {
        jobId: "20261221T230000Z-abc123",
        albumId: cartBakeKey(["t1", "t2", "t3"]),
        ttlMs: 86400000,
        status: "ready",
        createdAt: "2026-12-21T23:00:00.000Z",
        updatedAt: "2026-12-21T23:06:00.000Z",
        tracks: [
            { itemId: "t1", name: "Archangel", artist: "Burial", stage: "done" },
            { itemId: "t2", name: "Interlude", artist: "Burial", stage: "skipped" },
            { itemId: "t3", name: "Roygbiv", artist: "Boards of Canada", stage: "done" },
        ],
        result: {
            proxyId: "cap123",
            filePath: "/data/audio-bakes/x.mp4",
            expiresAt: "2026-12-22T23:06:00.000Z",
        },
        ...overrides,
    };
}

describe("ledger entries", () => {
    it("records the manifest actually pressed, not only what was requested", () => {
        const entry = ledgerEntryFromJob(job());
        assert.deepEqual(entry.requested.map((t) => t.itemId), ["t1", "t2", "t3"]);
        assert.deepEqual(entry.pressed.map((t) => t.itemId), ["t1", "t3"]);
        assert.deepEqual(entry.skipped.map((t) => t.name), ["Interlude"]);
    });

    it("keeps the render profile with the entry", () => {
        const base = cartBakeKey(["t1", "t2", "t3"]);
        const entry = ledgerEntryFromJob(
            job({ albumId: composeBakeKey(base, { visualize: true, crossfadeSeconds: 6 }) }),
        );
        assert.equal(entry.visualize, true);
        assert.equal(entry.crossfadeMs, 6000);
        assert.equal(entry.kind, "cart");
    });

    it("names each kind of bake from its key", () => {
        assert.equal(describeBakeKey(cartBakeKey(["a"])).kind, "cart");
        assert.equal(describeBakeKey(mixBakeKey("alb1", "seed", 20)).kind, "album-radio");
        assert.equal(describeBakeKey(genreMixBakeKey("lib1", "ambient", "seed", 20)).kind, "genre-radio");
        assert.equal(describeBakeKey("plain-album-id").kind, "album");
    });

    it("labels an entry so a row reads as something a person played", () => {
        assert.equal(
            entryLabel("cart", [
                { itemId: "t1", name: "Archangel", artist: "Burial" },
                { itemId: "t2", name: "Roygbiv", artist: "Boards of Canada" },
            ]),
            "Mix cart: Burial - Archangel +1",
        );
        assert.equal(entryLabel("album", []), "Album");
    });

    it("calls a single-track album bake a track", () => {
        const entry = ledgerEntryFromJob(
            job({
                albumId: "single-track-id",
                tracks: [{ itemId: "t1", name: "Archangel", artist: "Burial", stage: "done" }],
            }),
        );
        assert.equal(entry.kind, "track");
    });

    it("records a failure instead of dropping it", () => {
        const entry = ledgerEntryFromJob(
            job({ status: "failed", error: "Every mix track was silent", result: undefined }),
        );
        assert.equal(entry.status, "failed");
        assert.equal(entry.error, "Every mix track was silent");
        assert.equal(entry.proxyId, null);
    });
});

describe("an entry outlives its capability", () => {
    const entry = ledgerEntryFromJob(job());

    it("is live before expiry and expired after, not missing", () => {
        assert.equal(entryStatusAt(entry, new Date("2026-12-22T10:00:00Z")), "live");
        assert.equal(entryStatusAt(entry, new Date("2026-12-23T10:00:00Z")), "expired");
    });

    it("keeps a revoked entry revoked regardless of the clock", () => {
        const killed = { ...entry, status: "revoked" };
        assert.equal(entryStatusAt(killed, new Date("2026-12-22T10:00:00Z")), "revoked");
    });

    it("derives status across a page of entries", () => {
        const rows = withDerivedStatus([entry], new Date("2026-12-23T10:00:00Z"));
        assert.equal(rows[0].status, "expired");
        assert.equal(entry.status, "live", "must not mutate the stored row");
    });

    it("orders newest first and caps the page", () => {
        const rows = [
            { ...entry, id: "a", pressedAt: "2026-12-19T10:00:00.000Z" },
            { ...entry, id: "b", pressedAt: "2026-12-21T10:00:00.000Z" },
            { ...entry, id: "c", pressedAt: "2026-12-20T10:00:00.000Z" },
        ];
        assert.deepEqual(recentEntries(rows, 2).map((r) => r.id), ["b", "c"]);
        assert.equal(LEDGER_MAX_ENTRIES, 200);
    });
});

describe("ledger store", () => {
    it("sits beside the proxy store unless told otherwise", () => {
        const prior = { proxy: process.env.PROXY_STORE_PATH, ledger: process.env.LISTEN_LEDGER_PATH };
        try {
            delete process.env.LISTEN_LEDGER_PATH;
            process.env.PROXY_STORE_PATH = "/data/proxies.json";
            assert.equal(ledgerStorePath(), "/data/listen-ledger.json");
            process.env.LISTEN_LEDGER_PATH = "/tmp/custom-ledger.json";
            assert.equal(ledgerStorePath(), "/tmp/custom-ledger.json");
        } finally {
            if (prior.proxy === undefined) delete process.env.PROXY_STORE_PATH;
            else process.env.PROXY_STORE_PATH = prior.proxy;
            if (prior.ledger === undefined) delete process.env.LISTEN_LEDGER_PATH;
            else process.env.LISTEN_LEDGER_PATH = prior.ledger;
        }
    });
});

describe("ledger wiring", () => {
    const server = read("src/webserver/index.ts");
    const jobs = read("src/audio/audioJobs.ts");
    const shelf = read("client/components/RecentPressingsShelf.tsx");

    it("records from the job lifecycle, so every bake path lands in history", () => {
        assert.match(jobs, /recordFinishedJob\(jobId\)/);
        assert.match(jobs, /recorder: AudioJobRecorder/);
        assert.match(server, /recorder: recordPressing/);
        // Recording on both outcomes, not just the happy one.
        assert.equal((jobs.match(/await recordFinishedJob\(jobId\);/g) || []).length, 2);
    });

    it("serves history and ties revoke to it", () => {
        assert.match(server, /app\.get\("\/listen\/ledger\/recent"/);
        assert.match(server, /void markRevoked\(req\.params\.id\)/);
        assert.match(server, /void loadLedger\(\)/);
    });

    it("keeps the reuse banner and the ledger from disagreeing", () => {
        assert.match(server, /Liveness comes from the capability record either way/);
        assert.match(server, /findPressingByKey\(bakeKey\)/);
    });

    it("shows pressings with their life, and explains a dead one", () => {
        assert.match(shelf, /Recent pressings/);
        assert.match(shelf, /Expires in \$\{hours\} hours/);
        assert.match(shelf, /Expired/);
        assert.match(shelf, /Press again/);
        assert.match(shelf, /Edit this order/);
        assert.match(shelf, /Pressed without/);
        assert.match(read("client/pages/ListenLibraryPage.tsx"), /<RecentPressingsShelf \/>/);
    });
});
