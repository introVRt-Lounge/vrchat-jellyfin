const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const {
    fetchJsonWithRetry,
    isRetryableStatus,
} = require("../dist/httpRetry");

function jsonResponse(status, body) {
    return {
        ok: status >= 200 && status < 300,
        status,
        json: async () => body,
    };
}

describe("HTTP retry for Jellyfin-not-ready catalog loads", () => {
    it("treats 502, 503, and 504 as retryable", () => {
        assert.equal(isRetryableStatus(502), true);
        assert.equal(isRetryableStatus(503), true);
        assert.equal(isRetryableStatus(504), true);
        assert.equal(isRetryableStatus(404), false);
        assert.equal(isRetryableStatus(401), false);
        assert.equal(isRetryableStatus(200), false);
    });

    it("returns JSON after transient 503s", async () => {
        let calls = 0;
        const fetchImpl = async () => {
            calls += 1;
            if (calls < 3) return jsonResponse(503, { error: "starting" });
            return jsonResponse(200, [{ name: "Music" }]);
        };
        const data = await fetchJsonWithRetry("/libraries", {
            fetchImpl,
            delayMs: 1,
            attempts: 5,
        });
        assert.equal(calls, 3);
        assert.equal(data[0].name, "Music");
    });

    it("retries a thrown network error then succeeds", async () => {
        let calls = 0;
        const fetchImpl = async () => {
            calls += 1;
            if (calls === 1) throw new Error("Failed to fetch");
            return jsonResponse(200, { ok: true });
        };
        const data = await fetchJsonWithRetry("/libraries", {
            fetchImpl,
            delayMs: 1,
            attempts: 3,
        });
        assert.equal(calls, 2);
        assert.equal(data.ok, true);
    });

    it("does not retry 404", async () => {
        let calls = 0;
        const fetchImpl = async () => {
            calls += 1;
            return jsonResponse(404, { error: "missing" });
        };
        await assert.rejects(
            () =>
                fetchJsonWithRetry("/libraries", {
                    fetchImpl,
                    delayMs: 1,
                    attempts: 5,
                }),
            /404/,
        );
        assert.equal(calls, 1);
    });

    it("gives up after the retry window", async () => {
        let calls = 0;
        const fetchImpl = async () => {
            calls += 1;
            return jsonResponse(503, { error: "starting" });
        };
        await assert.rejects(
            () =>
                fetchJsonWithRetry("/libraries", {
                    fetchImpl,
                    delayMs: 1,
                    attempts: 3,
                }),
            /503/,
        );
        assert.equal(calls, 3);
    });
});
