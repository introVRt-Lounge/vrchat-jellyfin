const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
    albumSearchTokens,
    mergeAlbumSearchResults,
} = require("../dist/jellyfin/albumSearch");

describe("album search merge", () => {
    it("splits a query into lowercase tokens", () => {
        assert.deepEqual(albumSearchTokens("  Enigma  MCMXC "), ["enigma", "mcmxc"]);
    });

    it("keeps artist albums whose titles match the rest of the query", () => {
        const merged = mergeAlbumSearchResults(
            [
                [
                    { itemId: "hits", name: "Enigmatic Hits Vol2", artist: "Enigma" },
                    { itemId: "other", name: "Enigma", artist: "Hardwell" },
                ],
                [
                    { itemId: "mcmxc", name: "MCMXC a.D.", artist: "Enigma" },
                    { itemId: "hits", name: "Enigmatic Hits Vol2", artist: "Enigma" },
                ],
            ],
            "Enigma MCMXC",
            50,
        );
        assert.deepEqual(
            merged.map((row) => row.itemId),
            ["mcmxc"],
        );
    });
});
