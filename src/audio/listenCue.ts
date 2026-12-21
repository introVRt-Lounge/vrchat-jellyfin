/**
 * Cue sheet arithmetic for a Listen running order.
 *
 * The in-world player has no seeking, so start times are the useful thing a
 * host can read off a set: what is playing, and when the room goes quiet.
 * Shared by the server and the review UI so both agree on the same numbers.
 */

/** Jellyfin RunTimeTicks are 100-nanosecond units. */
export const TICKS_PER_MS = 10_000;

export type CueTrack = {
    runtimeTicks?: number | null;
};

export type CueRow = {
    index: number;
    startMs: number;
    durationMs: number;
};

/**
 * One cart bake is capped by runtime as well as track count: ten long tracks
 * outweigh a hundred short ones in encode time and file size.
 */
export const CART_MAX_RUNTIME_MS = 4 * 60 * 60 * 1000;

export function trackDurationMs(track: CueTrack): number {
    const ticks = typeof track?.runtimeTicks === "number" ? track.runtimeTicks : 0;
    if (!Number.isFinite(ticks) || ticks <= 0) return 0;
    return Math.round(ticks / TICKS_PER_MS);
}

export function totalRuntimeMs(tracks: CueTrack[]): number {
    return tracks.reduce((sum, track) => sum + trackDurationMs(track), 0);
}

/** Running order with the offset each track starts at. */
export function cueSheet(tracks: CueTrack[]): CueRow[] {
    const rows: CueRow[] = [];
    let startMs = 0;
    tracks.forEach((track, index) => {
        const durationMs = trackDurationMs(track);
        rows.push({ index, startMs, durationMs });
        startMs += durationMs;
    });
    return rows;
}

/** Wall-clock moment a set started now would finish. */
export function endsAt(totalMs: number, from: Date = new Date()): Date {
    return new Date(from.getTime() + Math.max(0, totalMs));
}

/** Tracks whose runtime is unknown make the cue sheet a guess; say so. */
export function hasUnknownRuntime(tracks: CueTrack[]): boolean {
    return tracks.some((track) => trackDurationMs(track) <= 0);
}

export function exceedsRuntimeCap(tracks: CueTrack[], capMs = CART_MAX_RUNTIME_MS): boolean {
    return totalRuntimeMs(tracks) > capMs;
}

/** "1h 42m" / "42m" / "0m" - runtime as a host reads it, not as a stopwatch. */
export function formatSpanMs(totalMs: number): string {
    const totalMinutes = Math.round(Math.max(0, totalMs) / 60000);
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    return hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`;
}

/** "3:42" / "1:07:15" - a cue offset, where seconds matter. */
export function formatOffsetMs(offsetMs: number): string {
    const totalSec = Math.floor(Math.max(0, offsetMs) / 1000);
    const hours = Math.floor(totalSec / 3600);
    const minutes = Math.floor((totalSec % 3600) / 60);
    const seconds = totalSec % 60;
    const pad = (n: number) => String(n).padStart(2, "0");
    return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${minutes}:${pad(seconds)}`;
}
