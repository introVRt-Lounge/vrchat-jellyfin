const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const {
    isBakedAudioProxy,
    bakedAudioFilePath,
} = require("../dist/audio/bakedStream");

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
