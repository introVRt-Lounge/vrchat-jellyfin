const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
    parseSubtitleStreamIndex,
    sameSubtitleStreamIndex,
    fanoutBakeUsesJellyfinEncode,
} = require("../dist/oci/fanoutSubtitles");

describe("fanoutSubtitles", () => {
    it("parses valid indexes and rejects junk", () => {
        assert.equal(parseSubtitleStreamIndex(0), 0);
        assert.equal(parseSubtitleStreamIndex("3"), 3);
        assert.equal(parseSubtitleStreamIndex(null), undefined);
        assert.equal(parseSubtitleStreamIndex(""), undefined);
        assert.equal(parseSubtitleStreamIndex(-1), undefined);
        assert.equal(parseSubtitleStreamIndex("nope"), undefined);
    });

    it("treats missing subtitle as same reuse bucket", () => {
        assert.equal(sameSubtitleStreamIndex(undefined, undefined), true);
        assert.equal(sameSubtitleStreamIndex(1, 1), true);
        assert.equal(sameSubtitleStreamIndex(1, undefined), false);
        assert.equal(sameSubtitleStreamIndex(1, 2), false);
    });

    it("uses Jellyfin Encode bake input only when an index is set", () => {
        assert.equal(fanoutBakeUsesJellyfinEncode(undefined), false);
        assert.equal(fanoutBakeUsesJellyfinEncode(0), true);
        assert.equal(fanoutBakeUsesJellyfinEncode(2), true);
    });
});
