/**
 * Short audio preview for picking tracks.
 *
 * Starting at 0:00 is useless for this job: intros, count-ins and ambient
 * build-ups tell you nothing about whether a track belongs in a set. The
 * Wadsworth constant - skip the first 30% - lands on the part of the track that
 * actually characterises it, which is what you are judging when you pick.
 */

export const WADSWORTH = 0.3;
export const PREVIEW_SECONDS = 24;

/** Jellyfin RunTimeTicks are 100-nanosecond units. */
const TICKS_PER_SECOND = 10_000_000;

export type PreviewWindow = {
    startSeconds: number;
    durationSeconds: number;
};

/**
 * Where to cut the snippet from.
 *
 * Short tracks are the awkward case: 30% of a 40-second interlude is 12s in,
 * and a 24s preview would run past the end. Clamp so the window always sits
 * inside the track, preferring a later start over a truncated preview.
 */
export function previewWindow(
    runtimeTicks: number | null | undefined,
    seconds = PREVIEW_SECONDS,
): PreviewWindow {
    const total = typeof runtimeTicks === "number" && runtimeTicks > 0
        ? runtimeTicks / TICKS_PER_SECOND
        : 0;
    if (!total) {
        // Unknown length: take the Wadsworth point on faith and let ffmpeg stop
        // at the end if the track is shorter than we assumed.
        return { startSeconds: 0, durationSeconds: seconds };
    }
    const duration = Math.min(seconds, Math.max(5, total));
    const ideal = total * WADSWORTH;
    const latest = Math.max(0, total - duration);
    return {
        startSeconds: Math.round(Math.min(ideal, latest) * 100) / 100,
        durationSeconds: Math.round(duration * 100) / 100,
    };
}

/** Low enough to start instantly over the network. This is an audition, not a render. */
export const PREVIEW_BITRATE = 96_000;

export function previewStartTicks(window: PreviewWindow): number {
    return Math.round(window.startSeconds * TICKS_PER_SECOND);
}

/**
 * How many bytes to take before hanging up on Jellyfin.
 *
 * Jellyfin has no "stop after N seconds" - asked for a snippet it will happily
 * transcode the rest of the track. So the caller counts bytes and closes the
 * connection, which stops the transcode. The headroom covers the ID3 tag
 * Jellyfin writes ahead of the first frame, which is not part of the audio.
 */
const ID3_HEADROOM_BYTES = 64 * 1024;

export function previewBudgetBytes(window: PreviewWindow, bitRate = PREVIEW_BITRATE): number {
    return Math.ceil((window.durationSeconds * bitRate) / 8) + ID3_HEADROOM_BYTES;
}
