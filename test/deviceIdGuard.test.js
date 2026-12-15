const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const {
    assertSafeJellyfinDeviceId,
    resolveJellyfinDeviceId,
} = require("../dist/jellyfin/deviceId.js");

describe("assertSafeJellyfinDeviceId", () => {
    it("allows the production device id inside the container", () => {
        assert.doesNotThrow(() =>
            assertSafeJellyfinDeviceId("jellyfin-vrchat", {}, true),
        );
    });

    it("refuses a host process that would log out production", () => {
        assert.throws(
            () => assertSafeJellyfinDeviceId(resolveJellyfinDeviceId({}), {}, false),
            /jellyfin-vrchat/,
        );
        assert.throws(
            () =>
                assertSafeJellyfinDeviceId(
                    "jellyfin-vrchat",
                    { JELLYFIN_DEVICE_ID: "jellyfin-vrchat" },
                    false,
                ),
            /jellyfin-vrchat/,
        );
    });

    it("allows a distinct host device id", () => {
        assert.doesNotThrow(() =>
            assertSafeJellyfinDeviceId("jellyfin-vrchat-listen-retry", {}, false),
        );
    });

    it("allows an explicit host override", () => {
        assert.doesNotThrow(() =>
            assertSafeJellyfinDeviceId(
                "jellyfin-vrchat",
                { JELLYFIN_ALLOW_PROD_DEVICE: "1" },
                false,
            ),
        );
    });
});
