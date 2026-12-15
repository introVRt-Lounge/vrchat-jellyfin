const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { jellyfinErrorSummary } = require("../dist/jellyfin/safeLog.js");

describe("jellyfinErrorSummary", () => {
    it("keeps status and message without dumping request credentials", () => {
        const error = new Error("Request failed with status code 401");
        error.response = { status: 401 };
        error.config = {
            data: { Username: "vrchat", Pw: "super-secret-password-xyz" },
            headers: { Authorization: 'MediaBrowser Token="deadbeef"' },
        };
        const summary = jellyfinErrorSummary(error);
        assert.match(summary, /401/);
        assert.equal(summary.includes("super-secret-password-xyz"), false);
        assert.equal(summary.includes("deadbeef"), false);
        assert.equal(summary.includes("Pw"), false);
    });
});
