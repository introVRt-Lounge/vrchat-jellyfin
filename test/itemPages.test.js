const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { nextItemPageStart } = require("../dist/jellyfin/itemPages");

describe("nextItemPageStart", () => {
    it("asks for another page when this one is full", () => {
        assert.equal(nextItemPageStart(0, 500, 500, 12000), 500);
    });

    it("stops on a short page, empty page, or TotalRecordCount", () => {
        assert.equal(nextItemPageStart(10000, 12, 500, 10012), null);
        assert.equal(nextItemPageStart(0, 0, 500, 0), null);
        assert.equal(nextItemPageStart(11500, 500, 500, 12000), null);
    });
});
