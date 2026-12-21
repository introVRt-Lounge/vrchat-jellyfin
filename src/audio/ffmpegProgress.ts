/**
 * ffmpeg -progress writes out_time_ms as microseconds on current builds.
 * Prefer out_time_us, then out_time, then out_time_ms as microseconds.
 */

export type FfmpegProgressTick = {
    outTimeMs?: number;
    done?: boolean;
};

export function parseFfmpegProgressLine(line: string): FfmpegProgressTick | null {
    const trimmed = line.trim();
    if (!trimmed) return null;
    if (trimmed === "progress=end") return { done: true };
    if (trimmed.startsWith("out_time_us=")) {
        const us = Number(trimmed.slice("out_time_us=".length));
        if (!Number.isFinite(us) || us < 0) return null;
        return { outTimeMs: us / 1000 };
    }
    if (trimmed.startsWith("out_time_ms=")) {
        const raw = Number(trimmed.slice("out_time_ms=".length));
        if (!Number.isFinite(raw) || raw < 0) return null;
        return { outTimeMs: raw / 1000 };
    }
    if (trimmed.startsWith("out_time=")) {
        const stamp = trimmed.slice("out_time=".length);
        const m = stamp.match(/^(\d+):(\d+):(\d+(?:\.\d+)?)$/);
        if (!m) return null;
        const hours = Number(m[1]);
        const minutes = Number(m[2]);
        const seconds = Number(m[3]);
        return { outTimeMs: ((hours * 60 + minutes) * 60 + seconds) * 1000 };
    }
    return null;
}

export function preparePercent(done: number, total: number): number {
    if (!Number.isFinite(done) || !Number.isFinite(total) || total <= 0) return 0;
    const clamped = Math.max(0, Math.min(done, total));
    return Math.round((clamped / total) * 50);
}

export function encodePercent(outTimeMs: number, durationMs: number): number {
    if (!Number.isFinite(outTimeMs) || !Number.isFinite(durationMs) || durationMs <= 0) {
        return 50;
    }
    const frac = Math.max(0, Math.min(1, outTimeMs / durationMs));
    const pct = 50 + Math.floor(frac * 50);
    return Math.min(99, pct);
}

/**
 * Percent inside one stage of a multi-pass bake, so a crossfade render and the
 * still pass that follows it keep the job bar moving forward.
 */
export function stagePercent(
    outTimeMs: number,
    durationMs: number,
    from: number,
    to: number,
): number {
    const low = Math.min(from, to);
    const high = Math.max(from, to);
    if (!Number.isFinite(outTimeMs) || !Number.isFinite(durationMs) || durationMs <= 0) return low;
    const frac = Math.max(0, Math.min(1, outTimeMs / durationMs));
    return Math.min(high, Math.max(low, low + Math.floor(frac * (high - low))));
}

export function trackAtTime(
    durationsMs: number[],
    outTimeMs: number,
): { index: number; trackPercent: number } {
    if (!durationsMs.length) return { index: 0, trackPercent: 0 };
    const elapsed = Number.isFinite(outTimeMs) && outTimeMs > 0 ? outTimeMs : 0;
    let acc = 0;
    for (let i = 0; i < durationsMs.length; i++) {
        const duration = Number.isFinite(durationsMs[i]) && durationsMs[i] > 0 ? durationsMs[i] : 0;
        const end = acc + duration;
        if (elapsed < end || i === durationsMs.length - 1) {
            const into = Math.max(0, elapsed - acc);
            const trackPercent =
                duration > 0 ? Math.min(100, Math.round((into / duration) * 100)) : elapsed >= acc ? 100 : 0;
            return { index: i, trackPercent };
        }
        acc = end;
    }
    return { index: durationsMs.length - 1, trackPercent: 100 };
}

export function joinProgressTracks(
    tracks: Array<{ itemId: string; name: string | null; artist: string | null }>,
    keptSourceIndexes: number[],
    info: { trackIndex: number; trackPercent: number },
): Array<{
    itemId: string;
    name: string | null;
    artist: string | null;
    stage: "done" | "joining" | "ready" | "skipped";
    percent: number;
}> {
    const kept = new Set(keptSourceIndexes);
    const currentSource = keptSourceIndexes[info.trackIndex];
    return tracks.map((track, sourceIndex) => {
        if (!kept.has(sourceIndex)) {
            return { ...track, stage: "skipped" as const, percent: 100 };
        }
        const keptIndex = keptSourceIndexes.indexOf(sourceIndex);
        if (keptIndex < info.trackIndex) {
            return { ...track, stage: "done" as const, percent: 100 };
        }
        if (sourceIndex === currentSource) {
            return {
                ...track,
                stage: "joining" as const,
                percent: Math.max(0, Math.min(100, Math.round(info.trackPercent))),
            };
        }
        return { ...track, stage: "ready" as const, percent: 100 };
    });
}
