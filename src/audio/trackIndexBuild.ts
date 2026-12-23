/**
 * Build the local track index from Jellyfin, in the background.
 *
 * The full library page is the 109s call. Running it as a job rather than on a
 * request keeps it off the Cloudflare origin timeout and out of the way of
 * typing: searches hit the previous index while a rebuild writes the next one.
 */

import {
    indexState,
    markIndexStatus,
    replaceLibraryTracks,
    type IndexedTrack,
} from "./trackIndex";

export type IndexProgress = {
    libraryId: string;
    scanned: number;
    running: boolean;
    startedAt: string;
    error?: string;
};

export type LibraryTrackPager = (
    libraryId: string,
    onPage: (
        rows: Array<Omit<IndexedTrack, "libraryId">>,
        scanned: number,
    ) => void,
) => Promise<number>;

const running = new Map<string, IndexProgress>();

export function indexProgress(libraryId: string): IndexProgress | null {
    return running.get(libraryId) ?? null;
}

/** One rebuild per library at a time; a second request joins the first. */
export async function rebuildTrackIndex(
    libraryId: string,
    pageTracks: LibraryTrackPager,
): Promise<IndexProgress> {
    const existing = running.get(libraryId);
    if (existing?.running) return existing;

    const progress: IndexProgress = {
        libraryId,
        scanned: 0,
        running: true,
        startedAt: new Date().toISOString(),
    };
    running.set(libraryId, progress);
    markIndexStatus(libraryId, indexState(libraryId).trackCount > 0 ? "refreshing" : "building");

    const collected: IndexedTrack[] = [];
    try {
        await pageTracks(libraryId, (rows, scanned) => {
            for (const row of rows) collected.push({ ...row, libraryId });
            progress.scanned = scanned + rows.length;
        });
        // Swap in one transaction so a search never sees a half-built library.
        replaceLibraryTracks(libraryId, collected);
        progress.running = false;
        return progress;
    } catch (err) {
        progress.running = false;
        progress.error = err instanceof Error ? err.message : "Index build failed";
        markIndexStatus(libraryId, indexState(libraryId).trackCount > 0 ? "ready" : "failed");
        throw err;
    }
}

/**
 * Kick a rebuild without waiting for it.
 *
 * Does not pre-register the job: rebuildTrackIndex owns that bookkeeping, and
 * registering here would make it see its own entry and return having done
 * nothing.
 */
export function startTrackIndexRebuild(
    libraryId: string,
    pageTracks: LibraryTrackPager,
): IndexProgress {
    const existing = running.get(libraryId);
    if (existing?.running) return existing;
    void (async () => {
        try {
            await rebuildTrackIndex(libraryId, pageTracks);
            console.log(
                `Listen index ready library=${libraryId} tracks=${indexState(libraryId).trackCount}`,
            );
        } catch (err) {
            console.warn(`Listen index build failed library=${libraryId}:`, err);
        }
    })();
    return (
        running.get(libraryId) ?? {
            libraryId,
            scanned: 0,
            running: true,
            startedAt: new Date().toISOString(),
        }
    );
}
