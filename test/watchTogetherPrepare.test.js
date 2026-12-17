const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
    prepareProgressFromFanout,
} = require("../dist/watchTogether/prepareProgress");

describe("Watch Together prepare progress", () => {
    it("maps fan-out stages into pie percents and joinReady", () => {
        assert.equal(prepareProgressFromFanout({ fanoutStatus: "queued" }).joinReady, false);
        assert.equal(prepareProgressFromFanout({ fanoutStatus: "baking" }).stage, "baking");
        assert.ok(prepareProgressFromFanout({ fanoutStatus: "baking" }).percent < 70);

        const playable = prepareProgressFromFanout({
            fanoutStatus: "playable",
            mediaUrl: "https://example.test/a.m3u8",
        });
        assert.equal(playable.joinReady, true);
        assert.equal(playable.stage, "playable");
        assert.ok(playable.percent >= 70);

        const ready = prepareProgressFromFanout({
            fanoutStatus: "ready",
            mediaUrl: "https://example.test/a.m3u8",
        });
        assert.equal(ready.percent, 100);
        assert.equal(ready.joinReady, true);

        const failed = prepareProgressFromFanout({
            fanoutStatus: "failed",
            error: "boom",
        });
        assert.equal(failed.stage, "failed");
        assert.equal(failed.joinReady, false);
        assert.equal(failed.label, "Bake failed");
        assert.match(failed.error || "", /boom/);
    });

    it("withholds joinReady until mediaUrl exists even if status says playable", () => {
        const early = prepareProgressFromFanout({ fanoutStatus: "playable", mediaUrl: null });
        assert.equal(early.joinReady, false);
    });
});
