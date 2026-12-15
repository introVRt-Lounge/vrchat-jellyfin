const { describe, it, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");

const {
    identityFromAccessJwt,
    decodeAccessJwtPayload,
    identityFromRequest,
    identityFromAccessIdentity,
    configureAccessIdentity,
    resetAccessIdentityForTests,
    accessTokenFromRequest,
} = require("../dist/request/accessIdentity");
const { mountAlbumRequestRoutes } = require("../dist/request/albumRoutes");

function fakeJwt(payload) {
    const header = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
    const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
    return `${header}.${body}.sig`;
}

function requestLike({ header, cookie } = {}) {
    return {
        header(name) {
            const key = String(name || "").toLowerCase();
            if (key === "cf-access-jwt-assertion") return header;
            if (key === "cookie") return cookie;
            return undefined;
        },
    };
}

describe("Access Discord identity", () => {
    beforeEach(() => {
        resetAccessIdentityForTests();
    });

    afterEach(() => {
        resetAccessIdentityForTests();
    });

    it("reads custom.id snowflake", () => {
        const token = fakeJwt({
            email: "host@example.com",
            exp: Math.floor(Date.now() / 1000) + 3600,
            custom: { id: "123456789012345678" },
        });
        const id = identityFromAccessJwt(token);
        assert.equal(id?.discordUserId, "123456789012345678");
        assert.equal(id?.email, "host@example.com");
    });

    it("rejects expired tokens", () => {
        const token = fakeJwt({
            exp: Math.floor(Date.now() / 1000) - 10,
            custom: { id: "123456789012345678" },
        });
        assert.equal(identityFromAccessJwt(token), null);
    });

    it("rejects non-snowflake ids", () => {
        const token = fakeJwt({
            exp: Math.floor(Date.now() / 1000) + 3600,
            custom: { id: "not-a-discord-id" },
        });
        assert.equal(identityFromAccessJwt(token), null);
    });

    it("decodes payload segment", () => {
        const token = fakeJwt({ hello: "world" });
        assert.deepEqual(decodeAccessJwtPayload(token), { hello: "world" });
    });

    it("reads the Access token from CF_Authorization when the assertion header is absent", () => {
        const token = fakeJwt({
            exp: Math.floor(Date.now() / 1000) + 3600,
            custom: { id: "123456789012345678" },
        });
        const req = requestLike({ cookie: `other=1; CF_Authorization=${token}` });
        assert.equal(accessTokenFromRequest(req), token);
    });

    it("identifies a signed-in Discord user from the Access cookie alone", async () => {
        const token = fakeJwt({
            email: "host@example.com",
            exp: Math.floor(Date.now() / 1000) + 3600,
            custom: { id: "123456789012345678" },
        });
        const id = await identityFromRequest(requestLike({ cookie: `CF_Authorization=${token}` }));
        assert.equal(id?.discordUserId, "123456789012345678");
    });

    it("loads Discord id from get-identity when JWT custom claims were trimmed", async () => {
        const token = fakeJwt({
            email: "host@example.com",
            exp: Math.floor(Date.now() / 1000) + 3600,
            sub: "7335d417-61da-459d-899c-0a01c76a2f94",
            custom: { guilds: Array.from({ length: 80 }, (_, i) => String(100000000000000000n + BigInt(i))) },
        });
        let fetched = 0;
        configureAccessIdentity({
            fetchIdentity: async (got) => {
                fetched += 1;
                assert.equal(got, token);
                return {
                    email: "host@example.com",
                    oidc_fields: { id: "123456789012345678", username: "lounge" },
                };
            },
        });
        const id = await identityFromRequest(requestLike({ header: token }));
        assert.equal(id?.discordUserId, "123456789012345678");
        assert.equal(fetched, 1);
    });

    it("loads Discord id from get-identity when only a trimmed cookie token is present", async () => {
        const token = fakeJwt({
            exp: Math.floor(Date.now() / 1000) + 3600,
            custom: { guilds: ["1103814778616557638"] },
        });
        configureAccessIdentity({
            fetchIdentity: async () => ({
                custom: { id: "123456789012345678" },
            }),
        });
        const id = await identityFromRequest(requestLike({ cookie: `CF_Authorization=${token}` }));
        assert.equal(id?.discordUserId, "123456789012345678");
    });

    it("does not cache a failed get-identity lookup", async () => {
        const token = fakeJwt({
            exp: Math.floor(Date.now() / 1000) + 3600,
            custom: { guilds: ["1"] },
        });
        let fetched = 0;
        configureAccessIdentity({
            fetchIdentity: async () => {
                fetched += 1;
                if (fetched === 1) return { email: "host@example.com" };
                return { oidc_fields: { id: "123456789012345678" } };
            },
        });
        const first = await identityFromRequest(requestLike({ header: token }));
        const second = await identityFromRequest(requestLike({ header: token }));
        assert.equal(first, null);
        assert.equal(second?.discordUserId, "123456789012345678");
        assert.equal(fetched, 2);
    });

    it("reads Discord id from get-identity custom claims", () => {
        const id = identityFromAccessIdentity({
            email: "host@example.com",
            custom: { id: "123456789012345678" },
        });
        assert.equal(id?.discordUserId, "123456789012345678");
    });

    it("does not treat a get-identity Access user id as a Discord snowflake", () => {
        const id = identityFromAccessIdentity({
            id: "P51Tuu01fWHMBjIBvrCK1lK-eUDWs2aQMv03WDqT5oY",
            email: "host@example.com",
        });
        assert.equal(id, null);
    });
});

describe("album lookup identity", () => {
    beforeEach(() => {
        resetAccessIdentityForTests();
    });

    afterEach(() => {
        resetAccessIdentityForTests();
    });

    it("accepts a cookie-only Access session on lookup", async () => {
        const token = fakeJwt({
            exp: Math.floor(Date.now() / 1000) + 3600,
            custom: { id: "123456789012345678" },
        });
        const app = express();
        mountAlbumRequestRoutes(app, {
            enabled: true,
            lidarr: {
                lookup: async () => [],
            },
            store: null,
            webhookUrl: null,
        });
        const server = http.createServer(app);
        await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
        const { port } = server.address();
        try {
            const res = await fetch(`http://127.0.0.1:${port}/api/album-requests/lookup?q=enigma`, {
                headers: { cookie: `CF_Authorization=${token}` },
            });
            assert.equal(res.status, 200);
            const body = await res.json();
            assert.deepEqual(body.results, []);
        } finally {
            await new Promise((resolve) => server.close(resolve));
        }
    });
});
