const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { mkdtemp, rm } = require("node:fs/promises");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const os = require("node:os");
const path = require("node:path");

const execFileAsync = promisify(execFile);

const {
    analyzeTrackTempo,
    bpmPrior,
    combineTempoEstimates,
    envelopeFps,
    estimateTempoFromEnvelope,
    fftRadix2,
    MAX_TEMPO_SHIFT,
    MIN_TEMPO_CONFIDENCE,
    onsetEnvelope,
    planTempoRatios,
    stripBeatmatchBakeKey,
    wantBeatmatch,
    withBeatmatchBakeKey,
} = require("../dist/audio/beatmatch");
const {
    buildCrossfadeFilter,
    crossfadeTrackWavs,
    planDjMix,
    stretchedMs,
    stripCrossfadeBakeKey,
    withCrossfadeBakeKey,
} = require("../dist/audio/crossfade");
const { stripVisualBakeKey, withVisualBakeKey } = require("../dist/audio/visualBake");
const { ffmpegBinary, ffprobeBinary } = require("../dist/audio/albumBake");

describe("beatmatch bake keys", () => {
    it("keeps a beatmatched set apart from a plain crossfade", () => {
        assert.equal(withBeatmatchBakeKey("alb1", false), "alb1");
        assert.equal(withBeatmatchBakeKey("alb1", true), "alb1:bm1");
        assert.deepEqual(stripBeatmatchBakeKey("alb1:bm1"), { bakeKey: "alb1", beatmatch: true });
        assert.deepEqual(stripBeatmatchBakeKey("alb1"), { bakeKey: "alb1", beatmatch: false });
        assert.equal(wantBeatmatch(true), true);
        assert.equal(wantBeatmatch("true"), true);
        assert.equal(wantBeatmatch(undefined), false);
        assert.equal(wantBeatmatch(1), false);
    });

    it("unwraps in the order the bake job reads it", () => {
        const key = withVisualBakeKey(withBeatmatchBakeKey(withCrossfadeBakeKey("alb1", 6), true), true);
        assert.equal(key, "alb1:xf6:bm1:viz2");
        const visual = stripVisualBakeKey(key);
        const beat = stripBeatmatchBakeKey(visual.bakeKey);
        const fade = stripCrossfadeBakeKey(beat.bakeKey);
        assert.equal(visual.visualize, true);
        assert.equal(beat.beatmatch, true);
        assert.equal(fade.crossfadeMs, 6000);
        assert.equal(fade.bakeKey, "alb1");
    });
});

describe("fftRadix2", () => {
    it("puts a pure tone in its own bin", () => {
        const n = 64;
        const bin = 7;
        const real = new Float64Array(n);
        const imag = new Float64Array(n);
        for (let i = 0; i < n; i += 1) real[i] = Math.cos((2 * Math.PI * bin * i) / n);
        fftRadix2(real, imag);
        const magnitude = (k) => Math.sqrt(real[k] * real[k] + imag[k] * imag[k]);
        assert.ok(magnitude(bin) > n / 4, `expected energy in bin ${bin}, got ${magnitude(bin)}`);
        assert.ok(magnitude(bin + 2) < 1e-6, "expected a clean neighbouring bin");
    });

    it("refuses a buffer that is not a power of two", () => {
        assert.throws(() => fftRadix2(new Float64Array(6), new Float64Array(6)), /power-of-two/);
    });
});

describe("bpmPrior", () => {
    it("favours the DJ range over its own octaves", () => {
        assert.ok(bpmPrior(125) > bpmPrior(62.5));
        assert.ok(bpmPrior(125) > bpmPrior(250));
        assert.equal(Math.round(bpmPrior(125) * 1000), 1000);
    });
});

describe("estimateTempoFromEnvelope", () => {
    const fps = envelopeFps();

    /** Impulse train at a known tempo, the shape a drum machine leaves. */
    const pulseEnvelope = (bpm, seconds) => {
        const frames = Math.round(fps * seconds);
        const period = (fps * 60) / bpm;
        const env = new Float64Array(frames);
        for (let i = 0; i < frames; i += 1) {
            const phase = i % period;
            env[i] = phase < 1 ? 1 : 0.02;
        }
        return env;
    };

    it("reads a steady pulse back as its own tempo", () => {
        for (const bpm of [90, 120, 140]) {
            const estimate = estimateTempoFromEnvelope(pulseEnvelope(bpm, 30), fps);
            assert.ok(
                Math.abs(estimate.bpm - bpm) <= 1.5,
                `expected about ${bpm} BPM, got ${estimate.bpm}`,
            );
            assert.ok(
                estimate.confidence > MIN_TEMPO_CONFIDENCE,
                `expected a confident read, got ${estimate.confidence}`,
            );
        }
    });

    it("stays unconfident on noise", () => {
        const frames = Math.round(fps * 30);
        const env = new Float64Array(frames);
        let seed = 7;
        for (let i = 0; i < frames; i += 1) {
            seed = (seed * 1103515245 + 12345) & 0x7fffffff;
            env[i] = seed / 0x7fffffff;
        }
        const estimate = estimateTempoFromEnvelope(env, fps);
        assert.ok(
            estimate.confidence < MIN_TEMPO_CONFIDENCE,
            `noise should not read as a tempo, got ${JSON.stringify(estimate)}`,
        );
    });

    it("reports nothing for an envelope too short to hold a bar", () => {
        assert.deepEqual(estimateTempoFromEnvelope(new Float64Array(8), fps), {
            bpm: null,
            confidence: 0,
        });
    });
});

describe("onsetEnvelope", () => {
    it("spikes where energy appears", () => {
        const samples = new Float32Array(11025);
        for (let i = 4000; i < 4400; i += 1) samples[i] = Math.sin((2 * Math.PI * 900 * i) / 11025);
        const env = onsetEnvelope(samples);
        assert.ok(env.length > 10);
        let peakIndex = 0;
        for (let i = 1; i < env.length; i += 1) if (env[i] > env[peakIndex]) peakIndex = i;
        const peakSample = peakIndex * 128;
        assert.ok(
            Math.abs(peakSample - 4000) < 600,
            `expected the flux peak at the burst, got sample ${peakSample}`,
        );
    });
});

describe("combineTempoEstimates", () => {
    it("keeps the tempo most windows agree on", () => {
        const combined = combineTempoEstimates([
            { bpm: 178, confidence: 0.42 },
            { bpm: 87.8, confidence: 0.41 },
            { bpm: 87.8, confidence: 0.49 },
        ]);
        assert.equal(combined.bpm, 87.8);
        // Two of three windows agreed, so confidence is docked by a third.
        assert.ok(combined.confidence > 0.25 && combined.confidence < 0.35, `got ${combined.confidence}`);
    });

    it("keeps full confidence when every window agrees", () => {
        const combined = combineTempoEstimates([
            { bpm: 120, confidence: 0.6 },
            { bpm: 121, confidence: 0.6 },
            { bpm: 120, confidence: 0.6 },
        ]);
        assert.equal(combined.bpm, 120);
        assert.equal(combined.confidence, 0.6);
    });

    it("reports nothing when no window found a tempo", () => {
        assert.deepEqual(
            combineTempoEstimates([
                { bpm: null, confidence: 0 },
                { bpm: null, confidence: 0 },
            ]),
            { bpm: null, confidence: 0 },
        );
    });
});

describe("planTempoRatios", () => {
    const confident = (bpm) => ({ bpm, confidence: 0.5 });

    it("leaves the first track alone and matches the rest to it", () => {
        const plan = planTempoRatios([confident(128), confident(124)]);
        assert.equal(plan[0].ratio, 1);
        assert.equal(plan[0].effectiveBpm, 128);
        assert.equal(plan[1].ratio, Math.round((128 / 124) * 10000) / 10000);
        assert.equal(plan[1].effectiveBpm, 128);
    });

    it("treats half and double time as already matched", () => {
        const plan = planTempoRatios([confident(170), confident(85)]);
        assert.equal(plan[1].ratio, 1);
        assert.equal(plan[1].effectiveBpm, 85);
    });

    it("refuses a stretch past the limit", () => {
        const plan = planTempoRatios([confident(120), confident(150)]);
        assert.equal(plan[1].ratio, 1);
        assert.ok(MAX_TEMPO_SHIFT < Math.abs(120 / 150 - 1));
    });

    it("ignores a tempo it could not read", () => {
        const plan = planTempoRatios([confident(128), { bpm: 124, confidence: 0.01 }, confident(126)]);
        assert.equal(plan[1].ratio, 1);
        // The unread track does not move the target, so the next one still matches 128.
        assert.equal(plan[2].ratio, Math.round((128 / 126) * 10000) / 10000);
    });

    it("lets the set tempo drift rather than stacking one big stretch", () => {
        const plan = planTempoRatios([confident(128), confident(120), confident(112)]);
        assert.equal(plan[1].effectiveBpm, Math.round(120 * plan[1].ratio * 10) / 10);
        assert.ok(plan[1].ratio <= 1 + MAX_TEMPO_SHIFT);
        assert.ok(plan[2].ratio <= 1 + MAX_TEMPO_SHIFT);
        assert.ok(plan[2].effectiveBpm < plan[1].effectiveBpm, "the set should ease downward");
    });

    it("starts from the first track it can actually read", () => {
        const plan = planTempoRatios([{ bpm: null, confidence: 0 }, confident(124), confident(126)]);
        assert.deepEqual(plan[0], { ratio: 1, effectiveBpm: null });
        assert.equal(plan[1].effectiveBpm, 124);
    });
});

describe("tempo in the mix plan", () => {
    it("shortens the set by the stretch", () => {
        const plan = planDjMix({
            tracks: [
                { durationMs: 200000 },
                { durationMs: 200000, tempoRatio: 1.05 },
            ],
            requestedOverlapMs: 6000,
        });
        assert.equal(stretchedMs(plan.inputs[1]), Math.round(200000 / 1.05));
        assert.equal(plan.totalMs, 200000 + Math.round(200000 / 1.05) - 6000);
        assert.equal(
            plan.stillDurationsMs.reduce((a, b) => a + b, 0),
            plan.totalMs,
        );
    });

    it("only stretches the tracks that need it", () => {
        const plan = planDjMix({
            tracks: [{ durationMs: 200000 }, { durationMs: 200000, tempoRatio: 1.032 }],
            requestedOverlapMs: 6000,
        });
        const filter = buildCrossfadeFilter(plan.inputs, plan.overlapsMs);
        assert.ok(filter.startsWith("[0:a]volume=0dB[g0];"));
        assert.ok(filter.includes("[1:a]volume=0dB,atempo=1.032[g1]"));
    });
});

describe("analyzeTrackTempo", () => {
    let dir;

    before(async () => {
        dir = await mkdtemp(path.join(os.tmpdir(), "beatmatch-"));
    });

    after(async () => {
        if (dir) await rm(dir, { recursive: true, force: true });
    });

    /** Decaying 900 Hz click once per beat - a drum machine with no music on top. */
    const clickTrack = async (bpm, seconds, file) => {
        const period = 60 / bpm;
        await execFileAsync(ffmpegBinary(), [
            "-y",
            "-f",
            "lavfi",
            "-i",
            `aevalsrc='sin(2*PI*900*t)*exp(-26*mod(t,${period}))':d=${seconds}:s=22050`,
            "-ac",
            "2",
            "-ar",
            "44100",
            "-c:a",
            "pcm_s16le",
            file,
        ]);
        return file;
    };

    const probeDurationSec = async (file) => {
        const probed = await execFileAsync(ffprobeBinary(), [
            "-v", "error", "-show_entries", "format=duration",
            "-of", "default=noprint_wrappers=1:nokey=1", file,
        ]);
        return Number(String(probed.stdout || "").trim());
    };

    it("reads a click track back as its own tempo", async () => {
        const file = await clickTrack(120, 30, path.join(dir, "click120.wav"));
        const estimate = await analyzeTrackTempo(file, 30000);
        assert.ok(
            Math.abs(estimate.bpm - 120) < 2,
            `expected about 120 BPM, got ${estimate.bpm}`,
        );
        assert.ok(estimate.confidence > MIN_TEMPO_CONFIDENCE, `got ${estimate.confidence}`);
    });

    it("matches a mismatched pair and renders the planned length", async () => {
        const slow = await clickTrack(100, 30, path.join(dir, "click100.wav"));
        const fast = await clickTrack(105, 30, path.join(dir, "click105.wav"));
        const tempos = [await analyzeTrackTempo(slow, 30000), await analyzeTrackTempo(fast, 30000)];
        const matches = planTempoRatios(tempos);

        assert.equal(matches[0].ratio, 1);
        // Incoming track is pulled down onto the outgoing tempo, within 8%.
        assert.ok(
            matches[1].ratio < 1 && matches[1].ratio > 1 - MAX_TEMPO_SHIFT,
            `expected a small slow-down, got ${matches[1].ratio} from ${JSON.stringify(tempos)}`,
        );
        assert.ok(
            Math.abs(matches[1].effectiveBpm - matches[0].effectiveBpm) < 2,
            `tempos should meet: ${JSON.stringify(matches)}`,
        );

        const plan = planDjMix({
            tracks: [
                { durationMs: 30000, tempoRatio: matches[0].ratio },
                { durationMs: 30000, tempoRatio: matches[1].ratio },
            ],
            requestedOverlapMs: 4000,
        });
        const out = path.join(dir, "matched.wav");
        await crossfadeTrackWavs({ trackPaths: [slow, fast], plan, outputPath: out });
        const duration = await probeDurationSec(out);
        assert.ok(
            Math.abs(duration - plan.totalMs / 1000) < 0.2,
            `rendered ${duration}s against a planned ${plan.totalMs / 1000}s`,
        );
    });
});
