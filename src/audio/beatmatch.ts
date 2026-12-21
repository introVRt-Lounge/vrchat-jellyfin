/**
 * Tempo matching for DJ joins (#142). A crossfade between unmatched tempos
 * still sounds like a radio edit, so the incoming track is stretched onto the
 * outgoing track's tempo before the overlap.
 *
 * The analysis runs here rather than through librosa or madmom so the Docker
 * image keeps exactly one audio dependency (ffmpeg): decode a window to mono
 * PCM, take a spectral-flux onset envelope, then score candidate tempos by
 * autocorrelation under a log-normal prior - the classic Ellis estimator.
 * Phrase and downbeat alignment need a stronger beat tracker and stay out.
 *
 * `atempo` does the stretch, so pitch is preserved: a matched track sounds
 * faster, not transposed.
 */

import { spawn } from "child_process";
import { ffmpegBinary } from "./albumBake";

const BEATMATCH_SUFFIX = ":bm1";

/** Stretch past this and the track audibly changes character. */
export const MAX_TEMPO_SHIFT = 0.08;
/** Below this the tempo estimate is noise; the track plays unstretched. */
export const MIN_TEMPO_CONFIDENCE = 0.1;
/** Two estimates this close describe the same tempo. */
const TEMPO_AGREEMENT = 0.025;

export const MIN_BPM = 60;
export const MAX_BPM = 200;
/** DJ-typical centre of the prior; keeps the estimator off octave errors. */
const BPM_PRIOR_CENTRE = 125;
const BPM_PRIOR_WIDTH = 0.55;

/** Analysis rate. 11025 Hz keeps every drum transient that matters. */
export const ANALYSIS_RATE = 11025;
const FRAME_SIZE = 512;
const HOP_SIZE = 128;
/** One window; several of them have to agree before a track is stretched. */
const ANALYSIS_WINDOW_SEC = 30;
/** Where in the track the windows are taken from. */
const ANALYSIS_POSITIONS = [0.2, 0.45, 0.7];

export function wantBeatmatch(value: unknown): boolean {
    return value === true || value === "true";
}

export function withBeatmatchBakeKey(bakeKey: string, beatmatch: boolean): string {
    const stripped = stripBeatmatchBakeKey(bakeKey).bakeKey;
    return beatmatch ? `${stripped}${BEATMATCH_SUFFIX}` : stripped;
}

export function stripBeatmatchBakeKey(bakeKey: string): { bakeKey: string; beatmatch: boolean } {
    if (bakeKey.endsWith(BEATMATCH_SUFFIX)) {
        return { bakeKey: bakeKey.slice(0, -BEATMATCH_SUFFIX.length), beatmatch: true };
    }
    return { bakeKey, beatmatch: false };
}

export type TempoEstimate = {
    bpm: number | null;
    /**
     * 0 to 1. Normalised autocorrelation at the chosen period, scaled by how
     * many analysis windows agreed on it.
     */
    confidence: number;
};

/** In-place iterative radix-2 FFT over interleaved real/imaginary arrays. */
export function fftRadix2(real: Float64Array, imag: Float64Array): void {
    const n = real.length;
    if (n !== imag.length || (n & (n - 1)) !== 0) {
        throw new Error("FFT needs a power-of-two buffer");
    }
    for (let i = 1, j = 0; i < n; i += 1) {
        let bit = n >> 1;
        for (; j & bit; bit >>= 1) j ^= bit;
        j ^= bit;
        if (i < j) {
            const tr = real[i];
            real[i] = real[j];
            real[j] = tr;
            const ti = imag[i];
            imag[i] = imag[j];
            imag[j] = ti;
        }
    }
    for (let len = 2; len <= n; len <<= 1) {
        const angle = (-2 * Math.PI) / len;
        const wr = Math.cos(angle);
        const wi = Math.sin(angle);
        for (let i = 0; i < n; i += len) {
            let cr = 1;
            let ci = 0;
            for (let k = 0; k < len / 2; k += 1) {
                const ar = real[i + k];
                const ai = imag[i + k];
                const br = real[i + k + len / 2] * cr - imag[i + k + len / 2] * ci;
                const bi = real[i + k + len / 2] * ci + imag[i + k + len / 2] * cr;
                real[i + k] = ar + br;
                imag[i + k] = ai + bi;
                real[i + k + len / 2] = ar - br;
                imag[i + k + len / 2] = ai - bi;
                const nextCr = cr * wr - ci * wi;
                ci = cr * wi + ci * wr;
                cr = nextCr;
            }
        }
    }
}

export function envelopeFps(sampleRate = ANALYSIS_RATE): number {
    return sampleRate / HOP_SIZE;
}

/**
 * Half-wave-rectified spectral flux: how much energy appeared since the last
 * frame. Percussive onsets dominate it, which is what a beat grid needs.
 */
export function onsetEnvelope(samples: Float32Array): Float64Array {
    const frames = Math.max(0, Math.floor((samples.length - FRAME_SIZE) / HOP_SIZE) + 1);
    if (frames <= 1) return new Float64Array(0);
    const window = new Float64Array(FRAME_SIZE);
    for (let i = 0; i < FRAME_SIZE; i += 1) {
        window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FRAME_SIZE - 1));
    }
    const bins = FRAME_SIZE / 2;
    let previous = new Float64Array(bins);
    const flux = new Float64Array(frames);
    const real = new Float64Array(FRAME_SIZE);
    const imag = new Float64Array(FRAME_SIZE);
    for (let f = 0; f < frames; f += 1) {
        const offset = f * HOP_SIZE;
        for (let i = 0; i < FRAME_SIZE; i += 1) {
            real[i] = samples[offset + i] * window[i];
            imag[i] = 0;
        }
        fftRadix2(real, imag);
        let sum = 0;
        const current = new Float64Array(bins);
        for (let b = 0; b < bins; b += 1) {
            const magnitude = Math.sqrt(real[b] * real[b] + imag[b] * imag[b]);
            current[b] = magnitude;
            const rise = magnitude - previous[b];
            if (rise > 0) sum += rise;
        }
        flux[f] = sum;
        previous = current;
    }
    return flux;
}

/** Zero-mean, unit-variance envelope so autocorrelation reads as correlation. */
function standardize(values: Float64Array): Float64Array {
    if (!values.length) return values;
    let mean = 0;
    for (const value of values) mean += value;
    mean /= values.length;
    let variance = 0;
    for (const value of values) variance += (value - mean) * (value - mean);
    variance /= values.length;
    const sd = Math.sqrt(variance) || 1;
    const out = new Float64Array(values.length);
    for (let i = 0; i < values.length; i += 1) out[i] = (values[i] - mean) / sd;
    return out;
}

function autocorrelation(values: Float64Array, maxLag: number): Float64Array {
    const out = new Float64Array(maxLag + 1);
    for (let lag = 0; lag <= maxLag; lag += 1) {
        let sum = 0;
        for (let i = lag; i < values.length; i += 1) sum += values[i] * values[i - lag];
        out[lag] = sum / Math.max(1, values.length - lag);
    }
    return out;
}

function interpolate(values: Float64Array, position: number): number {
    if (position <= 0) return values[0] || 0;
    const low = Math.floor(position);
    if (low >= values.length - 1) return values[values.length - 1] || 0;
    const frac = position - low;
    return values[low] * (1 - frac) + values[low + 1] * frac;
}

/** Keeps the estimator from locking onto a half or double tempo. */
export function bpmPrior(bpm: number): number {
    const octaves = Math.log2(bpm / BPM_PRIOR_CENTRE) / BPM_PRIOR_WIDTH;
    return Math.exp(-0.5 * octaves * octaves);
}

export function estimateTempoFromEnvelope(envelope: Float64Array, fps: number): TempoEstimate {
    if (envelope.length < fps * 4) return { bpm: null, confidence: 0 };
    const standardized = standardize(envelope);
    const maxLag = Math.min(standardized.length - 1, Math.ceil((fps * 60) / MIN_BPM) + 2);
    if (maxLag < 4) return { bpm: null, confidence: 0 };
    const ac = autocorrelation(standardized, maxLag);

    let bestBpm = 0;
    let bestScore = -Infinity;
    let found = false;
    for (let bpm = MIN_BPM; bpm <= MAX_BPM; bpm += 0.25) {
        const lag = (fps * 60) / bpm;
        if (lag > maxLag) continue;
        const score = interpolate(ac, lag) * bpmPrior(bpm);
        found = true;
        if (score > bestScore) {
            bestScore = score;
            bestBpm = bpm;
        }
    }
    if (!found || bestScore <= 0) return { bpm: null, confidence: 0 };
    // ac(0) is the envelope variance, so this reads as a plain correlation.
    const strength = ac[0] > 0 ? interpolate(ac, (fps * 60) / bestBpm) / ac[0] : 0;
    return {
        bpm: Math.round(bestBpm * 10) / 10,
        confidence: Math.max(0, Math.round(strength * 1000) / 1000),
    };
}

/**
 * One window can lock onto a fill or a vocal loop. Keep the tempo the most
 * windows agree on and let disagreement cost confidence, so an inconsistent
 * track is left unstretched rather than stretched onto a guess.
 */
export function combineTempoEstimates(estimates: TempoEstimate[]): TempoEstimate {
    const usable = estimates.filter((e): e is TempoEstimate & { bpm: number } => e.bpm != null);
    if (!usable.length) return { bpm: null, confidence: 0 };
    let best: { bpm: number; confidence: number } | null = null;
    for (const candidate of usable) {
        const agreed = usable.filter(
            (other) => Math.abs(other.bpm / candidate.bpm - 1) <= TEMPO_AGREEMENT,
        );
        const bpms = agreed.map((e) => e.bpm).sort((a, b) => a - b);
        const median = bpms[Math.floor(bpms.length / 2)];
        const strength = agreed.reduce((sum, e) => sum + e.confidence, 0) / agreed.length;
        const confidence = (strength * agreed.length) / estimates.length;
        if (!best || confidence > best.confidence) {
            best = { bpm: Math.round(median * 10) / 10, confidence: Math.round(confidence * 1000) / 1000 };
        }
    }
    return best || { bpm: null, confidence: 0 };
}

function decodeAnalysisWindow(filePath: string, startSec: number, durationSec: number): Promise<Float32Array> {
    return new Promise((resolve, reject) => {
        const child = spawn(
            ffmpegBinary(),
            [
                "-v",
                "error",
                "-ss",
                String(Math.max(0, startSec)),
                "-t",
                String(Math.max(1, durationSec)),
                "-i",
                filePath,
                "-ac",
                "1",
                "-ar",
                String(ANALYSIS_RATE),
                "-f",
                "f32le",
                "-",
            ],
            { stdio: ["ignore", "pipe", "pipe"] },
        );
        const chunks: Buffer[] = [];
        let stderr = "";
        child.stdout?.on("data", (chunk: Buffer) => chunks.push(chunk));
        child.stderr?.on("data", (chunk: Buffer) => {
            stderr += chunk.toString("utf8");
            if (stderr.length > 4000) stderr = stderr.slice(-4000);
        });
        child.on("error", (err) => reject(new Error(`Tempo decode failed: ${err.message}`)));
        child.on("close", (code) => {
            if (code !== 0) {
                reject(new Error(`Tempo decode failed: ffmpeg exited ${code}${stderr ? `: ${stderr.trim()}` : ""}`));
                return;
            }
            const buf = Buffer.concat(chunks);
            const usable = buf.length - (buf.length % 4);
            resolve(new Float32Array(buf.buffer, buf.byteOffset, usable / 4));
        });
    });
}

/** Sample a few windows past the intro, where the groove is settled. */
export async function analyzeTrackTempo(
    filePath: string,
    durationMs: number,
): Promise<TempoEstimate> {
    const durationSec = durationMs > 0 ? durationMs / 1000 : 0;
    const window = Math.min(ANALYSIS_WINDOW_SEC, durationSec || ANALYSIS_WINDOW_SEC);
    const starts = durationSec > window * 2
        ? ANALYSIS_POSITIONS.map((at) => Math.min(durationSec * at, durationSec - window))
        : [0];
    const estimates: TempoEstimate[] = [];
    for (const start of starts) {
        try {
            const samples = await decodeAnalysisWindow(filePath, start, window);
            estimates.push(estimateTempoFromEnvelope(onsetEnvelope(samples), envelopeFps()));
        } catch {
            estimates.push({ bpm: null, confidence: 0 });
        }
    }
    return combineTempoEstimates(estimates);
}

export type TempoMatch = {
    /** `atempo` factor for this track; 1 leaves it alone. */
    ratio: number;
    /** Tempo this track plays at after the stretch; null when it was unreadable. */
    effectiveBpm: number | null;
};

function usableBpm(estimate: TempoEstimate | undefined): number | null {
    if (!estimate || estimate.bpm == null) return null;
    if (!(estimate.bpm >= MIN_BPM && estimate.bpm <= MAX_BPM)) return null;
    if (!(estimate.confidence >= MIN_TEMPO_CONFIDENCE)) return null;
    return estimate.bpm;
}

/**
 * Match each incoming track to the tempo already playing, clamped so no track
 * is stretched past recognition. Half and double time count as matched - a
 * 85 BPM track sits under a 170 BPM set without touching it, which is how a DJ
 * reads the same grid.
 */
export function planTempoRatios(
    estimates: Array<TempoEstimate | undefined>,
    maxShift = MAX_TEMPO_SHIFT,
): TempoMatch[] {
    const matches: TempoMatch[] = [];
    let target: number | null = null;
    for (let i = 0; i < estimates.length; i += 1) {
        const bpm = usableBpm(estimates[i]);
        if (bpm == null) {
            // An unread track plays as it is and leaves the target where it was,
            // so the next readable track still matches the tempo of the set.
            matches.push({ ratio: 1, effectiveBpm: null });
            continue;
        }
        if (target == null) {
            matches.push({ ratio: 1, effectiveBpm: bpm });
            target = bpm;
            continue;
        }
        let best = 1;
        let bestDistance = Infinity;
        for (const candidate of [target, target / 2, target * 2]) {
            const ratio = candidate / bpm;
            const distance = Math.abs(ratio - 1);
            if (distance <= maxShift && distance < bestDistance) {
                best = ratio;
                bestDistance = distance;
            }
        }
        const ratio = Math.round(best * 10000) / 10000;
        const effectiveBpm = Math.round(bpm * ratio * 10) / 10;
        matches.push({ ratio, effectiveBpm });
        target = effectiveBpm;
    }
    return matches;
}
