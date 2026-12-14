const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const {
    JELLYFIN_LISTENBRAINZ_ALGORITHM,
    assembleListenMix,
    mixBakeKey,
    parseSimilarArtists,
    artistNameMatches,
    isMostlySilent,
} = require("../dist/audio/listenMix");

describe("ListenBrainz mix", () => {
    it("uses the same similar-artists algorithm Jellyfin's ListenBrainz plugin defaults to", () => {
        assert.equal(
            JELLYFIN_LISTENBRAINZ_ALGORITHM,
            "session_based_days_1825_session_300_contribution_3_threshold_10_limit_100_filter_True_skip_30",
        );
    });

    it("parses ListenBrainz similar-artist rows in score order", () => {
        const rows = parseSimilarArtists([
            { name: "Moby", artist_mbid: "moby", score: 277 },
            { name: "Enya", artist_mbid: "enya", score: 456 },
            { name: "", artist_mbid: "bad", score: 900 },
        ]);
        assert.deepEqual(
            rows.map((row) => row.name),
            ["Enya", "Moby"],
        );
    });

    it("starts with the seed album and fills from local ListenBrainz neighbors", () => {
        const mix = assembleListenMix({
            seedTracks: [
                { itemId: "e1", name: "Sadeness", artist: "Enigma", artistMbid: "enigma" },
                { itemId: "e2", name: "Mea Culpa", artist: "Enigma", artistMbid: "enigma" },
            ],
            similarArtists: [
                { name: "Enya", mbid: "enya", score: 456 },
                { name: "Guns N' Roses", mbid: "gnr", score: 40 },
            ],
            localTracksByArtist: {
                enya: [{ itemId: "n1", name: "Orinoco Flow", artist: "Enya", artistMbid: "enya" }],
                gnr: [{ itemId: "g1", name: "Welcome to the Jungle", artist: "Guns N' Roses", artistMbid: "gnr" }],
            },
            limit: 3,
        });
        assert.deepEqual(
            mix.map((track) => track.itemId),
            ["e1", "e2", "n1"],
        );
    });

    it("does not treat a substring artist hit as the ListenBrainz neighbor", () => {
        assert.equal(artistNameMatches("Era", "Era"), true);
        assert.equal(artistNameMatches("Era", "Eraserhead"), false);
        assert.equal(artistNameMatches("Air", "Air Supply"), false);
    });

    it("versions the bake key so the old genre-random mix is not reminted", () => {
        assert.equal(mixBakeKey("d7cc9e39055d1041610a803bb69af0c4"), "mix2:d7cc9e39055d1041610a803bb69af0c4");
    });

    it("rejects a track whose ffmpeg silencedetect covers the recording", () => {
        assert.equal(isMostlySilent({ durationSec: 326, silenceSec: 326 }), true);
        assert.equal(isMostlySilent({ durationSec: 240, silenceSec: 3 }), false);
    });
});
