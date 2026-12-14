const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const {
    albumCollapseKey,
    collapseAlbumRows,
} = require("../dist/jellyfin/albumCollapse");

function album(partial) {
    return {
        itemId: partial.itemId,
        name: partial.name,
        artist: partial.artist,
        year: partial.year ?? null,
        runtimeTicks: partial.runtimeTicks ?? null,
        thumbnailUrl: partial.thumbnailUrl ?? null,
        type: "MusicAlbum",
    };
}

describe("albumCollapseKey", () => {
    it("treats punctuation variants of the same album as one key", () => {
        const a = albumCollapseKey({
            name: "MCMXC a. D.",
            artist: "Enigma",
            year: 1990,
        });
        const b = albumCollapseKey({
            name: "MCMXC a.D.",
            artist: "Enigma",
            year: 1990,
        });
        assert.equal(a, b);
    });

    it("keeps a bonus disc title distinct from the main album", () => {
        const main = albumCollapseKey({
            name: "MCMXC a.D.",
            artist: "Enigma",
            year: 1990,
        });
        const bonus = albumCollapseKey({
            name: "MCMXC AD (Bonus Disc)",
            artist: "Enigma",
            year: 1999,
        });
        assert.notEqual(main, bonus);
        const compact = albumCollapseKey({
            name: "MCMXC AD",
            artist: "Enigma",
            year: 1991,
        });
        assert.equal(main, compact);
    });
});

describe("collapseAlbumRows", () => {
    it("keeps the longest copy and records how many clones it replaced", () => {
        const rows = collapseAlbumRows([
            album({
                itemId: "short",
                name: "MCMXC a.D.",
                artist: "Enigma",
                year: 1990,
                runtimeTicks: 10,
            }),
            album({
                itemId: "fat",
                name: "MCMXC a. D.",
                artist: "Enigma",
                year: 1990,
                runtimeTicks: 90,
                thumbnailUrl: "/img/fat",
            }),
            album({
                itemId: "other",
                name: "The Cross of Changes",
                artist: "Enigma",
                year: 1993,
                runtimeTicks: 50,
            }),
        ]);
        assert.equal(rows.length, 2);
        assert.equal(rows[0].itemId, "fat");
        assert.equal(rows[0].copyCount, 2);
        assert.equal(rows[1].itemId, "other");
        assert.equal(rows[1].copyCount, 1);
    });
});
