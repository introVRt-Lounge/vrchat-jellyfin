const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const {
    GRID_TOLERANCE_MS,
    MAX_STRETCH,
    TRANSITION_BEATS,
    camelotOf,
    cuePoints,
    djAnalyzerConfigured,
    djAnalyzerUrls,
    fitBeatGrid,
    gridSteady,
    gridTimeSec,
    keysCompatible,
    parseDjReport,
    phraseStarts,
    stretchRate,
} = require("../dist/audio/djAnalyze");
const { planDjSet, describeDjSet } = require("../dist/audio/djSetPlan");
const { stripBeatmatchBakeKey, wantBeatmatch, withBeatmatchBakeKey } = require("../dist/audio/beatmatch");
const {
    stripContinuousBakeKey,
    wantContinuousMix,
    withContinuousBakeKey,
} = require("../dist/audio/djStructure");
const { composeBakeKey } = require("../dist/audio/bakeReuse");
const { stripCrossfadeBakeKey } = require("../dist/audio/crossfade");
const { stripVisualBakeKey } = require("../dist/audio/visualBake");

/** A madmom-shaped report: beats on a 10 ms grid, bar positions, loudness. */
function report(opts = {}) {
    const bpm = opts.bpm ?? 137.886;
    const beatCount = opts.beats ?? 400;
    const period = 60 / bpm;
    const offset = opts.offset ?? 0.17;
    const beats = [];
    for (let i = 0; i < beatCount; i += 1) {
        // madmom's DBN runs at 100 fps, so every beat time lands on 10 ms.
        beats.push(Math.round((offset + i * period) * 100) / 100);
    }
    const barPositions = beats.map((_, i) => (i % 4) + 1);
    const beatLoudness = beats.map((_, i) => {
        if (opts.quietIntroBeats && i < opts.quietIntroBeats) return 0.2;
        if (opts.quietOutroBeats && i >= beatCount - opts.quietOutroBeats) return 0.1;
        return 1;
    });
    return {
        beats,
        barPositions,
        beatsPerBar: 4,
        medianBpm: 60 / median(diff(beats)),
        key: opts.key ?? "A minor",
        beatLoudness,
        durationSec: beats[beats.length - 1] + period,
    };
}

const diff = (xs) => xs.slice(1).map((v, i) => v - xs[i]);
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

describe("fitBeatGrid", () => {
    it("recovers a period the median cannot resolve", () => {
        // The bug this replaces: two tracks 2.1 BPM apart both reported "136".
        const slow = report({ bpm: 135.778, beats: 300 });
        const fast = report({ bpm: 137.886, beats: 300 });
        assert.equal(
            median(diff(slow.beats)).toFixed(2),
            median(diff(fast.beats)).toFixed(2),
            "a 10 ms grid makes the medians agree",
        );
        const slowGrid = fitBeatGrid(slow.beats);
        const fastGrid = fitBeatGrid(fast.beats);
        assert.ok(Math.abs(slowGrid.bpm - 135.778) < 0.05, `got ${slowGrid.bpm}`);
        assert.ok(Math.abs(fastGrid.bpm - 137.886) < 0.05, `got ${fastGrid.bpm}`);
        assert.ok(fastGrid.bpm - slowGrid.bpm > 2, "the fit keeps the two tempos apart");
    });

    it("leaves only quantisation in the residual", () => {
        const grid = fitBeatGrid(report({ beats: 200 }).beats);
        assert.ok(grid.residualMaxMs <= 6, `expected 10 ms grid noise, got ${grid.residualMaxMs}`);
        assert.equal(grid.fitBeats, 200);
    });

    it("fits locally when asked, so a long track can drift", () => {
        const beats = report({ beats: 600 }).beats;
        const local = fitBeatGrid(beats, { around: 300, span: 96 });
        assert.equal(local.fitBeats, 192);
        assert.ok(Math.abs(gridTimeSec(local, 300) - beats[300]) < 0.02);
    });

    it("refuses a grid too short to fit", () => {
        assert.equal(fitBeatGrid([1, 2, 3]), null);
        assert.equal(fitBeatGrid([]), null);
    });
});

describe("gridSteady", () => {
    it("accepts a tracked grid that follows its own fit", () => {
        assert.equal(gridSteady(report({ beats: 200 }), 64), true);
    });

    it("rejects a region where the tracker wandered", () => {
        const loose = report({ beats: 200 });
        for (let i = 64; i < 64 + TRANSITION_BEATS; i += 1) {
            loose.beats[i] += ((i % 2 === 0 ? 1 : -1) * (GRID_TOLERANCE_MS + 30)) / 1000;
        }
        assert.equal(gridSteady(loose, 64), false);
    });

    it("rejects a window that runs past the end", () => {
        const short = report({ beats: 40 });
        assert.equal(gridSteady(short, 30), false);
    });
});

describe("phraseStarts", () => {
    it("takes every fourth downbeat", () => {
        const starts = phraseStarts(report({ beats: 200 }));
        assert.deepEqual(starts.slice(0, 4), [0, 16, 32, 48]);
    });
});

describe("cuePoints", () => {
    it("skips a quiet intro and enters a phrase before the drop", () => {
        const cues = cuePoints(report({ beats: 400, quietIntroBeats: 96 }));
        assert.ok(cues.dropBeat >= 96, `drop should follow the intro, got ${cues.dropBeat}`);
        assert.equal(cues.cueInBeat, cues.dropBeat - TRANSITION_BEATS);
        assert.equal(cues.cueInBeat % 16, cues.dropBeat % 16, "entry stays on the phrase grid");
        assert.equal(cues.found, true);
    });

    it("leaves before a quiet outro", () => {
        const cues = cuePoints(report({ beats: 400, quietOutroBeats: 96 }));
        assert.ok(cues.cueOutBeat <= 400 - 96 - TRANSITION_BEATS, `got ${cues.cueOutBeat}`);
        assert.equal(cues.cueOutBeat % 16, 0, "exit sits on the phrase grid");
    });

    it("keeps the intro on the first track and the outro on the last", () => {
        const first = cuePoints(report({ beats: 400, quietIntroBeats: 96 }), { keepIntro: true });
        assert.ok(first.cueInBeat < 96, "a kept intro starts at the top");
        const last = cuePoints(report({ beats: 400, quietOutroBeats: 96 }), { keepOutro: true });
        assert.equal(last.found, true);
    });
});

describe("Camelot keys", () => {
    it("places keys on the wheel", () => {
        assert.equal(camelotOf("A minor"), 8);
        assert.equal(camelotOf("E minor"), 9);
        assert.equal(camelotOf("D# minor"), 2);
        assert.equal(camelotOf("nonsense"), null);
        assert.equal(camelotOf(null), null);
    });

    it("mixes neighbours and refuses the tritone", () => {
        // The pair this project actually shipped into a demo: 8A into 2A.
        assert.equal(keysCompatible("A minor", "D# minor"), false);
        assert.equal(keysCompatible("A minor", "E minor"), true);
        assert.equal(keysCompatible("A minor", "D minor"), true);
        assert.equal(keysCompatible("A minor", "C major"), true, "relative major shares the position");
        assert.equal(keysCompatible("A minor", "A minor"), true);
        assert.equal(keysCompatible("A minor", ""), false);
    });

    it("wraps around position 12", () => {
        assert.equal(keysCompatible("C# minor", "G# minor"), true);
    });
});

describe("stretchRate", () => {
    const period = (bpm) => 60 / bpm;

    it("matches the tempo already playing", () => {
        const rate = stretchRate(period(137.886), period(135.778));
        // rubberband tempo above 1 plays faster, so the slower track speeds up.
        assert.ok(Math.abs(rate - 137.886 / 135.778) < 1e-4, `got ${rate}`);
        assert.ok(rate > 1, "a slower track is played faster to catch up");
    });

    it("actually fires, where the earlier loop never could", () => {
        // A loop seeded at 1.0 that only accepts candidates closer to 1.0 than
        // the current best can never move off 1.0.
        assert.notEqual(stretchRate(period(137.886), period(135.778)), 1);
    });

    it("treats half and double time as already matched", () => {
        assert.equal(stretchRate(period(170), period(85)), 1);
    });

    it("refuses a stretch past the limit", () => {
        assert.equal(stretchRate(period(120), period(150)), 1);
        assert.ok(Math.abs(120 / 150 - 1) > MAX_STRETCH);
    });

    it("stays at unity without a usable period", () => {
        assert.equal(stretchRate(0, period(128)), 1);
        assert.equal(stretchRate(period(128), 0), 1);
    });
});

describe("parseDjReport", () => {
    it("accepts a well-formed report", () => {
        const parsed = parseDjReport({
            beats: [0.1, 0.5, 0.9, 1.3, 1.7, 2.1, 2.5, 2.9],
            barPositions: [1, 2, 3, 4, 1, 2, 3, 4],
            beatsPerBar: 4,
            medianBpm: 150,
            key: "A minor",
            beatLoudness: [1, 1, 1, 1, 1, 1, 1, 1],
            durationSec: 3.3,
        });
        assert.equal(parsed.beats.length, 8);
        assert.equal(parsed.key, "A minor");
    });

    it("rejects reports the bake cannot use", () => {
        assert.equal(parseDjReport(null), null);
        assert.equal(parseDjReport({ beats: [1, 2] }), null);
        assert.equal(
            parseDjReport({ beats: [1, 2, 3, 4, 5, 6, 7, 8], barPositions: [1, 2] }),
            null,
            "bar positions must cover every beat",
        );
        assert.equal(
            parseDjReport({
                beats: [1, 2, 3, 4, 5, 6, 7, "x"],
                barPositions: [1, 2, 3, 4, 1, 2, 3, 4],
            }),
            null,
        );
    });

    it("defaults loudness when the service omitted it", () => {
        const parsed = parseDjReport({
            beats: [0.1, 0.5, 0.9, 1.3, 1.7, 2.1, 2.5, 2.9],
            barPositions: [1, 2, 3, 4, 1, 2, 3, 4],
        });
        assert.deepEqual(parsed.beatLoudness, new Array(8).fill(1));
    });
});

describe("analyser configuration", () => {
    it("reads a single URL and a ring", () => {
        const saved = { one: process.env.DJ_ANALYZE_URL, many: process.env.DJ_ANALYZE_URLS };
        try {
            delete process.env.DJ_ANALYZE_URL;
            delete process.env.DJ_ANALYZE_URLS;
            assert.deepEqual(djAnalyzerUrls(), []);
            assert.equal(djAnalyzerConfigured(), false);
            process.env.DJ_ANALYZE_URL = "http://box:8766/";
            assert.deepEqual(djAnalyzerUrls(), ["http://box:8766"]);
            assert.equal(djAnalyzerConfigured(), true);
            process.env.DJ_ANALYZE_URLS = "http://a:1/, http://b:2";
            assert.deepEqual(djAnalyzerUrls(), ["http://a:1", "http://b:2"], "a ring wins over the single URL");
        } finally {
            if (saved.one === undefined) delete process.env.DJ_ANALYZE_URL;
            else process.env.DJ_ANALYZE_URL = saved.one;
            if (saved.many === undefined) delete process.env.DJ_ANALYZE_URLS;
            else process.env.DJ_ANALYZE_URLS = saved.many;
        }
    });
});

describe("planDjSet", () => {
    it("stretches every track onto the tempo already playing", () => {
        const plan = planDjSet([
            report({ bpm: 137.886, beats: 400, key: "A minor" }),
            report({ bpm: 135.778, beats: 400, key: "E minor" }),
        ]);
        assert.equal(plan.rows[0].track.tempoRatio, 1, "the first track sets the tempo");
        assert.ok(plan.rows[1].track.tempoRatio > 1, "the slower second track speeds up");
        assert.ok(
            Math.abs(plan.rows[0].playedBpm - plan.rows[1].playedBpm) < 0.05,
            `tempos should meet: ${plan.rows[0].playedBpm} vs ${plan.rows[1].playedBpm}`,
        );
    });

    it("reports the transition in output time and flags a key clash", () => {
        const plan = planDjSet([
            report({ bpm: 137.886, beats: 400, key: "A minor" }),
            report({ bpm: 137.886, beats: 400, key: "D# minor" }),
        ]);
        const expected = (TRANSITION_BEATS * 60000) / 137.886;
        assert.ok(Math.abs(plan.joins[0].overlapMs - expected) < 50, `got ${plan.joins[0].overlapMs}`);
        assert.equal(plan.joins[0].keysCompatible, false);
        assert.equal(plan.joins[0].keysClash, true, "a tritone is a clash, not a lift");
        assert.match(describeDjSet(plan), /!key/);
    });

    it("cuts the middle of the set and keeps the ends", () => {
        const plan = planDjSet([
            report({ beats: 400, quietIntroBeats: 96, key: "A minor" }),
            report({ beats: 400, quietIntroBeats: 96, quietOutroBeats: 96, key: "E minor" }),
            report({ beats: 400, quietOutroBeats: 96, key: "A minor" }),
        ]);
        assert.ok(plan.rows[0].track.cueInMs < 2000, "the set opens at the top of track one");
        assert.ok(plan.rows[1].track.cueInMs > 10000, "a middle track skips its intro");
        const lastRow = plan.rows[2];
        assert.ok(
            lastRow.track.cueInMs + lastRow.track.playMs >= lastRow.cues.cueOutBeat * 400,
            "the last track plays out to its end",
        );
    });

    it("takes only the stretch when cue points are off", () => {
        const plan = planDjSet(
            [report({ bpm: 137.886, beats: 400 }), report({ bpm: 135.778, beats: 400 })],
            { cues: false },
        );
        assert.equal(plan.rows[0].cues, null);
        assert.equal(plan.rows[1].track.playMs, 0, "no cue trim is applied");
        assert.ok(plan.rows[1].track.tempoRatio > 1, "the stretch still happens");
    });

    it("falls back for a track the analyser could not read", () => {
        const plan = planDjSet([null, report({ beats: 400 })]);
        assert.equal(plan.rows[0].track, null);
        assert.equal(plan.joins[0].overlapMs, 0);
        assert.match(describeDjSet(plan), /1:none/);
    });

    it("leaves a wobbly track at its own tempo", () => {
        const loose = report({ bpm: 135.778, beats: 400 });
        for (let i = 0; i < loose.beats.length; i += 1) {
            loose.beats[i] += (i % 2 === 0 ? 0.06 : -0.06);
        }
        const plan = planDjSet([report({ bpm: 137.886, beats: 400 }), loose]);
        assert.equal(plan.rows[1].track.tempoRatio, 1, "a grid this loose is not stretched onto a guess");
    });
});

describe("DJ bake keys", () => {
    it("round-trips both modifiers", () => {
        assert.equal(withBeatmatchBakeKey("alb1", true), "alb1:bm1");
        assert.equal(withBeatmatchBakeKey("alb1", false), "alb1");
        assert.deepEqual(stripBeatmatchBakeKey("alb1:bm1"), { bakeKey: "alb1", beatmatch: true });
        assert.equal(withContinuousBakeKey("alb1", true), "alb1:cm2");
        assert.deepEqual(stripContinuousBakeKey("alb1:cm2"), { bakeKey: "alb1", continuous: true });
        assert.deepEqual(
            stripContinuousBakeKey("alb1:cm1"),
            { bakeKey: "alb1", continuous: true },
            "pre bass-swap bakes are still recognised",
        );
        assert.equal(wantBeatmatch("true"), true);
        assert.equal(wantContinuousMix(undefined), false);
    });

    it("composes under the visual suffix and unwraps in job order", () => {
        const key = composeBakeKey("alb1", {
            visualize: true,
            crossfadeSeconds: 6,
            beatmatch: true,
            continuous: true,
        });
        assert.equal(key, "alb1:xf6:bm1:cm2:viz2");
        const visual = stripVisualBakeKey(key);
        const continuous = stripContinuousBakeKey(visual.bakeKey);
        const beat = stripBeatmatchBakeKey(continuous.bakeKey);
        const fade = stripCrossfadeBakeKey(beat.bakeKey);
        assert.equal(fade.bakeKey, "alb1");
        assert.equal(fade.crossfadeMs, 6000);
        assert.equal(beat.beatmatch, true);
        assert.equal(continuous.continuous, true);
        assert.equal(visual.visualize, true);
    });

    it("gives a continuous mix the overlap and tempo pass it needs", () => {
        assert.equal(composeBakeKey("alb1", { continuous: true }), "alb1:xf6:bm1:cm2");
    });
});

describe("spreading the analysis", () => {
    const { analyzeConcurrency } = require("../dist/audio/djAnalyze");

    it("scales with the size of the ring", () => {
        const saved = process.env.DJ_ANALYZE_CONCURRENCY;
        try {
            delete process.env.DJ_ANALYZE_CONCURRENCY;
            assert.equal(analyzeConcurrency(1), 2, "one host still runs two at a time");
            assert.equal(analyzeConcurrency(3), 6, "three hosts carry three times the work");
            assert.equal(analyzeConcurrency(0), 2, "never drops to nothing");
            assert.equal(analyzeConcurrency(20), 12, "capped so a big ring cannot run away");
            process.env.DJ_ANALYZE_CONCURRENCY = "4";
            assert.equal(analyzeConcurrency(1), 4, "the operator can override it");
            process.env.DJ_ANALYZE_CONCURRENCY = "999";
            assert.equal(analyzeConcurrency(1), 12, "and the cap still holds");
        } finally {
            if (saved === undefined) delete process.env.DJ_ANALYZE_CONCURRENCY;
            else process.env.DJ_ANALYZE_CONCURRENCY = saved;
        }
    });
});
