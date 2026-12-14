const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const {
    isWatchLibrary,
    isListenLibrary,
} = require("../dist/jellyfin/libraryModes");

describe("library mode filters", () => {
    it("Watch keeps movies and TV, Listen keeps music", () => {
        assert.equal(isWatchLibrary("movies"), true);
        assert.equal(isWatchLibrary("TvShows"), true);
        assert.equal(isWatchLibrary("music"), false);
        assert.equal(isListenLibrary("music"), true);
        assert.equal(isListenLibrary("Music"), true);
        assert.equal(isListenLibrary("movies"), false);
        assert.equal(isListenLibrary("books"), false);
    });
});
