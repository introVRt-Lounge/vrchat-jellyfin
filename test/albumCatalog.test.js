const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const {
    albumArtistName,
    mapAlbumItem,
    mapAlbumTrack,
    sortAlbumTracks,
    totalRuntimeTicks,
} = require("../dist/jellyfin/albumCatalog");

function fakeImageUrl(itemId, imageType, tags) {
    const tag = tags?.[imageType] || "";
    return `/img/${itemId}?type=${imageType}&tag=${tag}`;
}

describe("album catalog mapping", () => {
    it("prefers AlbumArtist, then first Artists entry", () => {
        assert.equal(
            albumArtistName({ AlbumArtist: "The Band", Artists: ["Guest"] }),
            "The Band",
        );
        assert.equal(albumArtistName({ Artists: ["Solo"] }), "Solo");
        assert.equal(albumArtistName({}), null);
    });

    it("maps a MusicAlbum row for the Listen grid", () => {
        const row = mapAlbumItem(
            {
                Id: "alb1",
                Name: "Night Drive",
                Type: "MusicAlbum",
                AlbumArtist: "The Band",
                ProductionYear: 1999,
                RunTimeTicks: 3_600_000_000,
                ImageTags: { Primary: "tag1" },
            },
            fakeImageUrl,
        );
        assert.deepEqual(row, {
            itemId: "alb1",
            name: "Night Drive",
            type: "MusicAlbum",
            artist: "The Band",
            year: 1999,
            runtimeTicks: 3_600_000_000,
            thumbnailUrl: "/img/alb1?type=Primary&tag=tag1",
        });
    });

    it("skips items with no Id", () => {
        assert.equal(mapAlbumItem({ Name: "Nope" }, fakeImageUrl), null);
        assert.equal(mapAlbumTrack({ Name: "Nope" }), null);
    });

    it("maps an Audio track with disc and track numbers", () => {
        assert.deepEqual(
            mapAlbumTrack({
                Id: "t1",
                Name: "Opener",
                Type: "Audio",
                IndexNumber: 1,
                ParentIndexNumber: 2,
                RunTimeTicks: 180_000_000,
            }),
            {
                itemId: "t1",
                name: "Opener",
                type: "Audio",
                index: 1,
                disc: 2,
                runtimeTicks: 180_000_000,
            },
        );
    });
});

describe("sortAlbumTracks", () => {
    it("orders by disc then track, then name", () => {
        const rows = sortAlbumTracks([
            { itemId: "c", name: "C", disc: 2, index: 1 },
            { itemId: "b", name: "B", disc: 1, index: 2 },
            { itemId: "a", name: "A", disc: 1, index: 1 },
            { itemId: "d", name: "Zed", disc: 1, index: null },
            { itemId: "e", name: "Ann", disc: 1, index: null },
        ]);
        assert.deepEqual(
            rows.map((r) => r.itemId),
            ["a", "b", "e", "d", "c"],
        );
    });
});

describe("totalRuntimeTicks", () => {
    it("sums finite track runtimes and ignores missing values", () => {
        assert.equal(
            totalRuntimeTicks([
                { runtimeTicks: 10 },
                { runtimeTicks: null },
                { runtimeTicks: 5 },
            ]),
            15,
        );
    });
});
