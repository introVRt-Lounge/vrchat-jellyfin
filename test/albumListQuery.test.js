const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
    RECENT_ALBUM_LIMIT,
    SEARCH_ALBUM_LIMIT,
    parseAlbumListQuery,
} = require("../dist/jellyfin/albumListQuery");

describe("parseAlbumListQuery", () => {
    it("defaults to the 20 most recent albums", () => {
        assert.deepEqual(parseAlbumListQuery({}), {
            mode: "recent",
            q: "",
            limit: RECENT_ALBUM_LIMIT,
            offset: 0,
        });
        assert.equal(RECENT_ALBUM_LIMIT, 20);
    });

    it("ignores browse-all limits when there is no search", () => {
        assert.deepEqual(parseAlbumListQuery({ limit: "100000", offset: "40" }), {
            mode: "recent",
            q: "",
            limit: 20,
            offset: 0,
        });
    });

    it("searches when q is present and caps result size", () => {
        assert.deepEqual(parseAlbumListQuery({ q: "  Enigma  ", limit: "999" }), {
            mode: "search",
            q: "Enigma",
            limit: SEARCH_ALBUM_LIMIT,
            offset: 0,
        });
        assert.equal(SEARCH_ALBUM_LIMIT, 50);
    });
});
