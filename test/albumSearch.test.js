const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
    albumSearchTokens,
    albumSearchQueries,
    groupTrackNamesByAlbum,
    publicAlbumSearchCard,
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

    it("keeps an album when only a track title matches the query", () => {
        const merged = mergeAlbumSearchResults(
            [
                [
                    {
                        itemId: "acq",
                        name: "AphexAcid",
                        artist: null,
                        matchedTrack: "Aphex_Twin_-_Windowlicker_official_video_1080p_HD",
                    },
                ],
            ],
            "Windowlicker",
            50,
        );
        assert.deepEqual(
            merged.map((row) => row.itemId),
            ["acq"],
        );
    });

    it("fans a multi-word query out to the full term plus each token", () => {
        assert.deepEqual(albumSearchQueries("Aphex Windowlicker"), [
            "Aphex Windowlicker",
            "aphex",
            "windowlicker",
        ]);
    });

    it("groups track titles onto parent album ids", () => {
        const grouped = groupTrackNamesByAlbum([
            { AlbumId: "acq", Name: "Windowlicker" },
            { ParentId: "acq", Name: "Come to Daddy" },
            { Name: "orphan" },
        ]);
        assert.deepEqual(grouped.get("acq"), ["Windowlicker", "Come to Daddy"]);
        assert.equal(grouped.has("orphan"), false);
    });

    it("strips matchedTrack from the public album card", () => {
        const card = publicAlbumSearchCard({
            itemId: "acq",
            name: "AphexAcid",
            type: "MusicAlbum",
            artist: null,
            year: null,
            runtimeTicks: 1,
            thumbnailUrl: null,
            copyCount: 1,
            matchedTrack: "Windowlicker",
        });
        assert.deepEqual(Object.keys(card).sort(), [
            "artist",
            "copyCount",
            "itemId",
            "name",
            "runtimeTicks",
            "thumbnailUrl",
            "type",
            "year",
        ]);
    });
});
