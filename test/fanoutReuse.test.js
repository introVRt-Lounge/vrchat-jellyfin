const { describe, it, before } = require("node:test");
const assert = require("node:assert/strict");

const {
    configureFanoutJobs,
    createFanoutJob,
    findReusableFanoutJob,
    getFanoutJob,
} = require("../dist/oci/fanoutJobs");

describe("fan-out reuse", () => {
    before(() => {
        // No storePath — avoid async persist racing after the suite tears down.
        configureFanoutJobs({
            runner: async () => {
                throw new Error("runner should not run in reuse tests");
            },
        });
    });

    it("returns newest playable/ready job for same item + mediaSource", () => {
        const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
        const itemId = `item-a-${suffix}`;
        const older = createFanoutJob({
            itemId,
            mediaSourceId: "src-1",
        });
        const newer = createFanoutJob({
            itemId,
            mediaSourceId: "src-1",
        });

        const patch = (jobId, data) => {
            const job = getFanoutJob(jobId);
            assert.ok(job);
            Object.assign(job, data, { updatedAt: new Date().toISOString() });
        };

        patch(older.jobId, {
            status: "playable",
            result: {
                delivery: "oci-hls",
                playlistUrl: "https://example.test/old.m3u8",
                prefix: "old",
            },
        });
        patch(newer.jobId, {
            status: "ready",
            result: {
                delivery: "oci-hls",
                playlistUrl: "https://example.test/new.m3u8",
                prefix: "new",
            },
        });

        const hit = findReusableFanoutJob({
            itemId,
            mediaSourceId: "src-1",
        });
        assert.ok(hit);
        assert.equal(hit.jobId, newer.jobId);
        assert.equal(hit.result.playlistUrl, "https://example.test/new.m3u8");

        assert.equal(
            findReusableFanoutJob({ itemId, mediaSourceId: "other" }),
            null,
        );
        assert.equal(findReusableFanoutJob({ itemId: "nope" }), null);
    });

    it("does not reuse a job when subtitle burn index differs", () => {
        const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
        const itemId = `item-sub-${suffix}`;
        const none = createFanoutJob({ itemId, mediaSourceId: "src-1" });
        const burned = createFanoutJob({
            itemId,
            mediaSourceId: "src-1",
            subtitleStreamIndex: 2,
        });

        const patch = (jobId, data) => {
            const job = getFanoutJob(jobId);
            assert.ok(job);
            Object.assign(job, data, { updatedAt: new Date().toISOString() });
        };

        patch(none.jobId, {
            status: "ready",
            result: {
                delivery: "oci-hls",
                playlistUrl: "https://example.test/none.m3u8",
                prefix: "none",
            },
        });
        patch(burned.jobId, {
            status: "ready",
            result: {
                delivery: "oci-hls",
                playlistUrl: "https://example.test/burn.m3u8",
                prefix: "burn",
            },
        });

        const hitNone = findReusableFanoutJob({
            itemId,
            mediaSourceId: "src-1",
        });
        assert.ok(hitNone);
        assert.equal(hitNone.jobId, none.jobId);

        const hitBurn = findReusableFanoutJob({
            itemId,
            mediaSourceId: "src-1",
            subtitleStreamIndex: 2,
        });
        assert.ok(hitBurn);
        assert.equal(hitBurn.jobId, burned.jobId);
    });
});
