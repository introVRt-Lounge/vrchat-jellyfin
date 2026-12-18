const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");

function read(rel) {
    return fs.readFileSync(path.join(root, rel), "utf8");
}

describe("catalog pages retry Jellyfin-not-ready responses", () => {
    const pages = [
        "client/pages/ListenLibrariesPage.tsx",
        "client/pages/LibrariesPage.tsx",
        "client/pages/ListenLibraryPage.tsx",
        "client/pages/AlbumPage.tsx",
        "client/pages/LibraryPage.tsx",
        "client/pages/TVShowPage.tsx",
        "client/pages/SeasonPage.tsx",
        "client/pages/ItemPage.tsx",
    ];

    for (const page of pages) {
        it(`${page} loads catalog JSON through fetchJsonWithRetry`, () => {
            const src = read(page);
            assert.match(src, /fetchJsonWithRetry/);
        });
    }

    it("Listen home keeps the loading grid while retrying", () => {
        const src = read("client/pages/ListenLibrariesPage.tsx");
        assert.match(src, /setLoading\(false\)/);
        assert.match(src, /Failed to load music libraries/);
    });
});
