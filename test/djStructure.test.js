const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { mkdtemp, rm } = require("node:fs/promises");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const os = require("node:os");
const path = require("node:path");

const execFileAsync = promisify(execFile);

const {
    aggregateRms,
    aggregateSum,
    analyzeStructureFromSamples,
    beatSalience,
    chooseCuePoints,
    extractFeatures,
    footeNovelty,
    isSalientRun,
    PERIOD_BEATS,
    periodPhase,
    planContinuousSet,
    STRUCTURE_RATE,
    stripContinuousBakeKey,
    structureFps,
    TRANSITION_BEATS,
    trackBeats,
    wantContinuousMix,
    withContinuousBakeKey,
} = require("../dist/audio/djStructure");
const { composeBakeKey } = require("../dist/audio/bakeReuse");
const { stripBeatmatchBakeKey } = require("../dist/audio/beatmatch");
const { stripCrossfadeBakeKey, planDjMix, stretchedMs } = require("../dist/audio/crossfade");
const { stripVisualBakeKey } = require("../dist/audio/visualBake");
const { ffmpegBinary } = require("../dist/audio/albumBake");

describe("continuous mix bake keys", () => {
    it("keeps a continuous mix apart from a plain beatmatched set", () => {
        assert.equal(withContinuousBakeKey("alb1", false), "alb1");
        assert.equal(withContinuousBakeKey("alb1", true), "alb1:cm1");
        assert.deepEqual(stripContinuousBakeKey("alb1:cm1"), { bakeKey: "alb1", continuous: true });
        assert.deepEqual(stripContinuousBakeKey("alb1"), { bakeKey: "alb1", continuous: false });
        assert.equal(wantContinuousMix(true), true);
        assert.equal(wantContinuousMix("true"), true);
        assert.equal(wantContinuousMix(undefined), false);
    });

    it("composes under the visual suffix and unwraps in job order", () => {
        const key = composeBakeKey("alb1", {
            visualize: true,
            crossfadeSeconds: 6,
            beatmatch: true,
            continuous: true,
        });
        assert.equal(key, "alb1:xf6:bm1:cm1:viz2");
        const visual = stripVisualBakeKey(key);
        const continuous = stripContinuousBakeKey(visual.bakeKey);
        const beat = stripBeatmatchBakeKey(continuous.bakeKey);
        const fade = stripCrossfadeBakeKey(beat.bakeKey);
        assert.equal(visual.visualize, true);
        assert.equal(continuous.continuous, true);
        assert.equal(beat.beatmatch, true);
        assert.equal(fade.crossfadeMs, 6000);
        assert.equal(fade.bakeKey, "alb1");
    });

    it("implies the overlap and the tempo pass it needs", () => {
        // Continuous alone still has to produce a crossfade and a beat grid.
        assert.equal(composeBakeKey("alb1", { continuous: true }), "alb1:xf6:bm1:cm1");
        // And it cannot ride on a hard-cut bake.
        assert.equal(composeBakeKey("alb1", { continuous: true, crossfadeSeconds: 0 }), "alb1:xf6:bm1:cm1");
    });
});

describe("beat aggregation", () => {
    it("sums sparse features and RMS-averages dense ones per beat", () => {
        const feature = Float64Array.from([1, 0, 0, 2, 3, 0, 0, 1]);
        const beats = [0, 4, 8];
        assert.deepEqual([...aggregateSum(feature, beats)], [3, 4]);
        const dense = Float64Array.from([2, 2, 2, 2, 4, 4, 4, 4]);
        assert.deepEqual([...aggregateRms(dense, beats)], [2, 4]);
    });
});

describe("trackBeats", () => {
    const fps = structureFps();

    it("locks onto a pulse train at the known period", () => {
        const bpm = 128;
        const period = (fps * 60) / bpm;
        const frames = Math.round(fps * 40);
        const onset = new Float64Array(frames);
        for (let i = 0; i < frames; i += 1) onset[i] = (i % period < 1 ? 1 : 0.02);
        const beats = trackBeats(onset, period);
        assert.ok(beats.length > 60, `expected a full grid, got ${beats.length}`);
        const spans = [];
        for (let i = 1; i < beats.length; i += 1) spans.push(beats[i] - beats[i - 1]);
        const mean = spans.reduce((a, b) => a + b, 0) / spans.length;
        assert.ok(Math.abs(mean - period) < 1, `expected ~${period} frames per beat, got ${mean}`);
    });

    it("follows a tempo that drifts, where a fixed grid would slide off", () => {
        const startPeriod = (fps * 60) / 128;
        const frames = Math.round(fps * 60);
        const onset = new Float64Array(frames);
        let next = 0;
        let period = startPeriod;
        const placed = [];
        while (next < frames - 1) {
            onset[Math.round(next)] = 1;
            placed.push(Math.round(next));
            period *= 1.0004; // slows by about 2.5% across the minute
            next += period;
        }
        const beats = trackBeats(onset, startPeriod);
        const hits = beats.filter((b) => placed.some((p) => Math.abs(p - b) <= 1)).length;
        assert.ok(
            hits / beats.length > 0.9,
            `expected the grid to follow the drift, matched ${hits} of ${beats.length}`,
        );
    });

    it("returns nothing for silence", () => {
        assert.deepEqual(trackBeats(new Float64Array(1000), 20), []);
    });
});

describe("footeNovelty", () => {
    it("peaks where one section becomes another", () => {
        const beats = 96;
        const boundary = 48;
        const vectors = [];
        for (let i = 0; i < beats; i += 1) {
            const v = new Float64Array(4);
            if (i < boundary) { v[0] = 1; v[1] = 0.2; } else { v[2] = 1; v[3] = 0.2; }
            vectors.push(v);
        }
        const novelty = footeNovelty(vectors, 16);
        let peak = 0;
        for (let i = 1; i < novelty.length; i += 1) if (novelty[i] > novelty[peak]) peak = i;
        assert.ok(Math.abs(peak - boundary) <= 2, `expected a peak at beat ${boundary}, got ${peak}`);
    });

    it("stays flat inside one unchanging section", () => {
        const vectors = [];
        for (let i = 0; i < 96; i += 1) vectors.push(Float64Array.from([1, 0.5, 0.25, 0]));
        const novelty = footeNovelty(vectors, 16);
        assert.ok(Math.max(...novelty) < 1e-6, "an unchanging section should have no boundary");
    });
});

describe("periodPhase", () => {
    it("aligns the 4-bar grid with where the sections start", () => {
        const novelty = new Float64Array(160);
        for (let i = 5; i < novelty.length; i += PERIOD_BEATS) novelty[i] = 1;
        assert.equal(periodPhase(novelty), 5);
    });
});

describe("salience", () => {
    /** Intro: drums, no tune. Core: everything. Breakdown: tune, no drums. */
    const build = () => {
        const beats = 160;
        const energy = new Float64Array(beats);
        const drums = new Float64Array(beats);
        const harmonic = new Float64Array(beats);
        for (let i = 0; i < beats; i += 1) {
            const intro = i < 32;
            const breakdown = i >= 96 && i < 128;
            const outro = i >= 144;
            energy[i] = outro ? 0.2 : breakdown ? 0.5 : 1;
            drums[i] = breakdown || outro ? 0.05 : 1;
            harmonic[i] = intro ? 0.1 : outro ? 0.2 : 1;
        }
        return beatSalience(energy, drums, harmonic);
    };

    it("rejects a drums-only intro and a tune-only breakdown", () => {
        const salience = build();
        assert.equal(isSalientRun(salience, 0, 32), false, "intro has no tune");
        assert.equal(isSalientRun(salience, 32, 32), true, "core stands on its own");
        assert.equal(isSalientRun(salience, 96, 32), false, "breakdown has no drums");
        assert.equal(isSalientRun(salience, 144, 16), false, "outro is quiet");
    });

    it("refuses a run that would read past the end", () => {
        assert.equal(isSalientRun(build(), 150, 32), false);
    });
});

describe("chooseCuePoints", () => {
    /** 160 beats at 120 BPM: intro 0-31, core 32-95, breakdown 96-127, core 128-143, outro 144+. */
    const structure = () => {
        const beats = 160;
        const beatMs = [];
        for (let i = 0; i < beats; i += 1) beatMs.push(i * 500);
        const energy = new Float64Array(beats);
        const drums = new Float64Array(beats);
        const harmonic = new Float64Array(beats);
        for (let i = 0; i < beats; i += 1) {
            const intro = i < 32;
            const breakdown = i >= 96 && i < 128;
            const outro = i >= 144;
            energy[i] = outro ? 0.2 : breakdown ? 0.5 : 1;
            drums[i] = breakdown || outro ? 0.05 : 1;
            harmonic[i] = intro ? 0.1 : outro ? 0.2 : 1;
        }
        return {
            beatMs,
            phase: 0,
            novelty: new Float64Array(beats),
            salience: beatSalience(energy, drums, harmonic),
            griddedBpm: 120,
        };
    };

    it("enters one phrase before the first section that stands alone", () => {
        const cue = chooseCuePoints(structure(), { transitionBeats: 32 });
        assert.equal(cue.dropBeat, 32, "the core starts at beat 32");
        assert.equal(cue.cueInBeat, 0, "entry is a phrase earlier, clamped to the start");
        assert.equal(cue.found, true);
    });

    it("leaves before the outro, with a phrase of core still behind it", () => {
        const cue = chooseCuePoints(structure(), { transitionBeats: 32 });
        assert.ok(cue.cueOutBeat < 144, `cue-out should precede the outro, got ${cue.cueOutBeat}`);
        assert.equal(cue.cueOutBeat % PERIOD_BEATS, 0, "cue-out sits on the 4-bar grid");
        assert.equal(cue.cueOutMs, cue.cueOutBeat * 500);
    });

    it("keeps the intro on the first track and the outro on the last", () => {
        const first = chooseCuePoints(structure(), { transitionBeats: 32, keepIntro: true });
        assert.equal(first.cueInBeat, 0);
        assert.equal(first.dropBeat, 0);
        const last = chooseCuePoints(structure(), { transitionBeats: 32, keepOutro: true });
        assert.ok(last.cueOutBeat >= 128 - 32, "a kept outro does not force an early exit");
    });
});

describe("planContinuousSet", () => {
    const structure = (beats, msPerBeat) => {
        const beatMs = [];
        for (let i = 0; i < beats; i += 1) beatMs.push(i * msPerBeat);
        const energy = new Float64Array(beats).fill(1);
        const drums = new Float64Array(beats).fill(1);
        const harmonic = new Float64Array(beats).fill(1);
        for (let i = 0; i < 32; i += 1) harmonic[i] = 0.1;
        for (let i = beats - 32; i < beats; i += 1) { energy[i] = 0.2; drums[i] = 0.05; }
        return {
            beatMs,
            phase: 0,
            novelty: new Float64Array(beats),
            salience: beatSalience(energy, drums, harmonic),
            griddedBpm: 60000 / msPerBeat,
        };
    };

    it("cuts the middle tracks and keeps the ends of the set", () => {
        const tracks = [0, 1, 2].map(() => ({ durationMs: 160 * 500, structure: structure(160, 500) }));
        const plan = planContinuousSet(tracks);
        assert.equal(plan.tracks.length, 3);
        assert.equal(plan.overlapsMs.length, 2);
        // First track opens from its own start.
        assert.equal(plan.tracks[0].detail.cueInBeat, 0);
        // Middle track enters a phrase before its core and leaves before its outro.
        assert.ok(plan.tracks[1].cue.cueInMs >= 0);
        assert.ok(plan.tracks[1].detail.cueOutBeat < 160 - 32);
        // Last track plays out to the end.
        assert.equal(plan.tracks[2].cue.playMs, 160 * 500 - plan.tracks[2].cue.cueInMs);
        for (const overlap of plan.overlapsMs) {
            assert.ok(overlap > 0, "each join gets a phrase-length transition");
        }
    });

    it("reports the transition in output time once a track is stretched", () => {
        const plan = planContinuousSet([
            { durationMs: 160 * 500, structure: structure(160, 500), tempoRatio: 1.05 },
            { durationMs: 160 * 500, structure: structure(160, 500) },
        ]);
        // 32 beats of 500 ms, played 5% faster.
        assert.equal(plan.overlapsMs[0], Math.round((32 * 500) / 1.05));
    });

    it("falls back when a track has no usable structure", () => {
        const plan = planContinuousSet([
            { durationMs: 200000, structure: null },
            { durationMs: 200000, structure: structure(160, 500) },
        ]);
        assert.equal(plan.tracks[0].cue, null);
        assert.equal(plan.overlapsMs[0], null);
    });
});

describe("cue points in the mix plan", () => {
    it("enters at the cue point and leaves after the transition", () => {
        const plan = planDjMix({
            tracks: [
                { durationMs: 400000, cueInMs: 60000, playMs: 250000 },
                { durationMs: 400000, cueInMs: 30000, playMs: 300000 },
            ],
            requestedOverlapMs: 6000,
            overlapsMs: [14000],
        });
        assert.equal(plan.inputs[0].startMs, 60000);
        assert.equal(plan.inputs[0].durationMs, 250000);
        assert.equal(plan.inputs[1].startMs, 30000);
        assert.deepEqual(plan.overlapsMs, [14000]);
        assert.equal(plan.totalMs, 250000 + 300000 - 14000);
    });

    it("never lets a supplied overlap swallow the shorter neighbour", () => {
        const plan = planDjMix({
            tracks: [
                { durationMs: 400000, cueInMs: 0, playMs: 20000 },
                { durationMs: 400000, cueInMs: 0, playMs: 300000 },
            ],
            requestedOverlapMs: 6000,
            overlapsMs: [60000],
        });
        assert.equal(plan.overlapsMs[0], 9000, "clamped to 45% of the 20 s side");
    });

    it("ignores cue points that would leave a stub", () => {
        const plan = planDjMix({
            tracks: [
                { durationMs: 400000, cueInMs: 60000, playMs: 400 },
                { durationMs: 400000 },
            ],
            requestedOverlapMs: 6000,
        });
        assert.equal(plan.inputs[0].startMs, 0);
        assert.equal(stretchedMs(plan.inputs[0]), 400000);
    });
});

describe("analyzeStructureFromSamples", () => {
    let dir;

    before(async () => {
        dir = await mkdtemp(path.join(os.tmpdir(), "dj-structure-"));
    });

    after(async () => {
        if (dir) await rm(dir, { recursive: true, force: true });
    });

    it("reads a real beat grid off decoded audio", async () => {
        const bpm = 125;
        const period = 60 / bpm;
        const file = path.join(dir, "click.wav");
        await execFileAsync(ffmpegBinary(), [
            "-y", "-f", "lavfi", "-i",
            `aevalsrc='sin(2*PI*120*t)*exp(-18*mod(t,${period}))+0.3*sin(2*PI*2500*t)*exp(-40*mod(t,${period / 2}))':d=40:s=${STRUCTURE_RATE}`,
            "-ac", "1", "-ar", String(STRUCTURE_RATE), "-c:a", "pcm_f32le", file,
        ]);
        const raw = await execFileAsync(ffmpegBinary(), [
            "-v", "error", "-i", file, "-ac", "1", "-ar", String(STRUCTURE_RATE), "-f", "f32le", "-",
        ], { encoding: "buffer", maxBuffer: 64 * 1024 * 1024 });
        const samples = new Float32Array(
            raw.stdout.buffer, raw.stdout.byteOffset, Math.floor(raw.stdout.length / 4),
        );
        const structure = analyzeStructureFromSamples(samples, bpm);
        assert.ok(structure, "expected a structure from 40 s of clicks");
        assert.ok(
            Math.abs(structure.griddedBpm - bpm) < 2,
            `expected a ~${bpm} BPM grid, got ${structure.griddedBpm}`,
        );
        assert.ok(structure.beatMs.length > 60, `expected a full grid, got ${structure.beatMs.length}`);
        assert.ok(structure.phase >= 0 && structure.phase < PERIOD_BEATS);
    });

    it("gives up on audio too short to hold a phrase", () => {
        assert.equal(analyzeStructureFromSamples(new Float32Array(STRUCTURE_RATE), 128), null);
    });
});

describe("extractFeatures", () => {
    it("separates kick-band and hat-band flux", () => {
        const frames = STRUCTURE_RATE * 2;
        const low = new Float32Array(frames);
        const high = new Float32Array(frames);
        for (let i = 0; i < frames; i += 1) {
            low[i] = Math.sin((2 * Math.PI * 60 * i) / STRUCTURE_RATE) * (i % 11025 < 2000 ? 1 : 0);
            high[i] = Math.sin((2 * Math.PI * 8000 * i) / STRUCTURE_RATE) * (i % 11025 < 2000 ? 1 : 0);
        }
        const lowFeatures = extractFeatures(low);
        const highFeatures = extractFeatures(high);
        const sum = (a) => a.reduce((x, y) => x + y, 0);
        assert.ok(sum(lowFeatures.fluxLow) > sum(lowFeatures.fluxHigh) * 5, "a 60 Hz hit is kick-band");
        assert.ok(sum(highFeatures.fluxHigh) > sum(highFeatures.fluxLow) * 5, "an 8 kHz hit is hat-band");
    });
});
