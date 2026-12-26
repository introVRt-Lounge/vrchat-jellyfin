const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");

const {
    closeTrackIndex,
    collapseDuplicates,
    ftsQuery,
    indexState,
    indexedGenres,
    openTrackIndex,
    replaceLibraryTracks,
    searchTracks,
    trackIndexPath,
} = require("../dist/audio/trackIndex");
const { rebuildTrackIndex, indexProgress } = require("../dist/audio/trackIndexBuild");
const { previewBudgetBytes, previewStartTicks, previewWindow, WADSWORTH } = require("../dist/audio/trackPreview");

const LIB = "lib1";
const ticks = (seconds) => seconds * 10_000_000;

function track(over = {}) {
    return {
        itemId: "t1",
        libraryId: LIB,
        name: "Blue Monday",
        artist: "New Order",
        album: "Power, Corruption & Lies",
        albumId: "a1",
        genres: ["Synth-pop"],
        year: 1983,
        runtimeTicks: ticks(428),
        playCount: 0,
        favorite: false,
        createdAt: "2026-01-01T00:00:00.000Z",
        ...over,
    };
}

before(() => {
    process.env.LISTEN_INDEX_PATH = ":memory:";
    openTrackIndex(":memory:");
    replaceLibraryTracks(LIB, [
        track(),
        track({ itemId: "t2", name: "Love Will Tear Us Apart", artist: "Joy Division", album: "Substance", genres: ["Post-Punk"], year: 1980, playCount: 9 }),
        track({ itemId: "t3", name: "Blue Monday", artist: "New Order", album: "Singles", runtimeTicks: ticks(220), genres: ["Synth-pop"] }),
        track({ itemId: "t4", name: "Atmosphere", artist: "Joy Division", album: "Substance", genres: ["Post-Punk", "Gothic"], year: 1980, favorite: true }),
        track({ itemId: "t5", name: "Bizarre Love Triangle", artist: "New Order", album: "Brotherhood", genres: ["Synth-pop"], year: 1986, playCount: 3 }),
        track({ itemId: "other", libraryId: "lib2", name: "Blue Monday", artist: "Orgy" }),
    ].filter((row) => row.libraryId === LIB));
    replaceLibraryTracks("lib2", [track({ itemId: "other", libraryId: "lib2", name: "Blue Monday", artist: "Orgy" })]);
});

after(() => closeTrackIndex());

describe("typing into the index", () => {
    it("matches on a prefix, so results arrive mid-word", () => {
        const hits = searchTracks({ libraryId: LIB, q: "blu" });
        assert.ok(hits.length > 0, "a three-letter prefix must match");
        assert.equal(hits[0].name, "Blue Monday");
    });

    it("narrows as you keep typing rather than widening", () => {
        const two = searchTracks({ libraryId: LIB, q: "b" }).length;
        const more = searchTracks({ libraryId: LIB, q: "bizarre love" }).length;
        assert.ok(more <= two, "extra tokens must AND, not OR");
        assert.equal(searchTracks({ libraryId: LIB, q: "bizarre love" })[0].name, "Bizarre Love Triangle");
    });

    it("searches artist and album, not only title", () => {
        assert.ok(searchTracks({ libraryId: LIB, q: "joy divis" }).length >= 2);
        assert.ok(searchTracks({ libraryId: LIB, q: "brotherhood" }).some((r) => r.name === "Bizarre Love Triangle"));
    });

    it("stays inside the requested library", () => {
        const hits = searchTracks({ libraryId: LIB, q: "blue monday" });
        assert.equal(hits.some((r) => r.artist === "Orgy"), false);
        assert.equal(searchTracks({ libraryId: "lib2", q: "blue" })[0].artist, "Orgy");
    });

    it("survives punctuation a song title can carry", () => {
        // A stray quote is phrase syntax to FTS5 - unescaped it is a crash, not a search.
        for (const q of ['don"t', "ain't", "rock*", "a:b", "(parens)", "-dash"]) {
            assert.doesNotThrow(() => searchTracks({ libraryId: LIB, q }), `query broke on ${q}`);
        }
    });

    it("builds a prefix query that ANDs its tokens", () => {
        assert.equal(ftsQuery("blue monday"), '"blue"* AND "monday"*');
        assert.equal(ftsQuery("  "), null);
        assert.equal(ftsQuery('he said "no"'), '"he"* AND "said"* AND "no"*');
    });
});

describe("duplicate copies", () => {
    it("collapses the same artist and title, keeping the longest copy", () => {
        const hits = searchTracks({ libraryId: LIB, q: "blue monday" });
        const blue = hits.filter((r) => r.name === "Blue Monday");
        assert.equal(blue.length, 1, "two copies must collapse to one row");
        assert.equal(blue[0].itemId, "t1", "the 7:08 copy beats the 3:40 one");
        assert.equal(blue[0].copies, 2, "and the row says how many copies exist");
    });

    it("collapses case-insensitively and leaves distinct tracks alone", () => {
        const rows = collapseDuplicates([
            { itemId: "a", artist: "New Order", name: "Blue Monday", runtimeTicks: 10, copies: 1 },
            { itemId: "b", artist: "new order", name: "blue monday", runtimeTicks: 99, copies: 1 },
            { itemId: "c", artist: "New Order", name: "Temptation", runtimeTicks: 50, copies: 1 },
        ]);
        assert.equal(rows.length, 2);
        assert.equal(rows.find((r) => r.name.toLowerCase() === "blue monday").itemId, "b");
    });
});

describe("facets", () => {
    it("filters by genre exactly, not by substring", () => {
        const punk = searchTracks({ libraryId: LIB, genre: "Post-Punk" });
        assert.equal(punk.length, 2);
        assert.ok(punk.every((r) => r.genres.includes("Post-Punk")));
        assert.equal(searchTracks({ libraryId: LIB, genre: "Punk" }).length, 0);
    });

    it("combines a genre filter with typed text", () => {
        const hits = searchTracks({ libraryId: LIB, q: "atmos", genre: "Gothic" });
        assert.equal(hits.length, 1);
        assert.equal(hits[0].name, "Atmosphere");
        assert.equal(searchTracks({ libraryId: LIB, q: "atmos", genre: "Synth-pop" }).length, 0);
    });

    it("counts tracks per genre so the facet can lead with the useful ones", () => {
        const genres = indexedGenres(LIB);
        const synth = genres.find((g) => g.genre === "Synth-pop");
        assert.equal(synth.tracks, 3);
        assert.ok(genres[0].tracks >= genres[genres.length - 1].tracks, "ordered by count");
    });

    it("sorts by play count and by recency on request", () => {
        assert.equal(searchTracks({ libraryId: LIB, sort: "played" })[0].name, "Love Will Tear Us Apart");
        assert.ok(searchTracks({ libraryId: LIB, sort: "recent" }).length > 0);
    });

    it("carries the signals a mix picker actually filters on", () => {
        const row = searchTracks({ libraryId: LIB, q: "atmosphere" })[0];
        assert.equal(row.favorite, true);
        assert.equal(row.year, 1980);
        assert.deepEqual(row.genres, ["Gothic", "Post-Punk"]);
    });
});

describe("rebuilding", () => {
    it("swaps the library in one transaction and records what it holds", () => {
        const state = indexState(LIB);
        assert.equal(state.status, "ready");
        assert.equal(state.trackCount, 5);
        assert.ok(state.builtAt);
    });

    it("replaces rather than accumulates, so deletions actually disappear", () => {
        replaceLibraryTracks("lib3", [track({ itemId: "x1", libraryId: "lib3", name: "Gone Soon" })]);
        assert.equal(searchTracks({ libraryId: "lib3", q: "gone" }).length, 1);
        replaceLibraryTracks("lib3", []);
        assert.equal(searchTracks({ libraryId: "lib3", q: "gone" }).length, 0);
        assert.equal(indexState("lib3").trackCount, 0);
    });

    it("pages through the source and reports progress", async () => {
        const pager = async (libraryId, onPage) => {
            onPage([{ ...track({ itemId: "p1", name: "Paged One" }), libraryId: undefined }], 0);
            onPage([{ ...track({ itemId: "p2", name: "Paged Two" }), libraryId: undefined }], 1);
            return 2;
        };
        const progress = await rebuildTrackIndex("lib4", pager);
        assert.equal(progress.running, false);
        assert.equal(indexState("lib4").trackCount, 2);
        assert.equal(searchTracks({ libraryId: "lib4", q: "paged" }).length, 2);
    });

    it("leaves a usable index behind when a rebuild fails", async () => {
        const before = indexState(LIB).trackCount;
        await assert.rejects(
            rebuildTrackIndex(LIB, async () => {
                throw new Error("Jellyfin went away");
            }),
        );
        assert.equal(indexState(LIB).trackCount, before, "the previous index must survive");
        assert.equal(indexState(LIB).status, "ready");
        assert.ok(searchTracks({ libraryId: LIB, q: "blue" }).length > 0);
    });
});

describe("preview window", () => {
    it("starts at the Wadsworth point, not at the intro", () => {
        const w = previewWindow(ticks(300));
        assert.equal(WADSWORTH, 0.3);
        assert.equal(w.startSeconds, 90);
        assert.equal(w.durationSeconds, 24);
    });

    it("keeps the window inside a short track", () => {
        // 40s track: 30% is 12s, and 12+24 would run 36s past nothing.
        const w = previewWindow(ticks(40));
        assert.ok(w.startSeconds + w.durationSeconds <= 40 + 0.01, "window must fit the track");
        assert.equal(w.startSeconds, 12);
    });

    it("never asks for a negative start on a very short track", () => {
        const w = previewWindow(ticks(8));
        assert.ok(w.startSeconds >= 0);
        assert.ok(w.durationSeconds > 0);
        assert.ok(w.startSeconds + w.durationSeconds <= 8.01);
    });

    it("falls back when the runtime is unknown", () => {
        const w = previewWindow(null);
        assert.equal(w.startSeconds, 0);
        assert.equal(w.durationSeconds, 24);
    });

    it("asks Jellyfin to seek, in ticks, to the Wadsworth point", () => {
        // Production failed with "Failed to resolve hostname jellyfin" when ffmpeg
        // held the URL, and a byte offset into a static file has no container
        // header. Jellyfin seeks instead, and it wants 100ns ticks.
        const w = previewWindow(ticks(600));
        assert.equal(previewStartTicks(w), Math.round(600 * WADSWORTH) * 10_000_000);
        assert.equal(Number.isInteger(previewStartTicks(w)), true);
        assert.equal(previewStartTicks(previewWindow(null)), 0);
    });

    it("budgets only the snippet, so the transcode stops instead of running the track out", () => {
        const w = previewWindow(ticks(600));
        const budget = previewBudgetBytes(w, 96_000);
        const audioBytes = (w.durationSeconds * 96_000) / 8;
        assert.ok(budget > audioBytes, "leaves room for the ID3 tag ahead of frame one");
        // The guard that matters: a 24s snippet must not pull a whole 10 minute track.
        assert.ok(budget < audioBytes * 3, `budget ${budget} is snippet-sized`);
    });

    it("seeks by time, never by byte offset, so FLAC and M4A still decode", () => {
        const preview = require("../dist/audio/trackPreview");
        assert.equal(typeof preview.previewByteRange, "undefined");
    });
});


const fs = require("node:fs");
const path = require("node:path");
const read = (rel) => fs.readFileSync(path.join(__dirname, "..", rel), "utf8");

describe("build-a-mix surface", () => {
    const page = read("client/pages/BuildMixPage.tsx");
    const server = read("src/webserver/index.ts");

    it("searches the local index, not Jellyfin, so typing is cheap", () => {
        assert.match(server, /app\.get\("\/music\/:libraryId\/search"/);
        assert.match(page, /\/music\/\$\{libraryId\}\/search\?/);
    });

    it("gives 828 genres a text box instead of a dropdown", () => {
        assert.match(page, /Autocomplete/);
        assert.match(page, /\/index\/genres/);
        assert.match(server, /app\.get\("\/music\/:libraryId\/index\/genres"/);
    });

    it("drives from the keyboard: arrows move, Enter adds, Ctrl+Enter auditions", () => {
        assert.match(page, /ArrowDown/);
        assert.match(page, /ArrowUp/);
        assert.match(page, /e\.ctrlKey \|\| e\.metaKey/);
        assert.match(page, /searchRef\.current\?\.focus\(\)/);
    });

    it("keeps the shortlist in the URL so Back returns to it", () => {
        assert.match(page, /useSearchParams/);
        assert.match(page, /\{ replace: true \}/);
    });

    it("auditions from the Wadsworth point", () => {
        assert.match(server, /app\.get\("\/tracks\/:trackId\/preview"/);
        assert.match(page, /\/tracks\/\$\{row\.itemId\}\/preview/);
        assert.match(server, /previewWindow\(audio\.track\.runtimeTicks\)/);
    });

    it("shows the signals a picker uses, and the duplicate count", () => {
        assert.match(page, /row\.playCount/);
        assert.match(page, /row\.favorite/);
        assert.match(page, /copies > 1/);
        assert.match(page, /orderedGenres\(row\.genres, genre\)\.slice/);
    });

    it("treats target length as an input, not a readout", () => {
        assert.match(page, /slot-budget/);
        assert.match(page, /left, \{fits\} of these fit/);
    });

    it("serves the deep route on a hard refresh", () => {
        const { isSpaClientPath } = require("../dist/webserver/spaFallback");
        assert.equal(isSpaClientPath("/listen/abc123/mix"), true);
        assert.equal(isSpaClientPath("/music/abc123/search"), false);
        assert.match(server, /app\.get\("\/listen\/:libraryId\/mix", requireSiteFeature\("listen"\)/);
    });
});


describe("ledger rows written before the rename", () => {
    const { migrateLedgerEntry } = require("../dist/audio/listenLedger");

    /**
     * The rename changed the type and the API but not the JSON on disk, so every
     * stored row arrived without `recorded` - and the shelf read its length,
     * which threw during render and blanked the whole Listen page.
     */
    it("maps the old pressed fields onto the new names", () => {
        const legacy = {
            id: "20261223T001546Z-4a50f9db",
            bakeKey: "cart1:abc",
            kind: "cart",
            label: "Mix cart",
            requested: [{ itemId: "t1", name: "A", artist: "X" }],
            pressed: [{ itemId: "t1", name: "A", artist: "X" }],
            skipped: [],
            visualize: false,
            crossfadeMs: 0,
            proxyId: "cap1",
            pressedAt: "2026-12-23T00:15:46.000Z",
            expiresAt: null,
            status: "live",
        };
        const row = migrateLedgerEntry(legacy);
        assert.ok(Array.isArray(row.recorded), "recorded must exist after migration");
        assert.equal(row.recorded.length, 1);
        assert.equal(row.recordedAt, "2026-12-23T00:15:46.000Z");
    });

    it("never leaves the array fields undefined, whatever the row holds", () => {
        const row = migrateLedgerEntry({ id: "x" });
        assert.deepEqual(row.requested, []);
        assert.deepEqual(row.recorded, []);
        assert.deepEqual(row.skipped, []);
        assert.equal(typeof row.recordedAt, "string");
    });

    it("leaves an already-migrated row alone", () => {
        const row = migrateLedgerEntry({
            id: "y",
            recorded: [{ itemId: "t9", name: "B", artist: "Y" }],
            recordedAt: "2026-12-25T00:00:00.000Z",
        });
        assert.equal(row.recorded.length, 1);
        assert.equal(row.recordedAt, "2026-12-25T00:00:00.000Z");
    });

    it("drops junk rather than admitting a row with no id", () => {
        assert.equal(migrateLedgerEntry(null), null);
        assert.equal(migrateLedgerEntry("nope"), null);
        assert.equal(migrateLedgerEntry({ noId: true }), null);
    });
});

describe("the client is type-checked", () => {
    /**
     * The root tsconfig only includes "src", and vite strips types without
     * checking them - so `tape.pressed` on a type without that property
     * compiled, bundled, shipped, and blanked the page at render.
     */
    it("has a client tsconfig covering client/", () => {
        const cfg = read("tsconfig.client.json");
        assert.match(cfg, /"include":\s*\[\s*"client"/);
        assert.match(cfg, /"noEmit":\s*true/);
        assert.match(cfg, /"strict":\s*true/);
    });

    it("runs that check in build and test, not just on request", () => {
        const pkg = JSON.parse(read("package.json"));
        assert.match(pkg.scripts["typecheck:client"], /tsconfig\.client\.json/);
        assert.match(pkg.scripts.test, /typecheck:client/);
        assert.match(pkg.scripts.build, /typecheck:client/);
    });
});

describe("the migration actually finishes", () => {
    const { migrateLedgerEntry } = require("../dist/audio/listenLedger");

    it("drops the legacy keys instead of carrying them forward", () => {
        // persist() writes the migrated object straight back, so keeping the old
        // keys would re-save the old shape on every load - forever.
        const row = migrateLedgerEntry({
            id: "z",
            pressed: [{ itemId: "t1", name: "A", artist: "X" }],
            pressedAt: "2026-12-23T00:00:00.000Z",
        });
        assert.equal("pressed" in row, false, "legacy pressed must not survive");
        assert.equal("pressedAt" in row, false, "legacy pressedAt must not survive");
        assert.equal(row.recorded.length, 1, "but its data must");
        assert.equal(row.recordedAt, "2026-12-23T00:00:00.000Z");
    });
});
