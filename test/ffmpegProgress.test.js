const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const {
    parseFfmpegProgressLine,
    encodePercent,
    preparePercent,
    trackAtTime,
} = require("../dist/audio/ffmpegProgress");

describe("ffmpeg bake progress", () => {
    it("reads out_time_ms from an ffmpeg progress block", () => {
        assert.deepEqual(parseFfmpegProgressLine("out_time_ms=12500000"), {
            outTimeMs: 12500,
        });
        assert.deepEqual(parseFfmpegProgressLine("progress=end"), { done: true });
        assert.equal(parseFfmpegProgressLine("bitrate=192.0kbits/s"), null);
    });

    it("maps prepare work onto the first half of the bar", () => {
        assert.equal(preparePercent(0, 15), 0);
        assert.equal(preparePercent(15, 15), 50);
        assert.equal(preparePercent(7, 15), 23);
    });

    it("turns encoded time into the second half of the bar and caps at 99 until done", () => {
        assert.equal(encodePercent(0, 100000), 50);
        assert.equal(encodePercent(50000, 100000), 75);
        assert.equal(encodePercent(200000, 100000), 99);
        assert.equal(encodePercent(100000, 0), 50);
    });

    it("names the track currently being joined from elapsed encode time", () => {
        const hit = trackAtTime([60000, 120000, 90000], 70000);
        assert.equal(hit.index, 1);
        assert.equal(hit.trackPercent, 8);
        const last = trackAtTime([60000, 120000], 180000);
        assert.equal(last.index, 1);
        assert.equal(last.trackPercent, 100);
    });
});
