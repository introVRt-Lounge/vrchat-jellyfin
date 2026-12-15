const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const axios = require("axios");

const {
    attachAxiosAuthRetry,
    isUnauthorizedError,
    withJellyfinAuthRetry,
} = require("../dist/jellyfin/authRetry.js");

function unauthorizedError() {
    const error = new Error("Request failed with status code 401");
    error.response = { status: 401 };
    error.isAxiosError = true;
    return error;
}

describe("withJellyfinAuthRetry", () => {
    it("retries once after a 401 when re-authentication succeeds", async () => {
        let calls = 0;
        let reauths = 0;
        const value = await withJellyfinAuthRetry(
            async () => {
                calls += 1;
                if (calls === 1) throw unauthorizedError();
                return "ok";
            },
            async () => {
                reauths += 1;
                return true;
            },
        );
        assert.equal(value, "ok");
        assert.equal(calls, 2);
        assert.equal(reauths, 1);
    });

    it("does not re-authenticate on a 500", async () => {
        let reauths = 0;
        await assert.rejects(
            () =>
                withJellyfinAuthRetry(
                    async () => {
                        const error = new Error("boom");
                        error.response = { status: 500 };
                        throw error;
                    },
                    async () => {
                        reauths += 1;
                        return true;
                    },
                ),
            /boom/,
        );
        assert.equal(reauths, 0);
    });

    it("throws the second 401 when re-authentication cannot recover the session", async () => {
        let calls = 0;
        await assert.rejects(
            () =>
                withJellyfinAuthRetry(
                    async () => {
                        calls += 1;
                        throw unauthorizedError();
                    },
                    async () => true,
                ),
            /401/,
        );
        assert.equal(calls, 2);
    });
});

describe("isUnauthorizedError", () => {
    it("detects axios and fetch-style 401s", () => {
        assert.equal(isUnauthorizedError(unauthorizedError()), true);
        assert.equal(isUnauthorizedError({ status: 401 }), true);
        assert.equal(isUnauthorizedError({ status: 500 }), false);
    });
});

describe("attachAxiosAuthRetry", () => {
    it("re-authenticates and retries a 401 catalog call on the same axios instance", async () => {
        const instance = axios.create();
        let hits = 0;
        let reauths = 0;
        let token = "stale-token";
        instance.defaults.adapter = async (config) => {
            hits += 1;
            const auth = String(config.headers?.Authorization || "");
            if (hits === 1) {
                const error = unauthorizedError();
                error.config = config;
                throw error;
            }
            assert.match(auth, /fresh-token/);
            return {
                data: { ok: true },
                status: 200,
                statusText: "OK",
                headers: {},
                config,
            };
        };
        attachAxiosAuthRetry(
            instance,
            async () => {
                reauths += 1;
                token = "fresh-token";
                return true;
            },
            () => `MediaBrowser Token="${token}"`,
        );
        const response = await instance.get("http://jellyfin.test/Users/u/Views");
        assert.equal(response.status, 200);
        assert.equal(hits, 2);
        assert.equal(reauths, 1);
    });

    it("does not retry AuthenticateByName 401s", async () => {
        const instance = axios.create();
        let reauths = 0;
        instance.defaults.adapter = async (config) => {
            const error = unauthorizedError();
            error.config = config;
            throw error;
        };
        attachAxiosAuthRetry(instance, async () => {
            reauths += 1;
            return true;
        });
        await assert.rejects(
            () => instance.post("http://jellyfin.test/Users/AuthenticateByName"),
            /401/,
        );
        assert.equal(reauths, 0);
    });
});
