const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { mkdtemp, rm, stat } = require("node:fs/promises");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const os = require("node:os");
const path = require("node:path");

const execFileAsync = promisify(execFile);

const {
    autoGainDb,
    buildCrossfadeAudioArgs,
    buildCrossfadeFilter,
    clampCrossfadeSeconds,
    crossfadeOverlapsMs,
    crossfadeSecondsFromRequest,
    crossfadeStillDurationsMs,
    crossfadeTotalMs,
    crossfadeTrackWavs,
    needsLimiter,
    planDjMix,
    stripCrossfadeBakeKey,
    withCrossfadeBakeKey,
} = require("../dist/audio/crossfade");
const { mixBakeKey, parseMixBakeKey } = require("../dist/audio/listenMix");
const { cartBakeKey, parseCartBakeKey } = require("../dist/audio/listenCart");
const { stripVisualBakeKey, withVisualBakeKey } = require("../dist/audio/visualBake");
const {
    bakeStillsOverAudioMp4,
    ffmpegBinary,
    ffprobeBinary,
    parseEbur128Summary,
    parseSilenceLog,
    probeTrackLoudness,
    probeTrackSilence,
} = require("../dist/audio/albumBake");
const { stagePercent } = require("../dist/audio/ffmpegProgress");

describe("crossfade bake keys", () => {
    it("keeps a DJ join apart from a hard-cut bake", () => {
        assert.equal(withCrossfadeBakeKey("alb1", 0), "alb1");
        assert.equal(withCrossfadeBakeKey("alb1", 6), "alb1:xf6");
        assert.deepEqual(stripCrossfadeBakeKey("alb1:xf6"), { bakeKey: "alb1", crossfadeMs: 6000 });
        assert.deepEqual(stripCrossfadeBakeKey("alb1"), { bakeKey: "alb1", crossfadeMs: 0 });
    });

    it("rewrites rather than stacks the suffix", () => {
        assert.equal(withCrossfadeBakeKey(withCrossfadeBakeKey("alb1", 6), 8), "alb1:xf8");
        assert.equal(withCrossfadeBakeKey(withCrossfadeBakeKey("alb1", 6), 0), "alb1");
    });

    it("survives the visual suffix and still parses the mix key", () => {
        const key = withVisualBakeKey(withCrossfadeBakeKey(mixBakeKey("alb1", "seed9", 20), 6), true);
        assert.equal(key, "mix5:alb1:seed9:20:xf6:viz2");
        const visual = stripVisualBakeKey(key);
        assert.equal(visual.visualize, true);
        const fade = stripCrossfadeBakeKey(visual.bakeKey);
        assert.equal(fade.crossfadeMs, 6000);
        assert.deepEqual(parseMixBakeKey(fade.bakeKey), { albumId: "alb1", seed: "seed9", count: 20 });
    });

    it("leaves a hand-picked cart key parseable", () => {
        const key = withCrossfadeBakeKey(cartBakeKey(["aaa", "bbb"]), 6);
        assert.equal(key, "cart1:aaa,bbb:xf6");
        const fade = stripCrossfadeBakeKey(key);
        assert.equal(fade.crossfadeMs, 6000);
        assert.deepEqual(parseCartBakeKey(fade.bakeKey), ["aaa", "bbb"]);
    });

    it("reads the request flag as a toggle or an overlap in seconds", () => {
        assert.equal(crossfadeSecondsFromRequest(true), 6);
        assert.equal(crossfadeSecondsFromRequest("true"), 6);
        assert.equal(crossfadeSecondsFromRequest(false), 0);
        assert.equal(crossfadeSecondsFromRequest(undefined), 0);
        assert.equal(crossfadeSecondsFromRequest(""), 0);
        assert.equal(crossfadeSecondsFromRequest(0), 0);
        assert.equal(crossfadeSecondsFromRequest(-4), 0);
        assert.equal(crossfadeSecondsFromRequest("nonsense"), 0);
        assert.equal(crossfadeSecondsFromRequest(10), 10);
        assert.equal(crossfadeSecondsFromRequest("3"), 3);
        assert.equal(crossfadeSecondsFromRequest(99), 20);
        assert.equal(clampCrossfadeSeconds(0), 1);
    });
});

describe("crossfade timeline", () => {
    it("never lets an overlap swallow the shorter neighbour", () => {
        assert.deepEqual(crossfadeOverlapsMs([240000, 240000, 240000], 6000), [6000, 6000]);
        // A 4 s interlude caps the join at 45% of itself.
        assert.deepEqual(crossfadeOverlapsMs([240000, 4000], 6000), [1800]);
        assert.deepEqual(crossfadeOverlapsMs([240000], 6000), []);
        assert.deepEqual(crossfadeOverlapsMs([240000, 240000], 0), []);
    });

    it("keeps an unknown duration on the requested overlap", () => {
        assert.deepEqual(crossfadeOverlapsMs([0, 240000], 6000), [6000]);
    });

    it("shortens the set by exactly the overlap", () => {
        const durations = [200000, 180000, 240000];
        const overlaps = crossfadeOverlapsMs(durations, 6000);
        assert.equal(crossfadeTotalMs(durations, overlaps), 200000 + 180000 + 240000 - 12000);
    });

    it("switches the still at the middle of each overlap", () => {
        const durations = [200000, 180000, 240000];
        const overlaps = [6000, 6000];
        const stills = crossfadeStillDurationsMs(durations, overlaps);
        assert.deepEqual(stills, [197000, 174000, 237000]);
        assert.equal(
            stills.reduce((a, b) => a + b, 0),
            crossfadeTotalMs(durations, overlaps),
        );
    });
});

describe("auto gain", () => {
    it("trims toward the target like a DJ gain knob", () => {
        assert.equal(autoGainDb({ durationMs: 1000, integratedLufs: -20, truePeakDb: -9 }, -14), 6);
        assert.equal(autoGainDb({ durationMs: 1000, integratedLufs: -8, truePeakDb: -9 }, -14), -6);
    });

    it("corrects a hot master instead of surrendering to its peak", () => {
        // A modern master sits at roughly -1 dBTP; the mix-bus limiter owns the overshoot.
        assert.equal(autoGainDb({ durationMs: 1000, integratedLufs: -16, truePeakDb: -0.9 }, -14), 2);
        assert.equal(needsLimiter([{ startMs: 0, durationMs: 1, gainDb: 2, tempoRatio: 1 }]), true);
        assert.equal(needsLimiter([{ startMs: 0, durationMs: 1, gainDb: -2, tempoRatio: 1 }]), false);
    });

    it("stays neutral without a measurement", () => {
        assert.equal(autoGainDb({ durationMs: 1000 }, -14), 0);
        assert.equal(autoGainDb({ durationMs: 1000, integratedLufs: null }, -14), 0);
        assert.equal(autoGainDb({ durationMs: 1000, integratedLufs: -70.5 }, -14), 0);
    });

    it("caps a rescue attempt at 12 dB", () => {
        assert.equal(autoGainDb({ durationMs: 1000, integratedLufs: -40, truePeakDb: -30 }, -14), 12);
    });
});

describe("planDjMix", () => {
    it("cues past head and tail dead air", () => {
        const plan = planDjMix({
            tracks: [
                { durationMs: 200000, headSilenceMs: 1200, tailSilenceMs: 4000, integratedLufs: -14, truePeakDb: -3 },
                { durationMs: 180000, headSilenceMs: 0, tailSilenceMs: 0, integratedLufs: -14, truePeakDb: -3 },
            ],
            requestedOverlapMs: 6000,
            target: -14,
        });
        assert.deepEqual(plan.inputs[0], { startMs: 1200, durationMs: 194800, gainDb: 0, tempoRatio: 1 });
        assert.deepEqual(plan.inputs[1], { startMs: 0, durationMs: 180000, gainDb: 0, tempoRatio: 1 });
        assert.deepEqual(plan.overlapsMs, [6000]);
        assert.equal(plan.totalMs, 194800 + 180000 - 6000);
        assert.equal(
            plan.stillDurationsMs.reduce((a, b) => a + b, 0),
            plan.totalMs,
        );
    });

    it("leaves a short track untrimmed rather than making a stub", () => {
        const plan = planDjMix({
            tracks: [
                { durationMs: 1500, headSilenceMs: 700, tailSilenceMs: 700 },
                { durationMs: 180000 },
            ],
            requestedOverlapMs: 6000,
        });
        assert.deepEqual(plan.inputs[0], { startMs: 0, durationMs: 1500, gainDb: 0, tempoRatio: 1 });
    });
});

describe("buildCrossfadeFilter", () => {
    it("chains equal-power fades through one labelled graph", () => {
        const plan = planDjMix({
            tracks: [{ durationMs: 200000 }, { durationMs: 200000 }, { durationMs: 200000 }],
            requestedOverlapMs: 6000,
        });
        const filter = buildCrossfadeFilter(plan.inputs, plan.overlapsMs);
        assert.equal(
            filter,
            "[0:a]volume=0dB[g0];[1:a]volume=0dB[g1];[2:a]volume=0dB[g2];" +
                "[g0][g1]acrossfade=d=6:c1=qsin:c2=qsin[xf1];" +
                "[xf1][g2]acrossfade=d=6:c1=qsin:c2=qsin[mix]",
        );
    });

    it("adds the master limiter only when a track is gained up", () => {
        const plan = planDjMix({
            tracks: [
                { durationMs: 200000, integratedLufs: -20, truePeakDb: -0.5 },
                { durationMs: 200000, integratedLufs: -14, truePeakDb: -0.5 },
            ],
            requestedOverlapMs: 6000,
            target: -14,
        });
        const filter = buildCrossfadeFilter(plan.inputs, plan.overlapsMs);
        assert.ok(filter.includes("[g0][g1]acrossfade=d=6:c1=qsin:c2=qsin[sum]"));
        assert.ok(filter.endsWith("[sum]alimiter=limit=0.891:attack=5:release=50:level=0[mix]"));
    });

    it("refuses a single-track set", () => {
        assert.throws(
            () => buildCrossfadeFilter([{ startMs: 0, durationMs: 1, gainDb: 0, tempoRatio: 1 }], []),
            /two tracks/,
        );
    });

    it("passes the cue trim to ffmpeg as input seek and length", () => {
        const plan = planDjMix({
            tracks: [
                { durationMs: 200000, headSilenceMs: 1200, tailSilenceMs: 4000 },
                { durationMs: 180000 },
            ],
            requestedOverlapMs: 6000,
        });
        const args = buildCrossfadeAudioArgs({
            trackPaths: ["/tmp/a.wav", "/tmp/b.wav"],
            plan,
            outputPath: "/tmp/mix.wav",
        });
        assert.equal(args.join(" ").includes("-ss 1.2 -t 194.8 -i /tmp/a.wav"), true);
        assert.ok(args.includes("[mix]"));
        assert.ok(args.includes("pcm_s16le"));
        assert.equal(args[args.length - 1], "/tmp/mix.wav");
    });

    it("rejects a plan that does not match the track list", () => {
        const plan = planDjMix({
            tracks: [{ durationMs: 1000 }, { durationMs: 1000 }],
            requestedOverlapMs: 500,
        });
        assert.throws(
            () => buildCrossfadeAudioArgs({ trackPaths: ["/tmp/a.wav"], plan, outputPath: "/tmp/mix.wav" }),
            /does not match/,
        );
    });
});

describe("parseSilenceLog", () => {
    it("reads head and tail dead air out of silencedetect", () => {
        const log = [
            "[silencedetect @ 0x1] silence_start: 0",
            "[silencedetect @ 0x1] silence_end: 1.5 | silence_duration: 1.5",
            "[silencedetect @ 0x1] silence_start: 90",
            "[silencedetect @ 0x1] silence_end: 92 | silence_duration: 2",
            "[silencedetect @ 0x1] silence_start: 196",
            "[silencedetect @ 0x1] silence_end: 200 | silence_duration: 4",
        ].join("\n");
        const parsed = parseSilenceLog(log, 200);
        assert.equal(parsed.headSilenceSec, 1.5);
        assert.equal(parsed.tailSilenceSec, 4);
        assert.equal(parsed.silenceSec, 7.5);
    });

    it("counts a fade-out that never closes as tail dead air", () => {
        const log = "[silencedetect @ 0x1] silence_start: 195.5";
        const parsed = parseSilenceLog(log, 200);
        assert.equal(parsed.tailSilenceSec, 4.5);
        assert.equal(parsed.headSilenceSec, 0);
        assert.equal(parsed.silenceSec, 4.5);
    });

    it("reports nothing for a track with no gaps", () => {
        assert.deepEqual(parseSilenceLog("", 200), {
            silenceSec: 0,
            headSilenceSec: 0,
            tailSilenceSec: 0,
        });
    });
});

describe("parseEbur128Summary", () => {
    it("reads integrated loudness and true peak out of the summary block", () => {
        const log = [
            "[Parsed_ebur128_1 @ 0x1] Summary:",
            "",
            "  Integrated loudness:",
            "    I:         -14.2 LUFS",
            "    Threshold: -24.7 LUFS",
            "",
            "  True peak:",
            "    Peak:       -1.2 dBFS",
        ].join("\n");
        assert.deepEqual(parseEbur128Summary(log), { integratedLufs: -14.2, truePeakDb: -1.2 });
    });

    it("reports nothing when ffmpeg printed no summary", () => {
        assert.deepEqual(parseEbur128Summary("Unknown filter 'ebur128'"), {
            integratedLufs: null,
            truePeakDb: null,
        });
    });
});

describe("stagePercent", () => {
    it("keeps a pass inside its slice of the job bar", () => {
        assert.equal(stagePercent(0, 1000, 50, 72), 50);
        assert.equal(stagePercent(500, 1000, 50, 72), 61);
        assert.equal(stagePercent(1000, 1000, 50, 72), 72);
        assert.equal(stagePercent(5000, 1000, 50, 72), 72);
        assert.equal(stagePercent(500, 0, 50, 72), 50);
    });
});

/** Overall RMS of one window of a file, after an isolating filter. */
async function windowRmsDb(file, startSec, durationSec, isolate) {
    const probed = await execFileAsync(
        ffmpegBinary(),
        [
            "-hide_banner",
            "-nostats",
            "-i",
            file,
            "-af",
            `atrim=start=${startSec}:duration=${durationSec},${isolate},astats=metadata=1:reset=0`,
            "-f",
            "null",
            "-",
        ],
        { maxBuffer: 8 * 1024 * 1024 },
    );
    const log = `${probed.stderr || ""}`;
    const matches = [...log.matchAll(/RMS level dB:\s*(-?[0-9.]+|-inf)/g)];
    assert.ok(matches.length, `no astats RMS in log: ${log.slice(-400)}`);
    const value = matches[matches.length - 1][1];
    return value === "-inf" ? -120 : Number(value);
}

async function probeDurationSec(file) {
    const probed = await execFileAsync(ffprobeBinary(), [
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "default=noprint_wrappers=1:nokey=1",
        file,
    ]);
    return Number(String(probed.stdout || "").trim());
}

describe("crossfadeTrackWavs", () => {
    let dir;

    before(async () => {
        dir = await mkdtemp(path.join(os.tmpdir(), "dj-crossfade-"));
    });

    after(async () => {
        if (dir) await rm(dir, { recursive: true, force: true });
    });

    it("overlaps adjacent tones instead of butting them together", async () => {
        const ffmpeg = ffmpegBinary();
        const low = path.join(dir, "low.wav");
        const high = path.join(dir, "high.wav");
        const out = path.join(dir, "mix.wav");

        await execFileAsync(ffmpeg, ["-y", "-f", "lavfi", "-i", "sine=frequency=300:duration=4", low]);
        await execFileAsync(ffmpeg, ["-y", "-f", "lavfi", "-i", "sine=frequency=3000:duration=4", high]);

        const plan = planDjMix({
            tracks: [{ durationMs: 4000 }, { durationMs: 4000 }],
            requestedOverlapMs: 2000,
        });
        assert.deepEqual(plan.overlapsMs, [1800]);

        const ticks = [];
        await crossfadeTrackWavs({
            trackPaths: [low, high],
            plan,
            outputPath: out,
            onProgress: (info) => ticks.push(info.outTimeMs),
        });
        assert.ok(ticks.length > 0, "crossfade reported no progress");

        const duration = await probeDurationSec(out);
        assert.ok(
            Math.abs(duration - 6.2) < 0.15,
            `expected 4 + 4 - 1.8 s of mixed audio, got ${duration}`,
        );

        // Mid-join both tones are present; one second earlier only the low one is.
        const joinCenter = 4 - 1.8 / 2;
        const highAtJoin = await windowRmsDb(out, joinCenter - 0.05, 0.1, "highpass=f=1500");
        const highBefore = await windowRmsDb(out, joinCenter - 1.5, 0.1, "highpass=f=1500");
        const lowAtJoin = await windowRmsDb(out, joinCenter - 0.05, 0.1, "lowpass=f=800");
        assert.ok(
            highAtJoin - highBefore > 20,
            `incoming track should be audible at the join (join ${highAtJoin} dB vs before ${highBefore} dB)`,
        );
        assert.ok(
            lowAtJoin > highBefore + 20,
            `outgoing track should still be audible at the join (${lowAtJoin} dB)`,
        );
    });

    it("cues past leading silence so the fade lands on real audio", async () => {
        const ffmpeg = ffmpegBinary();
        const padded = path.join(dir, "padded.wav");
        await execFileAsync(ffmpeg, [
            "-y",
            "-f",
            "lavfi",
            "-i",
            "anullsrc=r=44100:cl=stereo:d=1.5",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=3",
            "-filter_complex",
            "[0:a][1:a]concat=n=2:v=0:a=1[a]",
            "-map",
            "[a]",
            "-c:a",
            "pcm_s16le",
            padded,
        ]);

        const silence = await probeTrackSilence(padded);
        const loudness = await probeTrackLoudness(padded);
        assert.ok(
            Math.abs(silence.headSilenceSec - 1.5) < 0.2,
            `expected 1.5 s of head silence, got ${silence.headSilenceSec}`,
        );
        assert.ok(
            typeof loudness.integratedLufs === "number" && loudness.integratedLufs < 0,
            `expected a loudness measurement, got ${loudness.integratedLufs}`,
        );
        assert.ok(typeof loudness.truePeakDb === "number", "expected a true-peak measurement");

        const plan = planDjMix({
            tracks: [
                {
                    durationMs: Math.round(silence.durationSec * 1000),
                    headSilenceMs: Math.round(silence.headSilenceSec * 1000),
                    tailSilenceMs: Math.round(silence.tailSilenceSec * 1000),
                    integratedLufs: loudness.integratedLufs,
                    truePeakDb: loudness.truePeakDb,
                },
                { durationMs: 3000 },
            ],
            requestedOverlapMs: 1000,
        });
        assert.ok(plan.inputs[0].startMs > 1300, `expected a cue-in past the silence, got ${plan.inputs[0].startMs}`);
        assert.ok(plan.inputs[0].durationMs < 3200, "cue trim should shorten the track");
    });
});

describe("bakeStillsOverAudioMp4", () => {
    let dir;

    before(async () => {
        dir = await mkdtemp(path.join(os.tmpdir(), "dj-stills-"));
    });

    after(async () => {
        if (dir) await rm(dir, { recursive: true, force: true });
    });

    it("lays one album cover over a crossfaded set", async () => {
        const ffmpeg = ffmpegBinary();
        const cover = path.join(dir, "single.jpg");
        const a = path.join(dir, "single-a.wav");
        const b = path.join(dir, "single-b.wav");
        const mix = path.join(dir, "single-mix.wav");
        const out = path.join(dir, "single-set.mp4");

        await execFileAsync(ffmpeg, [
            "-y", "-f", "lavfi", "-i", "color=c=green:s=301x203:d=1", "-frames:v", "1", cover,
        ]);
        await execFileAsync(ffmpeg, ["-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=3", a]);
        await execFileAsync(ffmpeg, ["-y", "-f", "lavfi", "-i", "sine=frequency=660:duration=3", b]);

        const plan = planDjMix({
            tracks: [
                { durationMs: 3000, integratedLufs: -18, truePeakDb: -1 },
                { durationMs: 3000, integratedLufs: -14, truePeakDb: -1 },
            ],
            requestedOverlapMs: 1000,
            target: -14,
        });
        assert.deepEqual(plan.inputs.map((i) => i.gainDb), [4, 0]);
        await crossfadeTrackWavs({ trackPaths: [a, b], plan, outputPath: mix });

        await bakeStillsOverAudioMp4({
            imagePath: cover,
            audioPath: mix,
            stillDurationsMs: plan.stillDurationsMs,
            outputPath: out,
            audioBitrate: 128000,
            workDir: path.join(dir, "single-work"),
        });

        const probe = await execFileAsync(ffprobeBinary(), [
            "-v", "error", "-show_entries", "stream=codec_type,codec_name", "-of", "json", out,
        ]);
        const codecs = (JSON.parse(probe.stdout).streams || []).map((s) => `${s.codec_type}:${s.codec_name}`);
        assert.ok(codecs.includes("video:h264"));
        assert.ok(codecs.includes("audio:aac"));
        const duration = await probeDurationSec(out);
        assert.ok(Math.abs(duration - 5) < 0.3, `expected a 5 s set, got ${duration}`);
    });

    it("lays per-track covers over a crossfaded set", async () => {
        const ffmpeg = ffmpegBinary();
        const red = path.join(dir, "red.jpg");
        const blue = path.join(dir, "blue.jpg");
        const a = path.join(dir, "a.wav");
        const b = path.join(dir, "b.wav");
        const mix = path.join(dir, "mix.wav");
        const out = path.join(dir, "set.mp4");

        await execFileAsync(ffmpeg, [
            "-y", "-f", "lavfi", "-i", "color=c=red:s=200x300:d=1", "-frames:v", "1", red,
        ]);
        await execFileAsync(ffmpeg, [
            "-y", "-f", "lavfi", "-i", "color=c=blue:s=400x200:d=1", "-frames:v", "1", blue,
        ]);
        await execFileAsync(ffmpeg, ["-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=3", a]);
        await execFileAsync(ffmpeg, ["-y", "-f", "lavfi", "-i", "sine=frequency=660:duration=3", b]);

        const plan = planDjMix({
            tracks: [{ durationMs: 3000 }, { durationMs: 3000 }],
            requestedOverlapMs: 1000,
        });
        await crossfadeTrackWavs({ trackPaths: [a, b], plan, outputPath: mix });

        const ticks = [];
        await bakeStillsOverAudioMp4({
            imagePath: red,
            imagePaths: [red, blue],
            audioPath: mix,
            stillDurationsMs: plan.stillDurationsMs,
            outputPath: out,
            audioBitrate: 128000,
            workDir: dir,
            percentFrom: 72,
            percentTo: 99,
            onProgress: (info) => ticks.push(info.percent),
        });

        assert.ok(ticks.length > 0);
        assert.ok(ticks.every((p) => p >= 72 && p <= 99), `progress left its slice: ${ticks.join(",")}`);

        const info = await stat(out);
        assert.ok(info.size > 1000);
        const probe = await execFileAsync(ffprobeBinary(), [
            "-v", "error", "-show_entries", "stream=codec_type,codec_name", "-of", "json", out,
        ]);
        const codecs = (JSON.parse(probe.stdout).streams || []).map((s) => `${s.codec_type}:${s.codec_name}`);
        assert.ok(codecs.includes("video:h264"));
        assert.ok(codecs.includes("audio:aac"));

        const duration = await probeDurationSec(out);
        assert.ok(Math.abs(duration - 5) < 0.3, `expected a 5 s set, got ${duration}`);

        const sample = async (atSec) => {
            const frame = path.join(dir, `frame-${atSec}.png`);
            await execFileAsync(ffmpeg, ["-y", "-ss", String(atSec), "-i", out, "-frames:v", "1", frame]);
            const probed = await execFileAsync(
                ffmpeg,
                ["-v", "error", "-i", frame, "-vf", "crop=2:2:359:359,scale=1:1", "-frames:v", "1",
                 "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"],
                { encoding: "buffer", maxBuffer: 1024 },
            );
            return { r: probed.stdout[0], g: probed.stdout[1], b: probed.stdout[2] };
        };
        const first = await sample(0.2);
        const second = await sample(4.5);
        assert.ok(first.r > 120 && first.b < 90, `expected red first cover, got ${JSON.stringify(first)}`);
        assert.ok(second.b > 120 && second.r < 90, `expected blue second cover, got ${JSON.stringify(second)}`);
    });
});

describe("bass swap", () => {
    const {
        bassGainExpression,
        bassWindowSec,
        BASS_CROSSOVER_HZ,
    } = require("../dist/audio/crossfade");

    const plan = () =>
        planDjMix({
            tracks: [{ durationMs: 60000 }, { durationMs: 60000 }, { durationMs: 60000 }],
            requestedOverlapMs: 8000,
        });

    it("hands the low end over at the middle of each transition", () => {
        const built = plan();
        const first = bassWindowSec(built.inputs, built.overlapsMs, 0);
        const middle = bassWindowSec(built.inputs, built.overlapsMs, 1);
        const last = bassWindowSec(built.inputs, built.overlapsMs, 2);
        // The set opens owning the lows and the last track never gives them up.
        assert.equal(first.fromSec, null);
        assert.equal(first.toSec, 60 - 4, "hands over four seconds into an eight second fade");
        assert.equal(middle.fromSec, 4, "takes them at the same instant");
        assert.equal(middle.toSec, 60 - 4);
        assert.equal(last.fromSec, 4);
        assert.equal(last.toSec, null);
    });

    it("writes a per-frame expression rather than a runtime command", () => {
        // Command targeting by filter instance is silently ignored by this
        // ffmpeg, which would have swapped every track at once.
        const open = bassGainExpression({ fromSec: null, toSec: 56 });
        assert.match(open, /min\(1,max\(0,\(56\.000-t\)/);
        assert.equal(open.includes("t-"), false, "the first track does not fade its bass in");
        const mid = bassGainExpression({ fromSec: 4, toSec: 56 });
        assert.match(mid, /\(t-4\.000\).*\*.*\(56\.000-t\)/);
        assert.equal(bassGainExpression({ fromSec: null, toSec: null }), "1");
    });

    it("splits the graph into an equal-power top and a unity-gain bottom", () => {
        const built = plan();
        const filter = buildCrossfadeFilter(built.inputs, built.overlapsMs, { bassSwap: true });
        assert.ok(filter.includes("asplit=2[hiRaw0][loRaw0]"));
        assert.ok(filter.includes(`highpass=f=${BASS_CROSSOVER_HZ}:poles=2,highpass=f=${BASS_CROSSOVER_HZ}:poles=2`),
            "fourth-order crossover so the bands sum flat");
        assert.ok(filter.includes("c1=qsin:c2=qsin[hiMix]"), "highs cross equal-power");
        assert.ok(filter.includes("c1=nofade:c2=nofade[loMix]"), "lows cross at unity");
        assert.ok(filter.includes("[hiMix][loMix]amix=inputs=2:normalize=0"));
    });

    it("leaves the plain graph alone when the swap is off", () => {
        const built = plan();
        const filter = buildCrossfadeFilter(built.inputs, built.overlapsMs);
        assert.equal(filter.includes("asplit"), false);
        assert.equal(filter.includes("nofade"), false);
    });

    it("hands the low end over in a real render", async () => {
        const ffmpeg = ffmpegBinary();
        const dir = await mkdtemp(path.join(os.tmpdir(), "bass-swap-"));
        try {
            // Each track carries its own low tone, so the mix says whose bass is playing.
            const make = async (lowHz, highHz, file) => {
                await execFileAsync(ffmpeg, [
                    "-y", "-f", "lavfi", "-i",
                    `sine=frequency=${lowHz}:duration=20`,
                    "-f", "lavfi", "-i", `sine=frequency=${highHz}:duration=20`,
                    "-filter_complex", "[0:a][1:a]amix=inputs=2:normalize=0[a]",
                    "-map", "[a]", "-ac", "2", "-ar", "44100", "-c:a", "pcm_s16le", file,
                ]);
                return file;
            };
            const a = await make(60, 2000, path.join(dir, "a.wav"));
            const b = await make(110, 5000, path.join(dir, "b.wav"));
            const built = planDjMix({
                tracks: [{ durationMs: 20000 }, { durationMs: 20000 }],
                requestedOverlapMs: 8000,
            });
            const swapped = path.join(dir, "swap.wav");
            const plain = path.join(dir, "plain.wav");
            await crossfadeTrackWavs({ trackPaths: [a, b], plan: built, outputPath: swapped, bassSwap: true });
            await crossfadeTrackWavs({ trackPaths: [a, b], plan: built, outputPath: plain });

            const band = async (file, atSec, centre) => {
                const probed = await execFileAsync(
                    ffmpeg,
                    ["-hide_banner", "-nostats", "-ss", String(atSec), "-t", "1", "-i", file,
                     "-af", `bandpass=f=${centre}:width_type=h:w=25,astats=metadata=1:reset=0`,
                     "-f", "null", "-"],
                    { maxBuffer: 8 * 1024 * 1024 },
                );
                const log = String(probed.stderr || "");
                const hits = [...log.matchAll(/RMS level dB:\s*(-?[0-9.]+|-inf)/g)];
                const value = hits[hits.length - 1]?.[1];
                return value === "-inf" || value === undefined ? -120 : Number(value);
            };

            // The join runs 12 s to 20 s of the mix, so the hand-over sits at 16 s.
            // Compare each bassline against itself either side of the swap: a
            // bandpass skirt picks up the neighbouring tone at about -12 dB, so
            // absolute separation is a property of the probe, not of the mix.
            const before = 14;
            const after = 17;
            const outgoingDrop = (await band(swapped, before, 60)) - (await band(swapped, after, 60));
            const incomingRise = (await band(swapped, after, 110)) - (await band(swapped, before, 110));
            assert.ok(
                outgoingDrop > 10,
                `the outgoing bassline should leave at the swap, dropped ${outgoingDrop.toFixed(1)} dB`,
            );
            assert.ok(
                incomingRise > 10,
                `the incoming bassline should arrive at the swap, rose ${incomingRise.toFixed(1)} dB`,
            );

            // Without the swap both basslines simply cross-fade, so neither
            // leaves: that is the mud the swap exists to prevent.
            const plainDrop = (await band(plain, before, 60)) - (await band(plain, after, 60));
            assert.ok(
                plainDrop < outgoingDrop - 5,
                `a plain fade keeps both basslines, dropped ${plainDrop.toFixed(1)} dB`,
            );

            // And the low end holds its level across the hand-over.
            const lowBefore = await band(swapped, before, 60);
            const lowAfter = await band(swapped, after, 110);
            assert.ok(
                Math.abs(lowAfter - lowBefore) < 6,
                `the low end should keep its level through the hand-over: ${lowBefore.toFixed(1)} -> ${lowAfter.toFixed(1)}`,
            );
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    });
});
