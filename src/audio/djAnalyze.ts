/**
 * Beat, tempo and key analysis for DJ joins (#201).
 *
 * The analysis itself is not ours: madmom's RNN + DBN downbeat tracker and
 * librosa run behind a LAN service (`scripts/dj-analyze-server.py`), the same
 * shape as the lumibake visual baker. An in-house autocorrelation search read
 * two tracks 2.1 BPM apart as identical, which puts the kicks over 200 ms apart
 * by the end of a transition.
 *
 * What lives here is the arithmetic on top: fitting a uniform grid to the
 * tracked beats, choosing phrase-aligned cue points, and deciding the stretch
 * that makes two tracks share a tempo.
 */

import { readFile } from "fs/promises";
import path from "path";

/** Dance music is 4/4; a phrase is four bars. */
export const PHRASE_BARS = 4;
/** One phrase, the transition length measured in real DJ mixes (arXiv:2008.10267). */
export const TRANSITION_BEATS = 32;
/** Stretch past this and the track changes character. */
export const MAX_STRETCH = 0.08;
/**
 * Beats this far from the fitted grid mean the tracker is following something
 * loose, which drifts against a steady track even when both "track fine".
 */
export const GRID_TOLERANCE_MS = 25;
/** Beats either side of a cue point used to fit the grid locally. */
const FIT_SPAN_BEATS = 96;

export type DjTrackReport = {
    /** Beat times in seconds, on madmom's 10 ms reporting grid. */
    beats: number[];
    /** Position of each beat in its bar, 1 being the downbeat. */
    barPositions: number[];
    beatsPerBar: number;
    medianBpm: number | null;
    key: string;
    /** Per-beat loudness, normalised to the track's loud sections. */
    beatLoudness: number[];
    durationSec: number;
};

export type BeatGrid = {
    offsetSec: number;
    periodSec: number;
    bpm: number;
    /** How far the tracked beats sit from this uniform grid. */
    residualRmsMs: number;
    residualMaxMs: number;
    fitBeats: number;
};

/**
 * Least-squares fit of beat index to time. madmom reports on a 10 ms grid, so
 * raw intervals alternate around the true period and a median cannot tell two
 * close tempos apart; the fit recovers the period to a fraction of a
 * millisecond, and a uniform grid is what a deck plays anyway.
 */
export function fitBeatGrid(
    beats: number[],
    opts: { around?: number; span?: number } = {},
): BeatGrid | null {
    let from = 0;
    let to = beats.length;
    if (opts.around != null) {
        const span = opts.span ?? FIT_SPAN_BEATS;
        const low = Math.max(0, Math.round(opts.around) - span);
        const high = Math.min(beats.length, Math.round(opts.around) + span);
        if (high - low >= 16) {
            from = low;
            to = high;
        }
    }
    const count = to - from;
    if (count < 8) return null;
    let sumIndex = 0;
    let sumTime = 0;
    for (let i = from; i < to; i += 1) {
        sumIndex += i;
        sumTime += beats[i];
    }
    const meanIndex = sumIndex / count;
    const meanTime = sumTime / count;
    let covariance = 0;
    let variance = 0;
    for (let i = from; i < to; i += 1) {
        covariance += (i - meanIndex) * (beats[i] - meanTime);
        variance += (i - meanIndex) * (i - meanIndex);
    }
    if (!(variance > 0)) return null;
    const periodSec = covariance / variance;
    if (!(periodSec > 0)) return null;
    const offsetSec = meanTime - periodSec * meanIndex;
    let squared = 0;
    let worst = 0;
    for (let i = from; i < to; i += 1) {
        const error = Math.abs(beats[i] - (offsetSec + periodSec * i));
        squared += error * error;
        worst = Math.max(worst, error);
    }
    return {
        offsetSec,
        periodSec,
        bpm: 60 / periodSec,
        residualRmsMs: Math.sqrt(squared / count) * 1000,
        residualMaxMs: worst * 1000,
        fitBeats: count,
    };
}

export function gridTimeSec(grid: BeatGrid, beatIndex: number): number {
    return grid.offsetSec + grid.periodSec * beatIndex;
}

/** Downbeats that begin a phrase, as beat indexes. */
export function phraseStarts(report: DjTrackReport, phraseBars = PHRASE_BARS): number[] {
    const downbeats: number[] = [];
    for (let i = 0; i < report.barPositions.length; i += 1) {
        if (report.barPositions[i] === 1) downbeats.push(i);
    }
    return downbeats.filter((_, i) => i % phraseBars === 0);
}

/**
 * Does the tracked grid follow its fitted line here? Measured against the fit
 * rather than neighbouring intervals, so 10 ms reporting noise does not read as
 * wobble while a genuinely loose intro does.
 */
export function gridSteady(
    report: DjTrackReport,
    startBeat: number,
    lengthBeats = TRANSITION_BEATS,
): boolean {
    const grid = fitBeatGrid(report.beats, { around: startBeat });
    if (!grid) return false;
    if (startBeat < 0 || startBeat + lengthBeats >= report.beats.length) return false;
    for (let i = startBeat; i <= startBeat + lengthBeats; i += 1) {
        if (Math.abs(report.beats[i] - gridTimeSec(grid, i)) * 1000 > GRID_TOLERANCE_MS) return false;
    }
    return true;
}

export type DjCuePoints = {
    /** Beat index where the track enters the mix. */
    cueInBeat: number;
    /** Beat where the fade-in completes: the first section that stands alone. */
    dropBeat: number;
    /** Beat index where the transition out begins. */
    cueOutBeat: number;
    /** True when both ends came from a solid phrase rather than a fallback. */
    found: boolean;
};

/**
 * Enter one phrase before the first section that holds up on its own, leave on
 * the last phrase boundary that still has core either side of it.
 */
export function cuePoints(
    report: DjTrackReport,
    opts: { keepIntro?: boolean; keepOutro?: boolean; transitionBeats?: number; minLoud?: number } = {},
): DjCuePoints {
    const transitionBeats = opts.transitionBeats ?? TRANSITION_BEATS;
    const minLoud = opts.minLoud ?? 0.6;
    const beats = report.beats.length;
    const starts = phraseStarts(report).filter((b) => b + transitionBeats < beats);

    const solid = (start: number): boolean => {
        if (start < 0 || start + transitionBeats > report.beatLoudness.length) return false;
        let loudBeats = 0;
        for (let i = start; i < start + transitionBeats; i += 1) {
            if (report.beatLoudness[i] >= minLoud) loudBeats += 1;
        }
        return loudBeats / transitionBeats >= 0.9 && gridSteady(report, start, transitionBeats);
    };

    const dropBeat = starts.find(solid) ?? starts[0] ?? 0;
    let cueInBeat = dropBeat;
    let foundIn = starts.some(solid);
    if (opts.keepIntro) {
        cueInBeat = starts.find((b) => gridSteady(report, b, transitionBeats)) ?? starts[0] ?? 0;
    } else {
        // Enter one phrase early so the fade completes as the drop lands. That
        // phrase is usually the drums-only intro, so it only has to sit on a
        // steady grid - requiring it to stand on its own would defeat the point.
        const earlier = starts.filter(
            (b) => b <= Math.max(0, dropBeat - transitionBeats) && gridSteady(report, b, transitionBeats),
        );
        if (earlier.length) cueInBeat = earlier[earlier.length - 1];
    }

    let cueOutBeat = starts.length ? starts[starts.length - 1] : 0;
    let foundOut = false;
    for (let i = starts.length - 1; i >= 0; i -= 1) {
        const candidate = starts[i];
        if (candidate <= cueInBeat) break;
        if (solid(candidate) && solid(candidate - transitionBeats)) {
            cueOutBeat = candidate;
            foundOut = true;
            break;
        }
    }
    return {
        cueInBeat,
        dropBeat,
        cueOutBeat,
        found: foundIn && (foundOut || Boolean(opts.keepOutro)),
    };
}

/** Camelot wheel position; adjacent numbers mix, opposite sides clash. */
const CAMELOT: Record<string, number> = {
    "G# minor": 1, "B major": 1, "D# minor": 2, "F# major": 2, "A# minor": 3, "C# major": 3,
    "F minor": 4, "G# major": 4, "C minor": 5, "D# major": 5, "G minor": 6, "A# major": 6,
    "D minor": 7, "F major": 7, "A minor": 8, "C major": 8, "E minor": 9, "G major": 9,
    "B minor": 10, "D major": 10, "F# minor": 11, "A major": 11, "C# minor": 12, "E major": 12,
};

export function camelotOf(key: string | null | undefined): number | null {
    if (!key) return null;
    return CAMELOT[key.trim()] ?? null;
}

/** Same position or one step around the wheel: what a DJ treats as mixable. */
export function keysCompatible(a: string | null | undefined, b: string | null | undefined): boolean {
    const left = camelotOf(a);
    const right = camelotOf(b);
    if (left == null || right == null) return false;
    if (left === right) return true;
    const distance = Math.min((left - right + 12) % 12, (right - left + 12) % 12);
    return distance === 1;
}

/**
 * Factor to play the incoming track at so its period matches the outgoing one.
 * Half and double time read the same grid, so a track at half tempo needs no
 * stretch at all.
 */
export function stretchRate(targetPeriodSec: number, incomingPeriodSec: number, maxShift = MAX_STRETCH): number {
    if (!(targetPeriodSec > 0) || !(incomingPeriodSec > 0)) return 1;
    let best = 1;
    let bestDistance: number | null = null;
    for (const candidate of [targetPeriodSec, targetPeriodSec * 2, targetPeriodSec / 2]) {
        const rate = incomingPeriodSec / candidate;
        const distance = Math.abs(rate - 1);
        if (distance <= maxShift && (bestDistance == null || distance < bestDistance)) {
            best = rate;
            bestDistance = distance;
        }
    }
    return Math.round(best * 100000) / 100000;
}

export function djAnalyzerUrls(): string[] {
    const ring = (process.env.DJ_ANALYZE_URLS || "")
        .split(",")
        .map((item) => item.trim().replace(/\/$/, ""))
        .filter(Boolean);
    if (ring.length) return ring;
    const single = (process.env.DJ_ANALYZE_URL || "").trim().replace(/\/$/, "");
    return single ? [single] : [];
}

export function djAnalyzerConfigured(): boolean {
    return djAnalyzerUrls().length > 0;
}

export function parseDjReport(payload: unknown): DjTrackReport | null {
    if (!payload || typeof payload !== "object") return null;
    const row = payload as Record<string, unknown>;
    const beats = Array.isArray(row.beats) ? row.beats.map(Number) : [];
    const barPositions = Array.isArray(row.barPositions) ? row.barPositions.map(Number) : [];
    const beatLoudness = Array.isArray(row.beatLoudness) ? row.beatLoudness.map(Number) : [];
    if (beats.length < 8 || barPositions.length !== beats.length) return null;
    if (beats.some((value) => !Number.isFinite(value))) return null;
    return {
        beats,
        barPositions,
        beatsPerBar: Number(row.beatsPerBar) || 4,
        medianBpm: Number.isFinite(Number(row.medianBpm)) ? Number(row.medianBpm) : null,
        key: typeof row.key === "string" ? row.key : "",
        beatLoudness: beatLoudness.length === beats.length ? beatLoudness : beats.map(() => 1),
        durationSec: Number(row.durationSec) || 0,
    };
}

async function analyzeAt(base: string, filePath: string): Promise<DjTrackReport | null> {
    const token = (process.env.DJ_ANALYZE_TOKEN || "").trim();
    const bytes = await readFile(filePath);
    const form = new FormData();
    form.append("audio", new Blob([bytes]), path.basename(filePath));
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    const response = await fetch(`${base}/analyze`, { method: "POST", headers, body: form });
    if (!response.ok) {
        const detail = await response.text().catch(() => "");
        throw new Error(`DJ analyser failed (${response.status})${detail ? `: ${detail.slice(0, 200)}` : ""}`);
    }
    return parseDjReport(await response.json());
}

async function analyzerHealthy(base: string): Promise<boolean> {
    try {
        const response = await fetch(`${base}/healthz`, { signal: AbortSignal.timeout(2000) });
        return response.ok;
    } catch {
        return false;
    }
}

/** Ask the ring for one track's grid, key and per-beat loudness. */
/**
 * Per-host concurrency. Measured on a 12-core host, two at a time moved
 * throughput from 9.0 to 8.3 seconds of wall clock per minute of audio - the
 * RNN already spreads across the cores, so a second job mostly just shares
 * them. The lever that matters is more hosts in the ring, not more threads on
 * one; this stays at two because it hides upload and decode time for free.
 */
const DEFAULT_PER_HOST = 2;
const MAX_CONCURRENCY = 12;

export function analyzeConcurrency(hostCount: number): number {
    const configured = parseInt(process.env.DJ_ANALYZE_CONCURRENCY || "", 10);
    if (Number.isFinite(configured) && configured > 0) return Math.min(MAX_CONCURRENCY, configured);
    return Math.min(MAX_CONCURRENCY, Math.max(1, hostCount) * DEFAULT_PER_HOST);
}

/** Endpoints that answered /healthz, in ring order. */
export async function healthyAnalyzers(urls = djAnalyzerUrls()): Promise<string[]> {
    const checked = await Promise.all(
        urls.map(async (base) => ((await analyzerHealthy(base)) ? base : null)),
    );
    return checked.filter((base): base is string => base != null);
}

/** Ask the ring for one track's grid, key and per-beat loudness. */
export async function analyzeTrackDj(filePath: string): Promise<DjTrackReport> {
    const urls = djAnalyzerUrls();
    if (!urls.length) throw new Error("DJ analyser is not configured");
    const errors: string[] = [];
    for (const base of urls) {
        if (!(await analyzerHealthy(base))) {
            errors.push(`${base}: unhealthy`);
            continue;
        }
        try {
            const report = await analyzeAt(base, filePath);
            if (report) return report;
            errors.push(`${base}: unusable report`);
        } catch (err) {
            errors.push(`${base}: ${err instanceof Error ? err.message : String(err)}`);
        }
    }
    throw new Error(`DJ analyser ring failed: ${errors.join("; ")}`);
}

/**
 * Analyse a whole set at once, spread across the ring and several at a time.
 * A twenty track mix is two hours of audio; run serially against one host that
 * is roughly twenty minutes before the bake even starts.
 *
 * Work is pulled off a shared queue rather than dealt out in advance, so a slow
 * host simply takes fewer tracks instead of holding up the set. A track whose
 * analysis fails everywhere comes back null and the bake carries on without it.
 */
export async function analyzeTracksDj(
    filePaths: string[],
    opts: { onDone?: (completed: number, total: number) => void } = {},
): Promise<Array<DjTrackReport | null>> {
    const hosts = await healthyAnalyzers();
    if (!hosts.length) throw new Error("DJ analyser is not configured");

    const results: Array<DjTrackReport | null> = new Array(filePaths.length).fill(null);
    const concurrency = Math.min(analyzeConcurrency(hosts.length), filePaths.length);
    let next = 0;
    let completed = 0;

    const worker = async (slot: number): Promise<void> => {
        while (true) {
            const index = next;
            next += 1;
            if (index >= filePaths.length) return;
            // Start each worker on its own host so the ring fills evenly.
            for (let attempt = 0; attempt < hosts.length; attempt += 1) {
                const base = hosts[(slot + index + attempt) % hosts.length];
                try {
                    const report = await analyzeAt(base, filePaths[index]);
                    if (report) {
                        results[index] = report;
                        break;
                    }
                } catch (err) {
                    const detail = err instanceof Error ? err.message : String(err);
                    console.warn(`DJ analysis failed on ${base} for track ${index + 1}: ${detail}`);
                }
            }
            completed += 1;
            opts.onDone?.(completed, filePaths.length);
        }
    };

    await Promise.all(Array.from({ length: Math.max(1, concurrency) }, (_, slot) => worker(slot)));
    return results;
}
