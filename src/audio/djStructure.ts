/**
 * Structural analysis for a continuous DJ set (#191).
 *
 * A DJ does not mix an outro into an intro; they mix out of one track's core
 * and into the next track's core, on a phrase boundary. Finding those points
 * needs three things, which follow Zehren et al., "Automatic Detection of Cue
 * Points for DJ Mixing" (arXiv:2007.08411):
 *
 *   Rule 1 Novelty  - a switch point sits where rhythm, loudness, timbre or
 *                     harmony changes. Foote novelty: beat-synchronous
 *                     features, self-similarity matrix, checkerboard kernel.
 *   Rule 2 Sections - a switch point lands on the downbeat starting a period.
 *                     Dance music is 4/4 in phrases of powers of two bars, so
 *                     a 4-bar (16-beat) grid carries the candidates.
 *   Rule 3 Salience - the section after the switch has to stand on its own:
 *                     loud, and carrying its own drums.
 *
 * Transition length comes from the mix-to-track alignment study
 * (arXiv:2008.10267), which measures real DJ transitions at about 32 beats -
 * one dance-music phrase.
 *
 * Everything here runs on ffmpeg-decoded PCM; no new runtime dependency.
 */

import { spawn } from "child_process";
import { ffmpegBinary } from "./albumBake";
import { fftRadix2 } from "./beatmatch";

/** Nyquist at this rate still carries hi-hats, which mark EDM boundaries. */
export const STRUCTURE_RATE = 22050;
const FRAME = 1024;
const HOP = 256;

export const BEATS_PER_BAR = 4;
/** Rule 2: candidates sit on a 4-bar grid. */
export const PERIOD_BEATS = BEATS_PER_BAR * 4;
/** One dance-music phrase; the transition length real DJ mixes use. */
export const TRANSITION_BEATS = 32;
/** Fallback when a track cannot spare a full phrase. */
export const SHORT_TRANSITION_BEATS = 16;
/** Checkerboard kernel half-width, in beats. */
const NOVELTY_KERNEL_BEATS = 16;

export function structureFps(): number {
    return STRUCTURE_RATE / HOP;
}

export type TrackFeatures = {
    /** Half-wave-rectified flux per band: kick, body, hats. */
    fluxLow: Float64Array;
    fluxMid: Float64Array;
    fluxHigh: Float64Array;
    /** Broadband loudness. */
    rms: Float64Array;
    /** 12 pitch classes, frame-major. */
    chroma: Float64Array[];
    frames: number;
};

function hann(size: number): Float64Array {
    const w = new Float64Array(size);
    for (let i = 0; i < size; i += 1) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (size - 1));
    return w;
}

/** Bin index for a frequency at the analysis rate. */
function bin(hz: number): number {
    return Math.max(1, Math.min(FRAME / 2 - 1, Math.round((hz * FRAME) / STRUCTURE_RATE)));
}

export function extractFeatures(samples: Float32Array): TrackFeatures {
    const frames = Math.max(0, Math.floor((samples.length - FRAME) / HOP) + 1);
    const bins = FRAME / 2;
    const window = hann(FRAME);
    const real = new Float64Array(FRAME);
    const imag = new Float64Array(FRAME);
    let previous = new Float64Array(bins);

    const fluxLow = new Float64Array(frames);
    const fluxMid = new Float64Array(frames);
    const fluxHigh = new Float64Array(frames);
    const rms = new Float64Array(frames);
    const chroma: Float64Array[] = [];

    const lowEnd = bin(130);
    const midEnd = bin(2000);
    const chromaLow = bin(65);
    const chromaHigh = bin(2000);

    for (let f = 0; f < frames; f += 1) {
        const offset = f * HOP;
        let energy = 0;
        for (let i = 0; i < FRAME; i += 1) {
            const s = samples[offset + i];
            energy += s * s;
            real[i] = s * window[i];
            imag[i] = 0;
        }
        rms[f] = Math.sqrt(energy / FRAME);
        fftRadix2(real, imag);
        const magnitude = new Float64Array(bins);
        const pitch = new Float64Array(12);
        for (let b = 1; b < bins; b += 1) {
            const m = Math.sqrt(real[b] * real[b] + imag[b] * imag[b]);
            magnitude[b] = m;
            const rise = m - previous[b];
            if (rise > 0) {
                if (b <= lowEnd) fluxLow[f] += rise;
                else if (b <= midEnd) fluxMid[f] += rise;
                else fluxHigh[f] += rise;
            }
            if (b >= chromaLow && b <= chromaHigh) {
                const hz = (b * STRUCTURE_RATE) / FRAME;
                const semitone = Math.round(12 * Math.log2(hz / 440)) % 12;
                pitch[(semitone + 12) % 12] += m;
            }
        }
        chroma.push(pitch);
        previous = magnitude;
    }
    return { fluxLow, fluxMid, fluxHigh, rms, chroma, frames };
}

/**
 * Ellis dynamic-programming beat tracker: pick the beat sequence maximising
 * onset strength while staying near the known period. Survives the tempo drift
 * that breaks a fixed grid over a six minute track.
 */
export function trackBeats(onset: Float64Array, periodFrames: number): number[] {
    const n = onset.length;
    if (n < 4 || !(periodFrames > 1)) return [];
    let peak = 0;
    for (const v of onset) peak = Math.max(peak, v);
    if (peak <= 0) return [];
    const strength = new Float64Array(n);
    for (let i = 0; i < n; i += 1) strength[i] = onset[i] / peak;

    const tightness = 100;
    const score = new Float64Array(n);
    const previous = new Int32Array(n).fill(-1);
    const from = Math.max(1, Math.round(periodFrames / 2));
    const to = Math.max(from + 1, Math.round(periodFrames * 2));

    for (let t = 0; t < n; t += 1) {
        let best = -Infinity;
        let bestPrev = -1;
        for (let gap = from; gap <= to; gap += 1) {
            const p = t - gap;
            if (p < 0) break;
            const deviation = Math.log(gap / periodFrames);
            const candidate = score[p] - tightness * deviation * deviation;
            if (candidate > best) {
                best = candidate;
                bestPrev = p;
            }
        }
        if (bestPrev < 0) {
            score[t] = strength[t];
            previous[t] = -1;
        } else {
            score[t] = strength[t] + best;
            previous[t] = bestPrev;
        }
    }
    let end = 0;
    for (let t = Math.floor(n / 2); t < n; t += 1) if (score[t] > score[end]) end = t;
    const beats: number[] = [];
    for (let t = end; t >= 0; t = previous[t]) {
        beats.push(t);
        if (previous[t] < 0) break;
    }
    return beats.reverse();
}

/** Sum a sparse feature over each beat window. */
export function aggregateSum(feature: Float64Array, beats: number[]): Float64Array {
    const out = new Float64Array(Math.max(0, beats.length - 1));
    for (let i = 0; i < out.length; i += 1) {
        let sum = 0;
        for (let f = beats[i]; f < beats[i + 1] && f < feature.length; f += 1) sum += feature[f];
        out[i] = sum;
    }
    return out;
}

/** RMS-aggregate a dense feature over each beat window. */
export function aggregateRms(feature: Float64Array, beats: number[]): Float64Array {
    const out = new Float64Array(Math.max(0, beats.length - 1));
    for (let i = 0; i < out.length; i += 1) {
        let sum = 0;
        let count = 0;
        for (let f = beats[i]; f < beats[i + 1] && f < feature.length; f += 1) {
            sum += feature[f] * feature[f];
            count += 1;
        }
        out[i] = count ? Math.sqrt(sum / count) : 0;
    }
    return out;
}

function zscore(values: Float64Array): Float64Array {
    if (!values.length) return values;
    let mean = 0;
    for (const v of values) mean += v;
    mean /= values.length;
    let variance = 0;
    for (const v of values) variance += (v - mean) * (v - mean);
    const sd = Math.sqrt(variance / values.length) || 1;
    const out = new Float64Array(values.length);
    for (let i = 0; i < values.length; i += 1) out[i] = (values[i] - mean) / sd;
    return out;
}

/**
 * Foote novelty over a cosine self-similarity matrix of beat vectors, read
 * with a Gaussian-tapered checkerboard kernel. Peaks are section boundaries.
 */
export function footeNovelty(beatVectors: Float64Array[], kernelBeats = NOVELTY_KERNEL_BEATS): Float64Array {
    const n = beatVectors.length;
    const novelty = new Float64Array(n);
    if (n < kernelBeats * 2) return novelty;
    const norms = beatVectors.map((v) => {
        let sum = 0;
        for (const x of v) sum += x * x;
        return Math.sqrt(sum) || 1;
    });
    const similarity = (a: number, b: number): number => {
        const va = beatVectors[a];
        const vb = beatVectors[b];
        let dot = 0;
        for (let i = 0; i < va.length; i += 1) dot += va[i] * vb[i];
        return dot / (norms[a] * norms[b]);
    };
    const size = kernelBeats * 2;
    const kernel: number[][] = [];
    let kernelMass = 0;
    for (let a = 0; a < size; a += 1) {
        kernel.push([]);
        for (let b = 0; b < size; b += 1) {
            const da = (a - kernelBeats + 0.5) / kernelBeats;
            const db = (b - kernelBeats + 0.5) / kernelBeats;
            const taper = Math.exp(-4 * (da * da + db * db));
            const sign = (a < kernelBeats) === (b < kernelBeats) ? 1 : -1;
            kernel[a].push(sign * taper);
            kernelMass += taper;
        }
    }
    for (let i = kernelBeats; i < n - kernelBeats; i += 1) {
        let sum = 0;
        for (let a = 0; a < size; a += 1) {
            for (let b = 0; b < size; b += 1) {
                sum += kernel[a][b] * similarity(i - kernelBeats + a, i - kernelBeats + b);
            }
        }
        novelty[i] = sum;
    }
    // A track with no section changes leaves only rounding error behind;
    // normalising that would turn noise into a full-scale boundary.
    const maxValue = novelty.reduce((m, v) => Math.max(m, v), 0);
    if (maxValue <= kernelMass * 1e-3) return new Float64Array(n);
    for (let i = 0; i < n; i += 1) novelty[i] = Math.max(0, novelty[i] / maxValue);
    return novelty;
}

/**
 * Rule 2. Pick the phase of the 4-bar grid that best explains the novelty
 * peaks, so candidates land where sections actually start.
 */
export function periodPhase(novelty: Float64Array, periodBeats = PERIOD_BEATS): number {
    let bestPhase = 0;
    let bestScore = -Infinity;
    for (let phase = 0; phase < periodBeats; phase += 1) {
        let score = 0;
        for (let i = phase; i < novelty.length; i += periodBeats) score += novelty[i];
        if (score > bestScore) {
            bestScore = score;
            bestPhase = phase;
        }
    }
    return bestPhase;
}

export type BeatSalience = {
    /** Per-beat loudness, normalised to the track's loud sections. */
    energy: Float64Array;
    /** Per-beat kick-band onset strength, likewise normalised. */
    drums: Float64Array;
    /**
     * Per-beat tonal energy - bassline and melody rather than drums. Zehren
     * et al. run the salience test on the harmonic feature for this reason: a
     * trance intro still has a loud kick, so loudness alone cannot tell an
     * intro from a section that stands on its own.
     */
    harmonic: Float64Array;
};

/** Reference level for "as loud as this track gets", robust to outliers. */
function loudReference(values: Float64Array): number {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length * 0.75)] || 1;
}

export function beatSalience(
    energyPerBeat: Float64Array,
    lowFluxPerBeat: Float64Array,
    harmonicPerBeat: Float64Array,
): BeatSalience {
    const energyRef = loudReference(energyPerBeat);
    const drumRef = loudReference(lowFluxPerBeat);
    const harmonicRef = loudReference(harmonicPerBeat);
    const scale = (values: Float64Array, ref: number) => {
        const out = new Float64Array(values.length);
        for (let i = 0; i < values.length; i += 1) out[i] = ref > 0 ? values[i] / ref : 0;
        return out;
    };
    return {
        energy: scale(energyPerBeat, energyRef),
        drums: scale(lowFluxPerBeat, drumRef),
        harmonic: scale(harmonicPerBeat, harmonicRef),
    };
}

/** Rule 3: a run of beats that holds the floor on its own. */
export function isSalientRun(
    salience: BeatSalience,
    startBeat: number,
    lengthBeats: number,
    opts: { minEnergy?: number; minDrums?: number; minHarmonic?: number } = {},
): boolean {
    const minEnergy = opts.minEnergy ?? 0.8;
    const minDrums = opts.minDrums ?? 0.6;
    const minHarmonic = opts.minHarmonic ?? 0.8;
    if (startBeat < 0 || startBeat + lengthBeats > salience.energy.length) return false;
    let energy = 0;
    let drums = 0;
    let harmonic = 0;
    for (let i = startBeat; i < startBeat + lengthBeats; i += 1) {
        energy += salience.energy[i];
        drums += salience.drums[i];
        harmonic += salience.harmonic[i];
    }
    return (
        energy / lengthBeats >= minEnergy &&
        drums / lengthBeats >= minDrums &&
        harmonic / lengthBeats >= minHarmonic
    );
}

export type TrackStructure = {
    /** Beat onset times in milliseconds. */
    beatMs: number[];
    /** Offset of the 4-bar grid within the beat list. */
    phase: number;
    novelty: Float64Array;
    salience: BeatSalience;
    /** Beats per minute implied by the tracked grid. */
    griddedBpm: number;
};

export type CuePoints = {
    /** Beat index where the track enters the mix; its intro is cut. */
    cueInBeat: number;
    /** Beat where the fade-in completes - the first section that stands alone. */
    dropBeat: number;
    /** Beat index where the transition out begins; its outro is cut. */
    cueOutBeat: number;
    /** Length of the transition out of this track, in beats. */
    transitionBeats: number;
    cueInMs: number;
    cueOutMs: number;
    /** True when a salient core was actually found, rather than a fallback. */
    found: boolean;
};

/**
 * Rules 2 and 3 together: the first period boundary whose next phrase holds up
 * is the cue-in, and the last period boundary that still has a whole phrase of
 * core behind it is the cue-out.
 */
export function chooseCuePoints(
    structure: TrackStructure,
    opts: { transitionBeats?: number; keepIntro?: boolean; keepOutro?: boolean } = {},
): CuePoints {
    const beats = structure.beatMs.length;
    const transitionBeats = opts.transitionBeats ?? TRANSITION_BEATS;
    const atMs = (beat: number) => structure.beatMs[Math.max(0, Math.min(beats - 1, beat))] ?? 0;
    const grid: number[] = [];
    for (let i = structure.phase; i < beats; i += PERIOD_BEATS) grid.push(i);

    // The fade should finish as the incoming track's first real section lands,
    // so entry sits one phrase earlier: Zehren et al. note a DJ switches four
    // to eight bars before the next track shows any novelty.
    let dropBeat = 0;
    let foundIn = false;
    if (!opts.keepIntro) {
        for (const candidate of grid) {
            if (isSalientRun(structure.salience, candidate, transitionBeats)) {
                dropBeat = candidate;
                foundIn = true;
                break;
            }
        }
    }
    let cueInBeat = Math.max(0, dropBeat - transitionBeats);
    // Keep entry on the 4-bar grid even after stepping a phrase back.
    cueInBeat -= (cueInBeat - (structure.phase % PERIOD_BEATS) + PERIOD_BEATS) % PERIOD_BEATS;
    if (cueInBeat < 0) cueInBeat = 0;

    let cueOutBeat = Math.max(cueInBeat, beats - 1 - transitionBeats);
    let foundOut = false;
    if (!opts.keepOutro) {
        for (let i = grid.length - 1; i >= 0; i -= 1) {
            const candidate = grid[i];
            if (candidate <= cueInBeat) break;
            if (isSalientRun(structure.salience, candidate - transitionBeats, transitionBeats) &&
                isSalientRun(structure.salience, candidate, transitionBeats)) {
                cueOutBeat = candidate;
                foundOut = true;
                break;
            }
        }
    }
    if (cueOutBeat <= cueInBeat) cueOutBeat = Math.max(cueInBeat + transitionBeats, beats - 1 - transitionBeats);
    // Keep even the fallback on the 4-bar grid, so Rule 2 holds for every exit.
    const gridOffset = structure.phase % PERIOD_BEATS;
    cueOutBeat -= (cueOutBeat - gridOffset + PERIOD_BEATS) % PERIOD_BEATS;
    if (cueOutBeat <= cueInBeat) cueOutBeat = cueInBeat + transitionBeats;

    return {
        cueInBeat,
        dropBeat,
        cueOutBeat,
        transitionBeats,
        cueInMs: Math.round(atMs(cueInBeat)),
        cueOutMs: Math.round(atMs(cueOutBeat)),
        found: (opts.keepIntro || foundIn) && (opts.keepOutro || foundOut),
    };
}

function decodeTrack(filePath: string): Promise<Float32Array> {
    return new Promise((resolve, reject) => {
        const child = spawn(
            ffmpegBinary(),
            ["-v", "error", "-i", filePath, "-ac", "1", "-ar", String(STRUCTURE_RATE), "-f", "f32le", "-"],
            { stdio: ["ignore", "pipe", "pipe"] },
        );
        const chunks: Buffer[] = [];
        let stderr = "";
        child.stdout?.on("data", (c: Buffer) => chunks.push(c));
        child.stderr?.on("data", (c: Buffer) => {
            stderr += c.toString("utf8");
            if (stderr.length > 4000) stderr = stderr.slice(-4000);
        });
        child.on("error", (err) => reject(new Error(`Structure decode failed: ${err.message}`)));
        child.on("close", (code) => {
            if (code !== 0) {
                reject(new Error(`Structure decode failed: ffmpeg exited ${code}${stderr ? `: ${stderr.trim()}` : ""}`));
                return;
            }
            const buf = Buffer.concat(chunks);
            resolve(new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.length / 4)));
        });
    });
}

/** Build the beat grid, novelty curve and salience for one track. */
export function analyzeStructureFromSamples(samples: Float32Array, bpm: number): TrackStructure | null {
    const fps = structureFps();
    const features = extractFeatures(samples);
    if (features.frames < fps * 8) return null;
    const combined = new Float64Array(features.frames);
    for (let f = 0; f < features.frames; f += 1) {
        combined[f] = features.fluxLow[f] + features.fluxMid[f] + features.fluxHigh[f];
    }
    const periodFrames = (fps * 60) / bpm;
    const beatFrames = trackBeats(combined, periodFrames);
    if (beatFrames.length < PERIOD_BEATS * 4) return null;

    const energyPerBeat = aggregateRms(features.rms, beatFrames);
    const lowPerBeat = aggregateSum(features.fluxLow, beatFrames);
    const midPerBeat = aggregateSum(features.fluxMid, beatFrames);
    const highPerBeat = aggregateSum(features.fluxHigh, beatFrames);
    const beatCount = energyPerBeat.length;

    const chromaPerBeat: Float64Array[] = [];
    const harmonicPerBeat = new Float64Array(beatCount);
    for (let i = 0; i < beatCount; i += 1) {
        const acc = new Float64Array(12);
        let frames = 0;
        for (let f = beatFrames[i]; f < beatFrames[i + 1] && f < features.chroma.length; f += 1) {
            for (let p = 0; p < 12; p += 1) acc[p] += features.chroma[f][p];
            frames += 1;
        }
        if (frames) for (let p = 0; p < 12; p += 1) acc[p] /= frames;
        chromaPerBeat.push(acc);
        harmonicPerBeat[i] = acc.reduce((a, b) => a + b, 0);
    }

    const zLow = zscore(lowPerBeat);
    const zMid = zscore(midPerBeat);
    const zHigh = zscore(highPerBeat);
    const zEnergy = zscore(energyPerBeat);
    const beatVectors: Float64Array[] = [];
    for (let i = 0; i < beatCount; i += 1) {
        const vector = new Float64Array(16);
        vector[0] = zLow[i];
        vector[1] = zMid[i];
        vector[2] = zHigh[i];
        vector[3] = zEnergy[i];
        const chromaSum = chromaPerBeat[i].reduce((a, b) => a + b, 0) || 1;
        for (let p = 0; p < 12; p += 1) vector[4 + p] = chromaPerBeat[i][p] / chromaSum;
        beatVectors.push(vector);
    }

    const novelty = footeNovelty(beatVectors);
    const beatMs = beatFrames.map((f) => (f * HOP * 1000) / STRUCTURE_RATE);
    const spans: number[] = [];
    for (let i = 1; i < beatMs.length; i += 1) spans.push(beatMs[i] - beatMs[i - 1]);
    spans.sort((a, b) => a - b);
    const medianSpan = spans[Math.floor(spans.length / 2)] || 1;
    return {
        beatMs,
        phase: periodPhase(novelty),
        novelty,
        salience: beatSalience(energyPerBeat, lowPerBeat, harmonicPerBeat),
        griddedBpm: Math.round((60000 / medianSpan) * 10) / 10,
    };
}

export async function analyzeTrackStructure(filePath: string, bpm: number): Promise<TrackStructure | null> {
    if (!(bpm > 0)) return null;
    try {
        return analyzeStructureFromSamples(await decodeTrack(filePath), bpm);
    } catch {
        return null;
    }
}

export type SetTrackPlan = {
    /** Cue points for the mix plan, or null when analysis found no structure. */
    cue: { cueInMs: number; playMs: number } | null;
    /** What the analysis decided, for logging. */
    detail: CuePoints | null;
};

export type ContinuousSetPlan = {
    tracks: SetTrackPlan[];
    /** Per-join transition length in output time; null falls back to the default. */
    overlapsMs: Array<number | null>;
};

/**
 * Turn per-track structure into a continuous set: every track enters at its
 * cue-in and leaves one phrase after its cue-out, so intros and outros are cut
 * and each transition spans a whole phrase. The first track keeps its intro
 * and the last keeps its outro, because a set has to start and end somewhere.
 */
export function planContinuousSet(
    tracks: Array<{
        durationMs: number;
        structure: TrackStructure | null;
        /** `atempo` factor applied to this track, for output-time overlaps. */
        tempoRatio?: number;
    }>,
): ContinuousSetPlan {
    const last = tracks.length - 1;
    const plans: SetTrackPlan[] = [];
    const overlaps: Array<number | null> = [];

    for (let i = 0; i < tracks.length; i += 1) {
        const { durationMs, structure } = tracks[i];
        const ratio = tracks[i].tempoRatio && tracks[i].tempoRatio! > 0 ? tracks[i].tempoRatio! : 1;
        if (!structure || structure.beatMs.length < PERIOD_BEATS * 4) {
            plans.push({ cue: null, detail: null });
            if (i < last) overlaps.push(null);
            continue;
        }
        const beats = structure.beatMs.length;
        const roomy = beats > TRANSITION_BEATS * 4;
        const transitionBeats = roomy ? TRANSITION_BEATS : SHORT_TRANSITION_BEATS;
        const detail = chooseCuePoints(structure, {
            transitionBeats,
            keepIntro: i === 0,
            keepOutro: i === last,
        });
        const tailEnd = Math.min(beats - 1, detail.cueOutBeat + transitionBeats);
        const transitionSourceMs = Math.max(
            0,
            Math.round(structure.beatMs[tailEnd] - structure.beatMs[detail.cueOutBeat]),
        );
        const playMs =
            i === last
                ? Math.max(0, Math.round(durationMs - detail.cueInMs))
                : Math.max(0, Math.round(structure.beatMs[tailEnd] - detail.cueInMs));
        plans.push({ cue: playMs > 0 ? { cueInMs: detail.cueInMs, playMs } : null, detail });
        if (i < last) {
            overlaps.push(transitionSourceMs > 0 ? Math.round(transitionSourceMs / ratio) : null);
        }
    }
    return { tracks: plans, overlapsMs: overlaps };
}

const CONTINUOUS_SUFFIX = ":cm1";

export function wantContinuousMix(value: unknown): boolean {
    return value === true || value === "true";
}

export function withContinuousBakeKey(bakeKey: string, continuous: boolean): string {
    const stripped = stripContinuousBakeKey(bakeKey).bakeKey;
    return continuous ? `${stripped}${CONTINUOUS_SUFFIX}` : stripped;
}

export function stripContinuousBakeKey(bakeKey: string): { bakeKey: string; continuous: boolean } {
    if (bakeKey.endsWith(CONTINUOUS_SUFFIX)) {
        return { bakeKey: bakeKey.slice(0, -CONTINUOUS_SUFFIX.length), continuous: true };
    }
    return { bakeKey, continuous: false };
}
