const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const { findReusableBake } = require("../dist/audio/bakeReuse");

describe("findReusableBake", () => {
    it("returns the unexpired baked proxy for the same item", () => {
        const now = new Date("2026-12-14T16:00:00Z");
        const hit = findReusableBake(
            [
                {
                    id: "old",
                    itemId: "alb1",
                    createdAt: new Date("2026-12-13T16:00:00Z"),
                    ttlMs: 86400000,
                    options: { bakedFilePath: "/data/old.mp4" },
                },
                {
                    id: "live",
                    itemId: "alb1",
                    createdAt: new Date("2026-12-14T15:00:00Z"),
                    ttlMs: 86400000,
                    options: { bakedFilePath: "/data/live.mp4" },
                },
            ],
            "alb1",
            now,
        );
        assert.equal(hit.id, "live");
    });

    it("ignores expired bakes and video proxies with no file", () => {
        const now = new Date("2026-12-14T16:00:00Z");
        const hit = findReusableBake(
            [
                {
                    id: "expired",
                    itemId: "alb1",
                    createdAt: new Date("2026-12-12T16:00:00Z"),
                    ttlMs: 86400000,
                    options: { bakedFilePath: "/data/expired.mp4" },
                },
                {
                    id: "video",
                    itemId: "alb1",
                    createdAt: new Date("2026-12-14T15:00:00Z"),
                    ttlMs: 86400000,
                    options: {},
                },
            ],
            "alb1",
            now,
        );
        assert.equal(hit, null);
    });
});
