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
    setAudioJobTracks,
    setAudioJobWarning,
    updateAudioJobProgress,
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

    it("carries a warning through to the client without failing the bake", async () => {
        // A dead visual baker costs you the visuals, not the two hour render.
        // The operator asked for something they did not get, so the finished
        // job has to say which thing - as a warning, not as an error.
        resetAudioJobsForTests();
        configureAudioJobs({
            storePath: path.join(dir, "jobs-warning.json"),
            runner: async (job) => {
                await setAudioJobWarning(job.jobId, "Visuals were skipped - no visual baker answered.");
                return { proxyId: "cap-" + job.albumId, filePath: "/tmp/fake.mp4" };
            },
        });
        await loadAudioJobs();
        const job = createAudioJob({ albumId: "alb-warn", ttlMs: 86400000 });
        startAudioJob(job.jobId);

        const deadline = Date.now() + 2000;
        let view;
        while (Date.now() < deadline) {
            view = audioJobPublicView(getAudioJob(job.jobId));
            if (view.status === "ready" || view.status === "failed") break;
            await new Promise((r) => setTimeout(r, 20));
        }
        assert.equal(view.status, "ready", "a skipped extra must not fail the bake");
        assert.equal(view.error, undefined, "it is not an error");
        assert.match(view.warning, /Visuals were skipped/);
        assert.equal(view.proxyId, "cap-alb-warn", "the stream is still minted");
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

    it("marks leftover join tracks done when the bake becomes ready", async () => {
        resetAudioJobsForTests();
        configureAudioJobs({
            runner: async (job) => {
                await setAudioJobTracks(job.jobId, [
                    { itemId: "t1", name: "One", artist: "A", stage: "done", percent: 100 },
                    { itemId: "t2", name: "Two", artist: "A", stage: "joining", percent: 94 },
                    { itemId: "t3", name: "Skip", artist: "A", stage: "skipped", percent: 100 },
                ]);
                await updateAudioJobProgress(job.jobId, {
                    phase: "join",
                    percent: 97,
                    label: "Joining track 2 of 2: Two · 94%",
                });
                return { proxyId: "cap-ready-tracks", filePath: "/tmp/fake.mp4" };
            },
        });
        const job = createAudioJob({ albumId: "alb-ready-tracks", ttlMs: 1000 });
        startAudioJob(job.jobId);
        const deadline = Date.now() + 2000;
        let cur = getAudioJob(job.jobId);
        while (cur && cur.status !== "ready" && cur.status !== "failed" && Date.now() < deadline) {
            await new Promise((r) => setTimeout(r, 20));
            cur = getAudioJob(job.jobId);
        }
        assert.equal(cur.status, "ready");
        const stages = (cur.tracks || []).map((t) => t.stage);
        assert.deepEqual(stages, ["done", "done", "skipped"]);
        assert.equal(cur.tracks[1].percent, 100);
    });

    it("ignores late join progress after the job is ready", async () => {
        resetAudioJobsForTests();
        configureAudioJobs({
            runner: async () => ({ proxyId: "cap-late", filePath: "/tmp/fake.mp4" }),
        });
        const job = createAudioJob({ albumId: "alb-late", ttlMs: 1000 });
        startAudioJob(job.jobId);
        const deadline = Date.now() + 2000;
        let cur = getAudioJob(job.jobId);
        while (cur && cur.status !== "ready" && cur.status !== "failed" && Date.now() < deadline) {
            await new Promise((r) => setTimeout(r, 20));
            cur = getAudioJob(job.jobId);
        }
        assert.equal(cur.status, "ready");
        await updateAudioJobProgress(job.jobId, {
            phase: "join",
            percent: 88,
            label: "Joining track 1 of 1: Late · 88%",
        }, [
            { itemId: "t1", name: "Late", artist: "A", stage: "joining", percent: 88 },
        ]);
        cur = getAudioJob(job.jobId);
        assert.equal(cur.status, "ready");
        assert.equal(cur.progress.phase, "ready");
        assert.equal(cur.progress.percent, 100);
        assert.equal((cur.tracks || [])[0]?.stage === "joining", false);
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
