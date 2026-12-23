const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = (relative) => fs.readFileSync(path.join(__dirname, "..", relative), "utf8");

const libraryPage = read("client/pages/ListenLibraryPage.tsx");
const albumPage = read("client/pages/AlbumPage.tsx");

describe("Listen back navigation", () => {
    /**
     * Held in component state, the search was lost the moment you opened an
     * album, so Back landed on a blank library page and you had to search from
     * scratch. The URL is the only place that survives a navigation.
     */
    it("keeps the album search in the URL, not in component state", () => {
        assert.match(libraryPage, /useSearchParams/);
        assert.match(libraryPage, /searchParams\.get\('q'\)/);
        assert.doesNotMatch(
            libraryPage,
            /const \[searchQuery, setSearchQuery\] = useState/,
            "search must not live in component state - that is the bug",
        );
    });

    it("replaces history while typing so Back does not walk letter by letter", () => {
        assert.match(libraryPage, /\{ replace: true, state: location\.state \}/);
        const setter = libraryPage.slice(
            libraryPage.indexOf("const setSearchQuery"),
            libraryPage.indexOf("useEffect"),
        );
        assert.doesNotMatch(setter, /replace: false/);
    });

    it("carries route state through a search so the library name survives typing", () => {
        // setSearchParams drops location.state unless it is passed explicitly.
        assert.match(libraryPage, /state: location\.state/);
    });

    it("clears the query out of the URL rather than leaving an empty one", () => {
        assert.match(libraryPage, /else next\.delete\('q'\)/);
    });

    it("never re-adds the consumed cart parameter", () => {
        assert.match(libraryPage, /next\.delete\('cart'\)/);
    });

    it("steps back one place, and does not dead-end on a pasted album link", () => {
        assert.match(albumPage, /const goBack = \(\)/);
        assert.match(albumPage, /location\.key === 'default'/);
        assert.match(albumPage, /navigate\('\/listen'\)/);
        assert.match(albumPage, /onPress=\{goBack\}/);
        assert.doesNotMatch(
            albumPage,
            /onPress=\{\(\) => navigate\(-1\)\}/,
            "bare navigate(-1) leaves the app when there is no history",
        );
    });

    it("still pushes a history entry when opening an album", () => {
        // Album clicks must push, or Back has nothing to return to.
        assert.match(libraryPage, /navigate\(`\/album\/\$\{album\.itemId\}`\)/);
    });
});
