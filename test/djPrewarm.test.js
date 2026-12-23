const { describe, it, beforeEach, after } = require("node:test");
const assert = require("node:assert");

// djPrewarm imports the Jellyfin client, which is constructed at import time.
// Point it somewhere unroutable; nothing in these tests makes a call.
process.env.JELLYFIN_HOST = "http://127.0.0.1:1";
process.env.JELLYFIN_DEVICE_ID = "jellyfin-vrchat-test";

const {
    openDjGridStore,
    closeDjGridStore,
    writeGrid,
} = require("../dist/audio/djGridStore");
const { openTrackIndex, closeTrackIndex, replaceLibraryTracks } = require("../dist/audio/trackIndex");
const { libraryTracksForPrewarm, pendingPrewarmTracks } = require("../dist/audio/djPrewarm");

function report() {
    const beats = Array.from({ length: 64 }, (_, i) => Number((i * 0.46).toFixed(4)));
    return {
        beats,
        barPositions: beats.map((_, i) => (i % 4) + 1),
        beatsPerBar: 4,
        medianBpm: 130.435,
        key: "A minor",
        beatLoudness: beats.map(() => 1),
        durationSec: 29.44,
    };
}

function indexed(id, runtimeTicks) {
    return {
        itemId: id,
        libraryId: "lib-1",
        name: `Track ${id}`,
        artist: "Artist",
        album: "Album",
        albumId: "album-1",
        genres: ["House"],
        year: 2020,
        runtimeTicks,
        playCount: 0,
        favorite: false,
        createdAt: null,
    };
}

describe("DJ grid pre-warm", () => {
    beforeEach(() => {
        closeDjGridStore();
        closeTrackIndex();
        openDjGridStore(":memory:");
        openTrackIndex(":memory:");
    });
    after(() => {
        closeDjGridStore();
        closeTrackIndex();
    });

    it("walks a library in a stable order so an interrupted pass resumes the same way", () => {
        replaceLibraryTracks("lib-1", [
            indexed("c", 1200000000),
            indexed("a", 1300000000),
            indexed("b", 1400000000),
        ]);
        const tracks = libraryTracksForPrewarm("lib-1");
        assert.deepEqual(
            tracks.map((t) => t.itemId),
            ["a", "b", "c"],
        );
        assert.equal(tracks[0].runtimeTicks, 1300000000);
    });

    it("only returns tracks that have no usable grid", () => {
        replaceLibraryTracks("lib-1", [
            indexed("a", 1300000000),
            indexed("b", 1400000000),
            indexed("c", 1200000000),
        ]);
        writeGrid("b", "1400000000", report());
        const pending = pendingPrewarmTracks(libraryTracksForPrewarm("lib-1"));
        assert.deepEqual(
            pending.map((t) => t.itemId),
            ["a", "c"],
            "an analysed track is skipped on the next pass",
        );
    });

    it("re-queues a track whose file was replaced with a different length", () => {
        replaceLibraryTracks("lib-1", [indexed("a", 1300000000)]);
        writeGrid("a", "1300000000", report());
        assert.equal(pendingPrewarmTracks(libraryTracksForPrewarm("lib-1")).length, 0);

        // The library now reports a different runtime for the same item.
        replaceLibraryTracks("lib-1", [indexed("a", 1900000000)]);
        const pending = pendingPrewarmTracks(libraryTracksForPrewarm("lib-1"));
        assert.deepEqual(pending.map((t) => t.itemId), ["a"], "a changed file is analysed again");
    });

    it("reports nothing pending once the whole library is stored", () => {
        replaceLibraryTracks("lib-1", [indexed("a", 1300000000), indexed("b", 1400000000)]);
        writeGrid("a", "1300000000", report());
        writeGrid("b", "1400000000", report());
        assert.equal(pendingPrewarmTracks(libraryTracksForPrewarm("lib-1")).length, 0);
    });

    it("does not mix libraries", () => {
        replaceLibraryTracks("lib-1", [indexed("a", 1300000000)]);
        const other = indexed("z", 1500000000);
        other.libraryId = "lib-2";
        replaceLibraryTracks("lib-2", [other]);
        assert.deepEqual(
            libraryTracksForPrewarm("lib-1").map((t) => t.itemId),
            ["a"],
        );
        assert.deepEqual(
            libraryTracksForPrewarm("lib-2").map((t) => t.itemId),
            ["z"],
        );
    });
});
