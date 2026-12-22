const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { CART_MAX, looksLikeM3u, parseM3uEntries } = require("../dist/audio/listenCart");
const { resolveCartText } = require("../dist/audio/listenCartResolve");

const read = (relative) => fs.readFileSync(path.join(__dirname, "..", relative), "utf8");

const SAMPLE = [
    "#EXTM3U",
    "#EXTINF:321,Burial - Archangel",
    "/mnt/music/Burial/Untrue/02 Archangel.flac",
    "#EXTINF:212,Boards of Canada - Roygbiv",
    "C:\\Music\\Boards of Canada\\Music Has the Right\\roygbiv.mp3",
    "# a stray comment",
    "",
].join("\n");

describe("playlist files", () => {
    it("recognises an exported playlist, with or without the header", () => {
        assert.equal(looksLikeM3u(SAMPLE), true);
        assert.equal(looksLikeM3u("#EXTINF:120,Artist - Title"), true);
        assert.equal(looksLikeM3u("Burial - Archangel\nBoards of Canada - Roygbiv"), false);
        assert.equal(looksLikeM3u(undefined), false);
    });

    it("takes the titles and ignores the file paths", () => {
        assert.deepEqual(parseM3uEntries(SAMPLE), [
            "Burial - Archangel",
            "Boards of Canada - Roygbiv",
        ]);
    });

    it("keeps the playlist order", () => {
        const text = ["#EXTM3U", "#EXTINF:1,C - c", "#EXTINF:1,A - a", "#EXTINF:1,B - b"].join("\n");
        assert.deepEqual(parseM3uEntries(text), ["C - c", "A - a", "B - b"]);
    });

    it("handles attribute-laden lines, where the title follows the last comma", () => {
        const line = '#EXTINF:-1 tvg-id="x" group-title="Chill, Ambient",Aphex Twin - Xtal';
        assert.deepEqual(parseM3uEntries(line), ["Aphex Twin - Xtal"]);
    });

    it("skips directives that carry no title", () => {
        const text = ["#EXTM3U", "#PLAYLIST:Night", "#EXTINF:120", "#EXTINF:120,Real - Track"].join(
            "\n",
        );
        assert.deepEqual(parseM3uEntries(text), ["Real - Track"]);
    });

    it("caps a long playlist at the bake ceiling", () => {
        const text = ["#EXTM3U"]
            .concat(Array.from({ length: CART_MAX + 20 }, (_, i) => `#EXTINF:100,Artist - Track ${i}`))
            .join("\n");
        assert.equal(parseM3uEntries(text).length, CART_MAX);
    });

    it("ignores non-string bodies", () => {
        assert.deepEqual(parseM3uEntries(undefined), []);
        assert.deepEqual(parseM3uEntries(["#EXTINF:1,A - a"]), []);
    });
});

describe("one resolver for prose and playlists", () => {
    const LIBRARY = [
        { itemId: "t1", name: "Archangel", artist: "Burial", albumId: "a1", runtimeTicks: 100 },
        { itemId: "t2", name: "Roygbiv", artist: "Boards of Canada", albumId: "a2", runtimeTicks: 200 },
    ];

    it("resolves a dropped playlist through the same matcher as a pasted list", async () => {
        const search = async () => LIBRARY;
        const fromM3u = await resolveCartText(SAMPLE, { search });
        const fromProse = await resolveCartText(
            "Burial - Archangel\nBoards of Canada - Roygbiv",
            { search },
        );
        assert.deepEqual(
            fromM3u.tracks.map((t) => t.itemId),
            ["t1", "t2"],
        );
        assert.deepEqual(
            fromM3u.tracks.map((t) => t.itemId),
            fromProse.tracks.map((t) => t.itemId),
        );
    });

    it("reports playlist entries the library does not own", async () => {
        const search = async () => LIBRARY;
        const text = ["#EXTM3U", "#EXTINF:1,Burial - Archangel", "#EXTINF:1,Nobody - Nothing"].join(
            "\n",
        );
        const resolved = await resolveCartText(text, { search });
        assert.deepEqual(resolved.tracks.map((t) => t.itemId), ["t1"]);
        assert.deepEqual(resolved.unmatched, ["Nobody - Nothing"]);
    });

    it("does not try to match the file paths", async () => {
        const terms = [];
        const search = async (libraryId, term) => {
            terms.push(term);
            return LIBRARY;
        };
        await resolveCartText(SAMPLE, { search });
        assert.equal(
            terms.some((term) => /\.flac|\.mp3|mnt|C:\\/.test(term)),
            false,
            `a path leaked into the search terms: ${terms.join(" | ")}`,
        );
    });
});

describe("playlist import UI", () => {
    const panel = read("client/components/MixCartPastePanel.tsx");

    it("accepts a drop and a file pick, both through the resolve endpoint", () => {
        assert.match(panel, /onDrop=/);
        assert.match(panel, /e\.dataTransfer\.files\?\.\[0\]/);
        assert.match(panel, /accept="\.m3u,\.m3u8/);
        assert.match(panel, /Import a playlist file/);
        assert.match(panel, /await file\.text\(\)/);
        assert.match(panel, /\/listen\/cart\/resolve/);
    });

    it("says an exported playlist is welcome", () => {
        assert.match(panel, /\.m3u<\/code> playlist works too/);
    });
});
