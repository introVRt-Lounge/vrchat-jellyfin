const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const {
    JELLYFIN_LISTENBRAINZ_ALGORITHM,
    MAX_RECORDINGS_PER_ARTIST,
    assembleListenMix,
    mixBakeKey,
    parseSimilarArtists,
    artistNameMatches,
    isMostlySilent,
    fetchSimilarArtists,
    setSimilarArtistTransportForTests,
    MIX_BATCH,
    MIX_MAX,
    shuffleTracks,
    selectMixWindow,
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

    it("caps seed album and neighbor artists like ListenBrainz max_recordings_per_artist", () => {
        assert.equal(MAX_RECORDINGS_PER_ARTIST, 5);
        const seedTracks = Array.from({ length: 15 }, (_, index) => ({
            itemId: `e${index}`,
            name: `Enigma ${index}`,
            artist: "Enigma",
            artistMbid: "enigma",
        }));
        const enya = Array.from({ length: 8 }, (_, index) => ({
            itemId: `n${index}`,
            name: `Enya ${index}`,
            artist: "Enya",
            artistMbid: "enya",
        }));
        const mix = assembleListenMix({
            seedTracks,
            similarArtists: [{ name: "Enya", mbid: "enya", score: 456 }],
            localTracksByArtist: { enya },
            limit: 20,
        });
        const seedCount = mix.filter((track) => track.artistMbid === "enigma").length;
        const enyaCount = mix.filter((track) => track.artistMbid === "enya").length;
        assert.equal(seedCount, 5);
        assert.equal(enyaCount, 5);
        assert.equal(mix.length, 10);
        // Was 15/20 (mostly seed album); now seed is capped, not a majority.
        assert.ok(seedCount <= mix.length / 2);
    });

    it("does not treat a substring artist hit as the ListenBrainz neighbor", () => {
        assert.equal(artistNameMatches("Era", "Era"), true);
        assert.equal(artistNameMatches("Era", "Eraserhead"), false);
        assert.equal(artistNameMatches("Air", "Air Supply"), false);
    });

    it("versions the bake key so a shuffled extension is not the old 20-track bake", () => {
        assert.equal(
            mixBakeKey("d7cc9e39055d1041610a803bb69af0c4", "seed-a", 40),
            "mix5:d7cc9e39055d1041610a803bb69af0c4:seed-a:40",
        );
        assert.notEqual(
            mixBakeKey("d7cc9e39055d1041610a803bb69af0c4", "seed-a", 20),
            mixBakeKey("d7cc9e39055d1041610a803bb69af0c4", "seed-a", 40),
        );
    });

    it("shuffles a mix with a stable seed and keeps the first 20 when extending", () => {
        const tracks = Array.from({ length: 45 }, (_, index) => ({
            itemId: `t${index}`,
            name: `Track ${index}`,
            artist: "Enigma",
        }));
        const first = selectMixWindow(tracks, "radio-seed", MIX_BATCH);
        const again = selectMixWindow(tracks, "radio-seed", MIX_BATCH);
        const extended = selectMixWindow(tracks, "radio-seed", MIX_BATCH * 2);
        const firstIds = new Set(tracks.slice(0, 20).map((track) => track.itemId));
        assert.equal(MIX_BATCH, 20);
        assert.equal(MIX_MAX, 100);
        assert.equal(first.length, 20);
        assert.deepEqual(
            first.map((track) => track.itemId),
            again.map((track) => track.itemId),
        );
        assert.notDeepEqual(
            first.map((track) => track.itemId),
            tracks.slice(0, 20).map((track) => track.itemId),
        );
        assert.deepEqual(
            [...first.map((track) => track.itemId)].sort(),
            [...firstIds].sort(),
        );
        assert.deepEqual(
            extended.slice(0, 20).map((track) => track.itemId),
            first.map((track) => track.itemId),
        );
        assert.equal(extended.length, 40);
        assert.equal(selectMixWindow(tracks, "radio-seed", 500).length, 45);
    });

    it("rejects a track whose ffmpeg silencedetect covers the recording", () => {
        assert.equal(isMostlySilent({ durationSec: 326, silenceSec: 326 }), true);
        assert.equal(isMostlySilent({ durationSec: 240, silenceSec: 3 }), false);
    });

    it("retries a timed-out ListenBrainz similar-artist request over IPv4", async () => {
        let calls = 0;
        let family = null;
        setSimilarArtistTransportForTests(async (_url, init) => {
            calls += 1;
            family = init.agent && init.agent.options ? init.agent.options.family : null;
            if (calls < 3) {
                const error = new Error("connect timed out");
                error.code = "ETIMEDOUT";
                throw error;
            }
            return {
                ok: true,
                status: 200,
                json: async () => [{ name: "Enya", artist_mbid: "enya", score: 456 }],
            };
        });
        try {
            const rows = await fetchSimilarArtists("f1d1df24-91af-4d27-83a4-9b4ad29b37eb");
            assert.equal(calls, 3);
            assert.equal(family, 4);
            assert.equal(rows[0].name, "Enya");
        } finally {
            setSimilarArtistTransportForTests(null);
        }
    });

    it("reuses a fresh ListenBrainz similar-artist response for the same artist", async () => {
        let calls = 0;
        setSimilarArtistTransportForTests(async () => {
            calls += 1;
            return {
                ok: true,
                status: 200,
                json: async () => [{ name: "Vangelis", artist_mbid: "vangelis", score: 400 }],
            };
        });
        try {
            const first = await fetchSimilarArtists("cache-artist");
            const second = await fetchSimilarArtists("cache-artist");
            assert.equal(calls, 1);
            assert.equal(first[0].name, "Vangelis");
            assert.equal(second[0].mbid, "vangelis");
        } finally {
            setSimilarArtistTransportForTests(null);
        }
    });
});

describe("ListenBrainz genre tag radio", () => {
    const {
        parseTagRecordings,
        assembleGenreMix,
        genreMixBakeKey,
        parseGenreMixBakeKey,
        isPerTrackCoverBakeKey,
        mixBakeKey,
        mixCoverCandidateIds,
        normalizeGenreName,
        MAX_RECORDINGS_PER_ARTIST,
    } = require("../dist/audio/listenMix");

    it("parses tag radio rows by popularity", () => {
        const rows = parseTagRecordings([
            { recording_mbid: "b", percent: 20 },
            { recording_mbid: "a", percent: 90 },
            { recording_mbid: "", percent: 50 },
        ]);
        assert.deepEqual(
            rows.map((row) => row.recordingMbid),
            ["a", "b"],
        );
    });

    it("prefers ListenBrainz hits then fills from local genre tracks with a per-artist cap", () => {
        const preferred = Array.from({ length: 3 }, (_, index) => ({
            itemId: `p${index}`,
            name: `Preferred ${index}`,
            artist: "Ambient Artist",
            artistMbid: "ambient",
        }));
        const filler = Array.from({ length: 12 }, (_, index) => ({
            itemId: `f${index}`,
            name: `Filler ${index}`,
            artist: index < 8 ? "Ambient Artist" : "Other",
            artistMbid: index < 8 ? "ambient" : "other",
        }));
        const mix = assembleGenreMix({
            preferred,
            filler,
            limit: 20,
        });
        const ambient = mix.filter((track) => track.artistMbid === "ambient").length;
        assert.equal(ambient, MAX_RECORDINGS_PER_ARTIST);
        assert.ok(mix.some((track) => track.itemId === "p0"));
        assert.ok(mix.some((track) => track.artistMbid === "other"));
    });

    it("round-trips genre bake keys with library id", () => {
        const key = genreMixBakeKey("lib1", "Ambient", "seed-a", 40);
        assert.equal(key, "genre2:lib1%7CAmbient:seed-a:40");
        assert.deepEqual(parseGenreMixBakeKey(key), {
            genre: "lib1|Ambient",
            seed: "seed-a",
            count: 40,
        });
        assert.equal(normalizeGenreName("  Ambient  "), "Ambient");
        assert.equal(normalizeGenreName(""), "");
        assert.equal(isPerTrackCoverBakeKey(key), true);
        assert.equal(isPerTrackCoverBakeKey(mixBakeKey("album", "seed", 20)), true);
        assert.equal(isPerTrackCoverBakeKey("plain-album-id"), false);
    });

    it("prefers track Primary then album art for mix cover candidates", () => {
        assert.deepEqual(mixCoverCandidateIds({ itemId: "track-1", albumId: "album-9" }), [
            "track-1",
            "album-9",
        ]);
        assert.deepEqual(mixCoverCandidateIds({ itemId: "track-1", albumId: "track-1" }), ["track-1"]);
        assert.deepEqual(mixCoverCandidateIds({ itemId: "track-1", albumId: null }), ["track-1"]);
    });
});
