/**
 * DJ joins for Listen bakes: overlap adjacent tracks so one capability URL
 * plays as a continuous set instead of a track list.
 *
 * What a DJ actually does at a join, in the order it matters:
 *   1. Cue past the dead air - a 6 s fade into 4 s of album silence is a gap.
 *   2. Match level - the louder track otherwise crushes the other mid-fade.
 *      Per-track gain from R128 integrated loudness is the same move as
 *      Traktor / rekordbox Auto Gain: gain, not compression.
 *   3. Fade equal-power (`qsin`), so the overlap keeps its level instead of
 *      dipping through the middle.
 *   4. Catch the overshoot on the mix bus with a true-peak limiter, the way a
 *      mixer's master limiter does.
 *
 * Tempo matching and phrase-aligned cue points are the next step (#142); this
 * module keeps the timeline arithmetic those will reuse.
 *
 * The bake key carries the overlap in whole seconds (`:xf6`) so a crossfaded
 * bake never reuses a hard-cut bake of the same tracks.
 */

import { spawn } from "child_process";
import { ffmpegBinary } from "./albumBake";

const CROSSFADE_SUFFIX_RE = /:xf(\d{1,2})$/;

export const CROSSFADE_MIN_SECONDS = 1;
export const CROSSFADE_MAX_SECONDS = 20;
export const CROSSFADE_DEFAULT_SECONDS = 6;

/** Streaming-style target; a club master sits hotter but VRChat players do not. */
export const DEFAULT_TARGET_LUFS = -14;
/** Auto gain stays a trim, never a rescue of a badly mastered file. */
export const MAX_GAIN_DB = 12;
/** Leave true-peak headroom so the summed overlap does not clip. */
export const TRUE_PEAK_CEILING_DB = -1;

/** Overlap may never eat more than this share of the shorter neighbour. */
const MAX_OVERLAP_SHARE = 0.45;
/** acrossfade needs a positive duration, so a fully clamped join stays legal. */
const MIN_OVERLAP_MS = 1;
/** Never cue-trim a track down to a stub. */
const MIN_TRIMMED_MS = 1000;

/**
 * Bass swap crossover. A DJ hands the low end over in one move rather than
 * letting two basslines fade across each other, which is mud.
 */
export const BASS_CROSSOVER_HZ = 180;
/** How long the low end takes to change hands. */
const BASS_SWAP_RAMP_SEC = 0.35;

export function defaultCrossfadeSeconds(): number {
    const raw = parseInt(process.env.CROSSFADE_SECONDS || "", 10);
    if (!Number.isFinite(raw)) return CROSSFADE_DEFAULT_SECONDS;
    return clampCrossfadeSeconds(raw);
}

export function targetLufs(): number {
    const raw = Number(process.env.DJ_TARGET_LUFS || "");
    if (!Number.isFinite(raw) || raw > -5 || raw < -30) return DEFAULT_TARGET_LUFS;
    return raw;
}

export function clampCrossfadeSeconds(seconds: number): number {
    const rounded = Math.round(seconds);
    if (!Number.isFinite(rounded)) return CROSSFADE_DEFAULT_SECONDS;
    return Math.min(CROSSFADE_MAX_SECONDS, Math.max(CROSSFADE_MIN_SECONDS, rounded));
}

/**
 * `crossfade: true` takes the operator default, a number picks the overlap in
 * seconds, anything else means a hard-cut bake.
 */
export function crossfadeSecondsFromRequest(value: unknown): number {
    if (value === true || value === "true") return defaultCrossfadeSeconds();
    if (value === false || value == null || value === "" || value === "false") return 0;
    const seconds = typeof value === "number" ? value : Number(value);
    if (!Number.isFinite(seconds) || seconds <= 0) return 0;
    return clampCrossfadeSeconds(seconds);
}

export function withCrossfadeBakeKey(bakeKey: string, seconds: number): string {
    const stripped = stripCrossfadeBakeKey(bakeKey).bakeKey;
    if (!(seconds > 0)) return stripped;
    return `${stripped}:xf${clampCrossfadeSeconds(seconds)}`;
}

export function stripCrossfadeBakeKey(bakeKey: string): { bakeKey: string; crossfadeMs: number } {
    const match = CROSSFADE_SUFFIX_RE.exec(bakeKey);
    if (!match) return { bakeKey, crossfadeMs: 0 };
    const seconds = clampCrossfadeSeconds(Number(match[1]));
    return { bakeKey: bakeKey.slice(0, -match[0].length), crossfadeMs: seconds * 1000 };
}

export type DjTrackAnalysis = {
    durationMs: number;
    headSilenceMs?: number;
    tailSilenceMs?: number;
    /** EBU R128 integrated loudness; null when the probe could not measure it. */
    integratedLufs?: number | null;
    truePeakDb?: number | null;
    /** `atempo` factor from beatmatching; 1 or absent leaves the tempo alone. */
    tempoRatio?: number;
    /**
     * Structural cue-in offset (#191). When set it replaces the silence trim:
     * the track enters the mix here rather than at its first audible sample.
     */
    cueInMs?: number;
    /** Playable length from the cue-in point, in source time. */
    playMs?: number;
};

export type DjInput = {
    /** Cue-in offset in the source file. */
    startMs: number;
    /** Playable length after cue trim, in source time (before any stretch). */
    durationMs: number;
    gainDb: number;
    /** `atempo` factor; 1 plays the track at its own tempo. */
    tempoRatio: number;
};

/** Source seconds become `source / ratio` seconds of set once stretched. */
export function stretchedMs(input: DjInput): number {
    const ratio = input.tempoRatio > 0 ? input.tempoRatio : 1;
    return Math.round(input.durationMs / ratio);
}

export type DjMixPlan = {
    inputs: DjInput[];
    /** One overlap per join, so `inputs.length - 1` entries. */
    overlapsMs: number[];
    /** Screen time per track on the mixed timeline. */
    stillDurationsMs: number[];
    totalMs: number;
};

function cueTrim(track: DjTrackAnalysis): { startMs: number; durationMs: number } {
    const duration = track.durationMs > 0 ? Math.round(track.durationMs) : 0;
    // Structural cue points win: they already skip the intro and the outro.
    if (track.cueInMs != null && track.playMs != null && track.playMs >= MIN_TRIMMED_MS) {
        const startMs = Math.max(0, Math.round(track.cueInMs));
        const available = duration > 0 ? Math.max(0, duration - startMs) : Math.round(track.playMs);
        return { startMs, durationMs: Math.min(Math.round(track.playMs), available) };
    }
    const head = Math.max(0, Math.round(track.headSilenceMs || 0));
    const tail = Math.max(0, Math.round(track.tailSilenceMs || 0));
    const trimmed = duration - head - tail;
    if (duration <= 0 || trimmed < MIN_TRIMMED_MS) {
        return { startMs: 0, durationMs: duration };
    }
    return { startMs: head, durationMs: trimmed };
}

/**
 * Auto gain toward the target. Modern masters already sit near 0 dBTP, so
 * capping the gain at the peak ceiling would cancel most of the correction -
 * the true-peak limiter on the mix bus catches the overshoot instead.
 */
export function autoGainDb(track: DjTrackAnalysis, target = DEFAULT_TARGET_LUFS): number {
    const loudness = track.integratedLufs;
    if (typeof loudness !== "number" || !Number.isFinite(loudness) || loudness <= -70) return 0;
    const gain = Math.min(MAX_GAIN_DB, Math.max(-MAX_GAIN_DB, target - loudness));
    return Math.round(gain * 10) / 10;
}

/** Linear amplitude of the true-peak ceiling, for `alimiter`. */
export function truePeakLimit(): number {
    return Math.round(Math.pow(10, TRUE_PEAK_CEILING_DB / 20) * 1000) / 1000;
}

/** Only a positive gain can push the mix past the ceiling. */
export function needsLimiter(inputs: DjInput[]): boolean {
    return inputs.some((input) => input.gainDb > 0);
}

/**
 * One overlap per join, clamped so neither neighbour is swallowed. A track with
 * an unknown duration keeps the requested overlap and lets ffmpeg complain.
 */
export function crossfadeOverlapsMs(durationsMs: number[], requestedMs: number): number[] {
    if (durationsMs.length < 2 || !(requestedMs > 0)) return [];
    const overlaps: number[] = [];
    for (let i = 0; i < durationsMs.length - 1; i += 1) {
        const a = durationsMs[i];
        const b = durationsMs[i + 1];
        if (!(a > 0) || !(b > 0)) {
            overlaps.push(requestedMs);
            continue;
        }
        const limit = Math.floor(MAX_OVERLAP_SHARE * Math.min(a, b));
        overlaps.push(Math.max(MIN_OVERLAP_MS, Math.min(requestedMs, limit)));
    }
    return overlaps;
}

/** Keep caller-supplied overlaps inside the same guard rails. */
export function clampOverlaps(durationsMs: number[], overlapsMs: number[]): number[] {
    return overlapsMs.map((wanted, i) => {
        const a = durationsMs[i];
        const b = durationsMs[i + 1];
        if (!(a > 0) || !(b > 0)) return Math.max(MIN_OVERLAP_MS, Math.round(wanted));
        const limit = Math.floor(MAX_OVERLAP_SHARE * Math.min(a, b));
        return Math.max(MIN_OVERLAP_MS, Math.min(Math.round(wanted), limit));
    });
}

export function crossfadeTotalMs(durationsMs: number[], overlapsMs: number[]): number {
    const played = durationsMs.reduce((sum, n) => sum + (n > 0 ? n : 0), 0);
    const overlapped = overlapsMs.reduce((sum, n) => sum + (n > 0 ? n : 0), 0);
    return Math.max(0, played - overlapped);
}

/**
 * Per-track screen time on the mixed timeline. The still (or HUD row) switches
 * at the middle of each overlap, so the art changes while the two tracks are
 * level with each other.
 */
export function crossfadeStillDurationsMs(durationsMs: number[], overlapsMs: number[]): number[] {
    return durationsMs.map((duration, i) => {
        const played = duration > 0 ? duration : 0;
        const before = overlapsMs[i - 1] > 0 ? overlapsMs[i - 1] : 0;
        const after = overlapsMs[i] > 0 ? overlapsMs[i] : 0;
        return Math.max(0, Math.round(played - before / 2 - after / 2));
    });
}

export function planDjMix(opts: {
    tracks: DjTrackAnalysis[];
    requestedOverlapMs: number;
    target?: number;
    /** Per-join overlap in output time; set by phrase-aligned transitions. */
    overlapsMs?: number[];
}): DjMixPlan {
    const target = typeof opts.target === "number" ? opts.target : DEFAULT_TARGET_LUFS;
    const inputs: DjInput[] = opts.tracks.map((track) => {
        const { startMs, durationMs } = cueTrim(track);
        return {
            startMs,
            durationMs,
            gainDb: autoGainDb(track, target),
            tempoRatio: track.tempoRatio && track.tempoRatio > 0 ? track.tempoRatio : 1,
        };
    });
    const playable = inputs.map(stretchedMs);
    const overlapsMs =
        opts.overlapsMs && opts.overlapsMs.length === Math.max(0, inputs.length - 1)
            ? clampOverlaps(playable, opts.overlapsMs)
            : crossfadeOverlapsMs(playable, opts.requestedOverlapMs);
    return {
        inputs,
        overlapsMs,
        stillDurationsMs: crossfadeStillDurationsMs(playable, overlapsMs),
        totalMs: crossfadeTotalMs(playable, overlapsMs),
    };
}

function overlapSeconds(overlapMs: number): string {
    const sec = Math.max(MIN_OVERLAP_MS, overlapMs) / 1000;
    return String(Math.round(sec * 1000) / 1000);
}

/**
 * Window in which this track owns the low end, in its own post-stretch time.
 * The hand-over sits at the middle of each transition, which is where a DJ
 * moves the LOW knob.
 */
export function bassWindowSec(
    inputs: DjInput[],
    overlapsMs: number[],
    index: number,
): { fromSec: number | null; toSec: number | null } {
    const incoming = index > 0 ? (overlapsMs[index - 1] || 0) / 2000 : null;
    const outgoing =
        index < inputs.length - 1
            ? stretchedMs(inputs[index]) / 1000 - (overlapsMs[index] || 0) / 2000
            : null;
    return { fromSec: incoming, toSec: outgoing };
}

/**
 * Gain expression for one track's low band. `volume` evaluates it per frame, so
 * no runtime commands are needed - and command targeting by filter instance is
 * silently ignored by this ffmpeg anyway, which would have made every track
 * swap at once.
 */
export function bassGainExpression(window: { fromSec: number | null; toSec: number | null }): string {
    const ramp = BASS_SWAP_RAMP_SEC;
    const factors: string[] = [];
    if (window.fromSec != null) {
        factors.push(`min(1,max(0,(t-${window.fromSec.toFixed(3)})/${ramp}))`);
    }
    if (window.toSec != null) {
        factors.push(`min(1,max(0,(${window.toSec.toFixed(3)}-t)/${ramp}))`);
    }
    return factors.length ? factors.join("*") : "1";
}

/** Chained equal-power crossfades; `qsin` keeps the join from dipping in level. */
export function buildCrossfadeFilter(
    inputs: DjInput[],
    overlapsMs: number[],
    opts: { bassSwap?: boolean } = {},
): string {
    if (inputs.length < 2) throw new Error("Crossfade needs at least two tracks");
    const limited = needsLimiter(inputs);
    const sumLabel = limited ? "[sum]" : "[mix]";
    const steps: string[] = [];

    const prepare = (input: DjInput, i: number): string[] => {
        const stage = [`volume=${input.gainDb}dB`];
        // Rubber Band over atempo: it is the stretcher DJ software uses, and the
        // bundled ffmpeg already carries the filter.
        if (input.tempoRatio !== 1) stage.push(`rubberband=tempo=${input.tempoRatio}`);
        return stage;
    };

    if (!opts.bassSwap) {
        inputs.forEach((input, i) => {
            steps.push(`[${i}:a]${prepare(input, i).join(",")}[g${i}]`);
        });
        let left = "[g0]";
        for (let i = 1; i < inputs.length; i += 1) {
            const label = i === inputs.length - 1 ? sumLabel : `[xf${i}]`;
            steps.push(
                `${left}[g${i}]acrossfade=d=${overlapSeconds(overlapsMs[i - 1])}:c1=qsin:c2=qsin${label}`,
            );
            left = label;
        }
    } else {
        // Two parallel chains. The highs cross equal-power; the lows cross at
        // unity (`nofade`) because the per-track window already decides which
        // single track owns them, so the low end never doubles or dips.
        const crossover = `${BASS_CROSSOVER_HZ}`;
        inputs.forEach((input, i) => {
            steps.push(`[${i}:a]${prepare(input, i).join(",")},asplit=2[hiRaw${i}][loRaw${i}]`);
            steps.push(
                `[hiRaw${i}]highpass=f=${crossover}:poles=2,highpass=f=${crossover}:poles=2[hi${i}]`,
            );
            const expression = bassGainExpression(bassWindowSec(inputs, overlapsMs, i));
            steps.push(
                `[loRaw${i}]lowpass=f=${crossover}:poles=2,lowpass=f=${crossover}:poles=2,` +
                    `volume=volume='${expression}':eval=frame[lo${i}]`,
            );
        });
        let high = "[hi0]";
        let low = "[lo0]";
        for (let i = 1; i < inputs.length; i += 1) {
            const last = i === inputs.length - 1;
            const highLabel = last ? "[hiMix]" : `[hx${i}]`;
            const lowLabel = last ? "[loMix]" : `[lx${i}]`;
            const d = overlapSeconds(overlapsMs[i - 1]);
            steps.push(`${high}[hi${i}]acrossfade=d=${d}:c1=qsin:c2=qsin${highLabel}`);
            steps.push(`${low}[lo${i}]acrossfade=d=${d}:c1=nofade:c2=nofade${lowLabel}`);
            high = highLabel;
            low = lowLabel;
        }
        steps.push(`${high}${low}amix=inputs=2:normalize=0${sumLabel}`);
    }

    if (limited) {
        steps.push(
            `[sum]alimiter=limit=${truePeakLimit()}:attack=5:release=50:level=0[mix]`,
        );
    }
    return steps.join(";");
}

function secondsArg(ms: number): string {
    return String(Math.max(0, Math.round(ms)) / 1000);
}

export function buildCrossfadeAudioArgs(opts: {
    trackPaths: string[];
    plan: DjMixPlan;
    outputPath: string;
    bassSwap?: boolean;
}): string[] {
    if (opts.trackPaths.length !== opts.plan.inputs.length) {
        throw new Error("Crossfade plan does not match the track list");
    }
    const inputs: string[] = [];
    opts.plan.inputs.forEach((input, i) => {
        if (input.startMs > 0) inputs.push("-ss", secondsArg(input.startMs));
        if (input.durationMs > 0) inputs.push("-t", secondsArg(input.durationMs));
        inputs.push("-i", opts.trackPaths[i]);
    });
    return [
        "-y",
        ...inputs,
        "-filter_complex",
        buildCrossfadeFilter(opts.plan.inputs, opts.plan.overlapsMs, { bassSwap: opts.bassSwap }),
        "-map",
        "[mix]",
        "-ac",
        "2",
        "-ar",
        "44100",
        "-c:a",
        "pcm_s16le",
        "-progress",
        "pipe:1",
        "-nostats",
        opts.outputPath,
    ];
}

type CrossfadeProgressFn = (info: { outTimeMs: number }) => void;

function runCrossfade(args: string[], onProgress?: CrossfadeProgressFn): Promise<void> {
    return new Promise((resolve, reject) => {
        const child = spawn(ffmpegBinary(), args, { stdio: ["ignore", "pipe", "pipe"] });
        let stderr = "";
        let buf = "";
        child.stdout?.on("data", (chunk: Buffer) => {
            if (!onProgress) return;
            buf += chunk.toString("utf8");
            const lines = buf.split(/\r?\n/);
            buf = lines.pop() || "";
            for (const line of lines) {
                const trimmed = line.trim();
                if (!trimmed.startsWith("out_time_us=") && !trimmed.startsWith("out_time_ms=")) continue;
                const us = Number(trimmed.slice(trimmed.indexOf("=") + 1));
                if (!Number.isFinite(us) || us < 0) continue;
                onProgress({ outTimeMs: us / 1000 });
            }
        });
        child.stderr?.on("data", (chunk: Buffer) => {
            stderr += chunk.toString("utf8");
            if (stderr.length > 8000) stderr = stderr.slice(-8000);
        });
        child.on("error", (err) => reject(new Error(`Crossfade failed: ${err.message}`)));
        child.on("close", (code) => {
            if (code === 0) {
                resolve();
                return;
            }
            reject(new Error(`Crossfade failed: ffmpeg exited ${code}${stderr ? `: ${stderr.trim()}` : ""}`));
        });
    });
}

/** Render the ordered WAVs into one cue-trimmed, level-matched, crossfaded WAV. */
export async function crossfadeTrackWavs(opts: {
    trackPaths: string[];
    plan: DjMixPlan;
    outputPath: string;
    bassSwap?: boolean;
    onProgress?: CrossfadeProgressFn;
}): Promise<void> {
    if (opts.trackPaths.length < 2) throw new Error("Crossfade needs at least two tracks");
    await runCrossfade(
        buildCrossfadeAudioArgs({
            trackPaths: opts.trackPaths,
            plan: opts.plan,
            outputPath: opts.outputPath,
            bassSwap: opts.bassSwap,
        }),
        opts.onProgress,
    );
}
