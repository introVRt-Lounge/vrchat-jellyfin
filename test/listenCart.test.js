const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const {
    CART_MAX,
    cartBakeKey,
    normalizeCartQueries,
    normalizeCartTrackIds,
    parseCartBakeKey,
    parseTracklistLines,
    pickBestTrackMatch,
    trackMatchScore,
} = require("../dist/audio/listenCart");
const {
    fallbackQueries,
    mapBounded,
    resolveCartQueries,
    resolveCartText,
} = require("../dist/audio/listenCartResolve");
const { isPerTrackCoverBakeKey } = require("../dist/audio/listenMix");
const { stripVisualBakeKey, withVisualBakeKey } = require("../dist/audio/visualBake");

const read = (relative) => fs.readFileSync(path.join(__dirname, "..", relative), "utf8");

describe("mix cart bake keys", () => {
    it("carries the hand-picked order in the key so bakes stay stateless", () => {
        const key = cartBakeKey(["a1", "b2", "c3"]);
        assert.equal(key, "cart1:a1,b2,c3");
        assert.deepEqual(parseCartBakeKey(key), ["a1", "b2", "c3"]);
    });

    it("keeps the same order reusable and a different order distinct", () => {
        assert.equal(cartBakeKey(["a1", "b2"]), cartBakeKey(["a1", "b2"]));
        assert.notEqual(cartBakeKey(["a1", "b2"]), cartBakeKey(["b2", "a1"]));
    });

    it("survives the visualization suffix", () => {
        const key = withVisualBakeKey(cartBakeKey(["a1", "b2"]), true);
        const stripped = stripVisualBakeKey(key);
        assert.equal(stripped.visualize, true);
        assert.deepEqual(parseCartBakeKey(stripped.bakeKey), ["a1", "b2"]);
    });

    it("rejects keys that are not carts", () => {
        assert.equal(parseCartBakeKey("mix5:alb1:seed:20"), null);
        assert.equal(parseCartBakeKey("cart1:"), null);
        assert.equal(parseCartBakeKey("album-id"), null);
    });

    it("gives each cart track its own still, like radio mixes", () => {
        assert.equal(isPerTrackCoverBakeKey(cartBakeKey(["a1", "b2"])), true);
        assert.equal(isPerTrackCoverBakeKey("plain-album-id"), false);
    });
});

describe("mix cart track ids", () => {
    it("drops junk, trims, and keeps each track once", () => {
        assert.deepEqual(
            normalizeCartTrackIds([" a1 ", "a1", "", null, 7, "b/2", "c3"]),
            ["a1", "c3"],
        );
    });

    it("caps one cart at the bake ceiling", () => {
        const ids = Array.from({ length: CART_MAX + 25 }, (_, i) => `t${i}`);
        assert.equal(normalizeCartTrackIds(ids).length, CART_MAX);
    });

    it("ignores non-array bodies", () => {
        assert.deepEqual(normalizeCartTrackIds("a1,b2"), []);
        assert.deepEqual(normalizeCartTrackIds(undefined), []);
    });
});

describe("pasted tracklists", () => {
    it("strips set-list numbering and timestamps", () => {
        const lines = parseTracklistLines(
            [
                "01. Burial - Archangel",
                "- Boards of Canada - Roygbiv [04:12]",
                "00:00 Aphex Twin - Xtal",
                "   ",
                "2) Autechre - Eutow",
            ].join("\n"),
        );
        assert.deepEqual(lines, [
            "Burial - Archangel",
            "Boards of Canada - Roygbiv",
            "Aphex Twin - Xtal",
            "Autechre - Eutow",
        ]);
    });

    it("caps a pasted list at the bake ceiling", () => {
        const text = Array.from({ length: CART_MAX + 10 }, (_, i) => `Artist - Track ${i}`).join("\n");
        assert.equal(parseTracklistLines(text).length, CART_MAX);
    });

    it("ignores non-string bodies", () => {
        assert.deepEqual(parseTracklistLines(undefined), []);
        assert.deepEqual(parseTracklistLines(["a"]), []);
    });

    it("matches a written line against library rows in either word order", () => {
        const candidates = [
            { itemId: "t1", name: "Archangel", artist: "Burial" },
            { itemId: "t2", name: "Near Dark", artist: "Burial" },
        ];
        assert.equal(pickBestTrackMatch("Burial - Archangel", candidates).itemId, "t1");
        assert.equal(pickBestTrackMatch("Archangel by Burial", candidates).itemId, "t1");
    });

    it("reports a miss instead of baking the wrong track", () => {
        const candidates = [{ itemId: "t1", name: "Archangel", artist: "Burial" }];
        assert.equal(pickBestTrackMatch("Dolly Parton - Jolene", candidates), null);
        assert.ok(trackMatchScore("Burial - Archangel", candidates[0]) > 0.9);
    });
});

describe("mix cart queries", () => {
    it("trims, drops blanks, and caps the list", () => {
        assert.deepEqual(normalizeCartQueries([" Burial - Archangel ", "", 5]), [
            "Burial - Archangel",
        ]);
        assert.equal(
            normalizeCartQueries(Array.from({ length: CART_MAX + 5 }, () => "x y")).length,
            CART_MAX,
        );
    });
});

describe("resolving a tracklist against the library", () => {
    const LIBRARY = [
        { itemId: "t1", name: "Archangel", artist: "Burial", albumId: "a1", runtimeTicks: 100 },
        { itemId: "t2", name: "Near Dark", artist: "Burial", albumId: "a1", runtimeTicks: 200 },
        { itemId: "t3", name: "Roygbiv", artist: "Boards of Canada", albumId: "a2", runtimeTicks: 300 },
    ];

    function stubSearch(rows = LIBRARY) {
        const terms = [];
        const search = async (libraryId, term) => {
            terms.push(term);
            return rows;
        };
        return { search, terms };
    }

    it("keeps the written order and reports lines the library does not have", async () => {
        const { search } = stubSearch();
        const resolved = await resolveCartText(
            "02. Boards of Canada - Roygbiv (04:12)\nBurial - Archangel\nDolly Parton - Jolene",
            { search },
        );
        assert.deepEqual(
            resolved.tracks.map((track) => track.itemId),
            ["t3", "t1"],
        );
        assert.deepEqual(resolved.unmatched, ["Dolly Parton - Jolene"]);
        assert.equal(resolved.tracks[0].runtimeTicks, 300);
    });

    it("gives a repeated line the next best row instead of the same track twice", async () => {
        const { search } = stubSearch();
        const resolved = await resolveCartQueries(["Burial", "Burial"], { search });
        assert.deepEqual(
            resolved.tracks.map((track) => track.itemId),
            ["t1", "t2"],
        );
    });

    it("retries on the title alone before giving up on a line", async () => {
        const { terms } = stubSearch();
        const search = async (libraryId, term) => {
            terms.push(term);
            return term === "Archangel" ? LIBRARY : [];
        };
        const resolved = await resolveCartQueries(["Burial - Archangel"], { search });
        assert.deepEqual(
            resolved.tracks.map((track) => track.itemId),
            ["t1"],
        );
        assert.deepEqual(terms, ["Burial - Archangel", "Archangel"]);
        assert.deepEqual(fallbackQueries("Burial - Archangel"), ["Archangel", "Burial"]);
    });

    it("scopes the search to one library when asked", async () => {
        const seen = [];
        const search = async (libraryId, term) => {
            seen.push(libraryId);
            return LIBRARY;
        };
        await resolveCartQueries(["Burial - Archangel"], { search, libraryId: "lib7" });
        assert.deepEqual(seen, ["lib7"]);
    });

    it("searches a long paste in parallel without reordering the result", async () => {
        const size = 40;
        let inFlight = 0;
        let peak = 0;
        const search = async (libraryId, term) => {
            inFlight += 1;
            peak = Math.max(peak, inFlight);
            await new Promise((resolve) => setTimeout(resolve, 1));
            inFlight -= 1;
            return [{ itemId: `id-${term}`, name: term, artist: null }];
        };
        const queries = Array.from({ length: size }, (_, i) => `track${i}`);
        const resolved = await resolveCartQueries(queries, { search });
        assert.deepEqual(
            resolved.tracks.map((track) => track.itemId),
            queries.map((query) => `id-${query}`),
        );
        assert.ok(peak > 1, "searches must not run strictly one at a time");
        assert.ok(peak <= 5, `search concurrency stayed bounded, saw ${peak}`);
    });

    it("returns an empty resolve for an empty paste", async () => {
        const { search, terms } = stubSearch();
        assert.deepEqual(await resolveCartText("   \n\n", { search }), {
            tracks: [],
            unmatched: [],
        });
        assert.equal(terms.length, 0);
    });

    it("keeps bounded mapping in input order", async () => {
        const out = await mapBounded([3, 1, 2], 2, async (n) => {
            await new Promise((resolve) => setTimeout(resolve, n));
            return n * 10;
        });
        assert.deepEqual(out, [30, 10, 20]);
    });
});

describe("mix cart server surface", () => {
    const server = read("src/webserver/index.ts");

    it("bakes the posted order through the existing audio bake path", () => {
        assert.match(server, /app\.post\("\/listen\/cart\/stream"/);
        assert.match(server, /normalizeCartTrackIds\(req\.body\?\.trackIds\)/);
        assert.match(server, /reuseOrStartBake\(\s*res,\s*cartBakeKey\(trackIds\)/);
        assert.match(server, /wantVisualBake\(req\.body\?\.visualize\)/);
    });

    it("exposes resolve and rehydrate endpoints for people and agents", () => {
        assert.match(server, /app\.post\("\/listen\/cart\/resolve"/);
        assert.match(server, /app\.get\("\/listen\/cart\/tracks"/);
        assert.match(server, /app\.get\("\/music\/:libraryId\/tracks"/);
    });

    it("hands the Jellyfin search to the resolver instead of importing the singleton", () => {
        assert.match(server, /const cartTrackSearch: CartTrackSearch/);
        assert.doesNotMatch(
            read("src/audio/listenCartResolve.ts"),
            /from "\.\.\/jellyfin"/,
        );
    });

    it("rebuilds cart tracks in the requested order", () => {
        const client = read("src/jellyfin/client.ts");
        assert.match(client, /getAudioTracksByIds/);
        assert.match(client, /trackIds\s*\n?\s*\.map\(\(id\) => byId\.get\(id\)\)/);
    });

    it("resolves a cart bake key back to its tracks", () => {
        const stream = read("src/audio/albumStream.ts");
        assert.match(stream, /parseCartBakeKey\(bakeKey\)/);
        assert.match(stream, /getAudioTracksByIds\(cart\)/);
    });
});

describe("mix cart UI", () => {
    const context = read("client/MixCartContext.tsx");
    const panel = read("client/components/MixCartPanel.tsx");
    const albumPage = read("client/pages/AlbumPage.tsx");
    const libraryPage = read("client/pages/ListenLibraryPage.tsx");

    it("holds one cart above the routes so album and search picks share it", () => {
        assert.match(read("client/App.tsx"), /<MixCartProvider>/);
        assert.match(context, /appendCartTracks/);
        assert.match(context, /moveCartTrack/);
        assert.match(context, /localStorage\.setItem/);
    });

    it("adds, removes, and reorders without duplicating a track", () => {
        assert.match(context, /seen\.has\(track\.itemId\)/);
        assert.match(context, /next\.splice\(from, 1\)/);
        assert.match(context, /current\.filter\(\(track\) => track\.itemId !== itemId\)/);
    });

    it("shows count and total duration, and drags to reorder", () => {
        assert.match(panel, /mix-cart-summary/);
        assert.match(panel, /formatSpanMs\(cart\.totalMs\)/);
        assert.match(panel, /draggable/);
        assert.match(panel, /onDragStart/);
        assert.match(panel, /onDrop/);
        assert.match(panel, /Move \$\{track\.name \|\| 'track'\} up/);
        assert.match(panel, /Remove \$\{track\.name \|\| 'track'\} from mix cart/);
    });

    it("bakes the cart order as one capability URL", () => {
        assert.match(panel, /streamPath="\/listen\/cart\/stream"/);
        assert.match(panel, /bakeBody=\{\{ trackIds: ids \}\}/);
        assert.match(panel, /const ids = cart\.tracks\.map\(\(track\) => track\.itemId\)/);
        assert.match(read("client/components/AlbumMintModal.tsx"), /\.\.\.bakeBody/);
    });

    it("fills the cart from an album or from track search", () => {
        assert.match(albumPage, /Add album to mix cart/);
        assert.match(albumPage, /Add to cart/);
        assert.match(libraryPage, /\/music\/\$\{libraryId\}\/tracks\?/);
        assert.match(libraryPage, /Add to cart/);
    });

    it("carries a cart in a link instead of a server-side cart store", () => {
        assert.match(context, /cartIdsFromSearch/);
        assert.match(context, /\/listen\/cart\/tracks\?ids=/);
        assert.match(panel, /Copy draft link/);
        assert.match(read("client/components/MixCartPastePanel.tsx"), /\/listen\/cart\/resolve/);
    });
});
