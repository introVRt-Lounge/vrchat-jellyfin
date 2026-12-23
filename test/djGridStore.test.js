const { describe, it, beforeEach, after } = require("node:test");
const assert = require("node:assert");

const {
    openDjGridStore,
    closeDjGridStore,
    readGrid,
    readGrids,
    writeGrid,
    hasGrid,
    sourceStamp,
    gridStoreStats,
    readPrewarmState,
    writePrewarmState,
    ANALYZER_VERSION,
} = require("../dist/audio/djGridStore");

function report(overrides = {}) {
    const beats = Array.from({ length: 64 }, (_, i) => Number((i * 0.46).toFixed(4)));
    return {
        beats,
        barPositions: beats.map((_, i) => (i % 4) + 1),
        beatsPerBar: 4,
        medianBpm: 130.435,
        key: "A minor",
        beatLoudness: beats.map(() => 1),
        durationSec: 29.44,
        ...overrides,
    };
}

describe("DJ grid store", () => {
    beforeEach(() => {
        closeDjGridStore();
        openDjGridStore(":memory:");
    });
    after(() => closeDjGridStore());

    it("returns a stored grid unchanged", () => {
        const r = report();
        writeGrid("track-1", "1200000000", r);
        const got = readGrid("track-1", "1200000000");
        assert.ok(got, "a written grid reads back");
        assert.deepEqual(got.beats, r.beats);
        assert.deepEqual(got.barPositions, r.barPositions);
        assert.equal(got.key, "A minor");
        assert.equal(got.beatsPerBar, 4);
        assert.equal(got.medianBpm, 130.435);
        assert.equal(got.analyzerVersion, ANALYZER_VERSION);
    });

    it("treats a track whose runtime changed as unanalysed", () => {
        // A replaced file of a different length cannot keep the old grid: the
        // beat times would be wrong for the audio that is actually there.
        writeGrid("track-1", "1200000000", report());
        assert.equal(readGrid("track-1", "1800000000"), null);
    });

    it("ignores grids from an older analyser", () => {
        const db = openDjGridStore();
        writeGrid("track-1", "1200000000", report());
        db.prepare("UPDATE grids SET analyzerVersion = ? WHERE itemId = ?").run("old/0", "track-1");
        assert.equal(readGrid("track-1", "1200000000"), null, "a version bump invalidates");
        const stats = gridStoreStats();
        assert.equal(stats.stored, 1);
        assert.equal(stats.currentVersionCount, 0);
    });

    it("re-analysing a track replaces its grid rather than duplicating it", () => {
        writeGrid("track-1", "1200000000", report());
        writeGrid("track-1", "1200000000", report({ key: "C major", medianBpm: 128 }));
        assert.equal(gridStoreStats().stored, 1);
        assert.equal(readGrid("track-1", "1200000000").key, "C major");
    });

    it("treats a corrupt row as a miss instead of throwing", () => {
        const db = openDjGridStore();
        writeGrid("track-1", "1200000000", report());
        db.prepare("UPDATE grids SET beats = ? WHERE itemId = ?").run("{not json", "track-1");
        assert.equal(readGrid("track-1", "1200000000"), null);
    });

    it("rejects a row whose arrays no longer line up", () => {
        const db = openDjGridStore();
        writeGrid("track-1", "1200000000", report());
        db.prepare("UPDATE grids SET barPositions = ? WHERE itemId = ?").run("[1,2,3]", "track-1");
        assert.equal(readGrid("track-1", "1200000000"), null, "a short bar list is unusable");
    });

    it("looks up a whole set at once and reports only the hits", () => {
        writeGrid("track-1", "1200000000", report());
        writeGrid("track-3", "900000000", report());
        const found = readGrids([
            { itemId: "track-1", runtimeTicks: 1200000000 },
            { itemId: "track-2", runtimeTicks: 1200000000 },
            { itemId: "track-3", runtimeTicks: 900000000 },
        ]);
        assert.deepEqual([...found.keys()].sort(), ["track-1", "track-3"]);
    });

    it("builds the stamp from runtime, which needs no download", () => {
        assert.equal(sourceStamp({ runtimeTicks: 1200000000 }), "1200000000");
        assert.equal(sourceStamp({ runtimeTicks: null }), "0");
        assert.equal(sourceStamp({}), "0");
    });

    it("lines a mixed hit and miss set back up in the original order", () => {
        // This is the invariant that matters most: a grid landing in the wrong
        // slot silently gives a track someone else's beat times. Mirrors what
        // albumStream does - store hits fill their slots, misses are collected
        // by index, and the analyser's answers are written back by that index.
        const kept = [
            { itemId: "a", runtimeTicks: 100 },
            { itemId: "b", runtimeTicks: 200 },
            { itemId: "c", runtimeTicks: 300 },
            { itemId: "d", runtimeTicks: 400 },
        ];
        writeGrid("b", "200", report({ key: "B stored" }));
        writeGrid("d", "400", report({ key: "D stored" }));

        const stored = readGrids(kept);
        const pending = [];
        const analysed = kept.map((track, slot) => {
            const hit = stored.get(track.itemId);
            if (hit) return hit;
            pending.push(slot);
            return null;
        });
        assert.deepEqual(pending, [0, 2], "only the misses are sent for analysis");

        // The analyser returns one answer per input, in input order, and may
        // return null for a track it could not read.
        const fresh = [report({ key: "A fresh" }), null];
        fresh.forEach((r, n) => {
            analysed[pending[n]] = r;
        });

        assert.equal(analysed.length, kept.length);
        assert.equal(analysed[0].key, "A fresh");
        assert.equal(analysed[1].key, "B stored");
        assert.equal(analysed[2], null, "an unreadable track stays null rather than shifting");
        assert.equal(analysed[3].key, "D stored");
    });

    it("answers existence without parsing the grid back", () => {
        writeGrid("track-1", "1200000000", report());
        assert.equal(hasGrid("track-1", "1200000000"), true);
        assert.equal(hasGrid("track-1", "9999"), false, "a changed runtime is not present");
        assert.equal(hasGrid("nope", "1200000000"), false);
    });

    it("keeps pre-warm progress across a restart", () => {
        writePrewarmState("lib-1", { status: "running", done: 40, total: 900 });
        writePrewarmState("lib-1", { done: 41, failed: 2 });
        const state = readPrewarmState("lib-1");
        assert.equal(state.status, "running", "an unset field keeps its old value");
        assert.equal(state.done, 41);
        assert.equal(state.total, 900);
        assert.equal(state.failed, 2);
        assert.equal(readPrewarmState("lib-nope"), null);
    });
});
