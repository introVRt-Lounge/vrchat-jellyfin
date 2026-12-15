const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { joinProgressTracks } = require("../dist/audio/ffmpegProgress");

describe("join progress track rows", () => {
    it("keeps skipped tracks visible while joining the remaining tracks", () => {
        const tracks = [
            { itemId: "t1", name: "One", artist: "A" },
            { itemId: "t2", name: "Skip", artist: "A" },
            { itemId: "t3", name: "Three", artist: "A" },
        ];
        const rows = joinProgressTracks(tracks, [0, 2], {
            trackIndex: 1,
            trackPercent: 40,
        });
        assert.deepEqual(
            rows.map((row) => [row.itemId, row.stage, row.percent]),
            [
                ["t1", "done", 100],
                ["t2", "skipped", 100],
                ["t3", "joining", 40],
            ],
        );
    });
});
