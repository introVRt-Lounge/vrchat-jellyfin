const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { mkdtemp, rm } = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const {
    configureAudioJobs,
    createAudioJob,
    getAudioJob,
    startAudioJob,
    audioJobPublicView,
    loadAudioJobs,
    resetAudioJobsForTests,
} = require("../dist/audio/audioJobs");

describe("audio bake jobs", () => {
    let dir;

    before(async () => {
        dir = await mkdtemp(path.join(os.tmpdir(), "audio-jobs-"));
    });

    after(async () => {
        resetAudioJobsForTests();
        if (dir) await rm(dir, { recursive: true, force: true });
    });

    it("runs a queued job to ready and exposes a capability id", async () => {
        resetAudioJobsForTests();
        configureAudioJobs({
            storePath: path.join(dir, "jobs.json"),
            runner: async (job) => ({
                proxyId: "cap-" + job.albumId,
                filePath: "/tmp/fake.mp4",
            }),
        });
        await loadAudioJobs();
        const job = createAudioJob({ albumId: "alb1", ttlMs: 86400000 });
        assert.equal(job.status, "queued");
        startAudioJob(job.jobId);

        const deadline = Date.now() + 2000;
        let cur = getAudioJob(job.jobId);
        while (cur && cur.status !== "ready" && cur.status !== "failed" && Date.now() < deadline) {
            await new Promise((r) => setTimeout(r, 20));
            cur = getAudioJob(job.jobId);
        }
        assert.equal(cur.status, "ready");
        const view = audioJobPublicView(cur);
        assert.equal(view.proxyId, "cap-alb1");
        assert.equal(view.statusUrl, `/albums/jobs/${job.jobId}`);
        assert.equal(view.progress.percent, 100);
        assert.equal(view.progress.phase, "ready");
    });

    it("marks the job failed when the runner throws", async () => {
        resetAudioJobsForTests();
        configureAudioJobs({
            runner: async () => {
                throw new Error("ffmpeg exploded");
            },
        });
        const job = createAudioJob({ albumId: "alb2", ttlMs: 1000 });
        startAudioJob(job.jobId);
        const deadline = Date.now() + 2000;
        let cur = getAudioJob(job.jobId);
        while (cur && cur.status !== "ready" && cur.status !== "failed" && Date.now() < deadline) {
            await new Promise((r) => setTimeout(r, 20));
            cur = getAudioJob(job.jobId);
        }
        assert.equal(cur.status, "failed");
        assert.match(cur.error, /ffmpeg exploded/);
    });
});
