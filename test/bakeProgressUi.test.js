const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const modal = fs.readFileSync(
    path.join(__dirname, "../client/components/AlbumMintModal.tsx"),
    "utf8",
);

describe("bake modal progress", () => {
    it("renders a progress bar and per-track bake stages instead of a spinner-only wait", () => {
        assert.match(modal, /Progress/);
        assert.match(modal, /progress\?\.percent|progress\.percent/);
        assert.match(modal, /progress\?\.label|progress\.label/);
        assert.match(modal, /track\.stage|row\.stage/);
        assert.doesNotMatch(modal, /Joining tracks into one MP4/);
    });

    it("keeps a finished bake visible when clipboard copy is denied", () => {
        assert.match(modal, /clipboard\.writeText/);
        assert.match(modal, /try \{\s*await navigator\.clipboard\.writeText\(url\)/);
        assert.match(modal, /Keep the minted URL on screen when the clipboard is blocked/);
        assert.match(modal, /status === 'ready'[\s\S]*setMixTracks/);
    });

    it("offers a visualizations checkbox and sends it with the bake request", () => {
        assert.match(modal, /Checkbox/);
        assert.match(modal, /Add visualizations to this bake/);
        assert.match(modal, /visualize/);
        assert.match(modal, /JSON\.stringify\([\s\S]*visualize/);
    });
});
