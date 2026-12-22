const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const {
    LEDGER_MAX_ENTRIES,
    SET_NAME_MAX,
    isNamedSet,
    normalizeSetName,
    pruneEntries,
} = require("../dist/audio/listenLedger");

const read = (relative) => fs.readFileSync(path.join(__dirname, "..", relative), "utf8");

function entry(id, pressedAt, name = null) {
    return { id, name, pressedAt, bakeKey: "cart1:a", kind: "cart", label: "Mix cart", requested: [], pressed: [], skipped: [], visualize: false, crossfadeMs: 0, proxyId: "p" + id, expiresAt: null, status: "live" };
}

describe("set names", () => {
    it("trims, collapses whitespace, and treats blank as no name", () => {
        assert.equal(normalizeSetName("  afterparty  "), "afterparty");
        assert.equal(normalizeSetName("last    Friday"), "last Friday");
        assert.equal(normalizeSetName("   "), null);
        assert.equal(normalizeSetName(""), null);
        assert.equal(normalizeSetName(undefined), null);
        assert.equal(normalizeSetName(42), null);
    });

    it("caps a name at a sane length", () => {
        const long = "a".repeat(SET_NAME_MAX + 40);
        assert.equal(normalizeSetName(long).length, SET_NAME_MAX);
        assert.equal(SET_NAME_MAX, 60);
    });

    it("recognises a named set", () => {
        assert.equal(isNamedSet(entry("1", "2026-12-21T00:00:00Z", "sleep")), true);
        assert.equal(isNamedSet(entry("2", "2026-12-21T00:00:00Z", null)), false);
        assert.equal(isNamedSet(entry("3", "2026-12-21T00:00:00Z", "   ")), false);
    });
});

describe("naming a set keeps it", () => {
    it("never prunes a named set, however old", () => {
        const rows = [
            entry("ancient", "2020-01-01T00:00:00Z", "sleep"),
            ...Array.from({ length: 5 }, (_, i) =>
                entry(`new${i}`, `2026-12-2${i}T00:00:00Z`),
            ),
        ];
        const kept = pruneEntries(rows, 3);
        assert.ok(
            kept.some((row) => row.id === "ancient"),
            "a named set must survive pruning",
        );
        assert.equal(kept.filter((row) => !row.name).length, 3, "unnamed rows obey the cap");
    });

    it("keeps the newest unnamed pressings when it prunes", () => {
        const rows = [
            entry("old", "2026-12-01T00:00:00Z"),
            entry("mid", "2026-12-10T00:00:00Z"),
            entry("new", "2026-12-20T00:00:00Z"),
        ];
        assert.deepEqual(
            pruneEntries(rows, 2).map((row) => row.id),
            ["new", "mid"],
        );
    });

    it("does not cap named sets against the unnamed ceiling", () => {
        const named = Array.from({ length: LEDGER_MAX_ENTRIES + 10 }, (_, i) =>
            entry(`n${i}`, `2026-11-${String((i % 28) + 1).padStart(2, "0")}T00:00:00Z`, `set ${i}`),
        );
        assert.equal(pruneEntries(named, LEDGER_MAX_ENTRIES).length, named.length);
    });

    it("clearing a name lets the pressing age out again", () => {
        const rows = [entry("kept", "2020-01-01T00:00:00Z", "sleep"), entry("fresh", "2026-12-20T00:00:00Z")];
        assert.equal(pruneEntries(rows, 1).length, 2);
        rows[0].name = null;
        assert.deepEqual(
            pruneEntries(rows, 1).map((row) => row.id),
            ["fresh"],
        );
    });
});

describe("named set wiring", () => {
    const server = read("src/webserver/index.ts");
    const shelf = read("client/components/RecentPressingsShelf.tsx");
    const ledger = read("src/audio/listenLedger.ts");

    it("exposes naming and a named-only view", () => {
        assert.match(server, /app\.post\("\/listen\/ledger\/:id\/name"/);
        assert.match(server, /namedOnly: req\.query\.named === "true"/);
        assert.match(server, /That pressing is no longer in the ledger/);
    });

    it("persists through the prune that protects named sets", () => {
        assert.match(ledger, /pruneEntries\(\[\.\.\.entries\.values\(\)\], LEDGER_MAX_ENTRIES\)/);
        assert.match(ledger, /export async function namePressing/);
    });

    it("names, renames, and clears from the shelf", () => {
        assert.match(shelf, /\/listen\/ledger\/\$\{id\}\/name/);
        assert.match(shelf, /Name this set/);
        assert.match(shelf, /Rename/);
        assert.match(shelf, /Remove name/);
        assert.match(shelf, /sleep, afterparty, last Friday/);
    });

    it("recalls a set by pressing the same order through the bake path", () => {
        assert.match(shelf, /Press this set/);
        assert.match(shelf, /streamPath="\/listen\/cart\/stream"/);
        assert.match(shelf, /trackIds: \(recall\?\.requested \|\| \[\]\)\.map\(\(track\) => track\.itemId\)/);
        assert.match(shelf, /Show named sets/);
    });
});
