/**
 * Collect bakes that no live capability points at.
 *
 * Deleting a bake when its capability is revoked is not enough. A capability
 * that simply reaches its TTL used to be dropped from the in-memory map on the
 * next restart with the MP4 left behind, so every bake minted before a restart
 * leaked about 1.7 GB forever (#217). This is the pass that collects them:
 * run it once after ProxyManager.init(), when no bake can be in flight, and
 * anything in the bake directory that is not a live bake is garbage by
 * definition.
 *
 * It must not run on a timer. Mid-render the output MP4 and the job work
 * directory exist with no capability minted yet, and a sweep would delete the
 * render out from under ffmpeg.
 */

import { readdir, rm } from "fs/promises";
import path from "path";
import { isSafeBakedPath } from "./bakedStream";

/** `20261214T160000Z-9f3a1b2c`, as minted by audioJobs.newJobId(). */
const JOB_ID = /^\d{8}T\d{6}Z-[0-9a-f]{8}$/;

export type BakeDirEntry = {
    name: string;
    /** A per-job work directory: WAVs and cover art for a render. */
    isDirectory: boolean;
};

/**
 * Which entries of the bake directory are no longer reachable.
 *
 * Only `.mp4` output and job work directories are candidates, so pointing
 * AUDIO_BAKE_DIR at a directory holding anything else cannot destroy it.
 *
 * Reading a bake is allowed from the legacy directory too (#221); deleting is
 * not. Every candidate is re-checked for containment in `bakeDir` after it is
 * resolved, so no entry name can walk the sweep out of the configured
 * directory.
 */
export function unreferencedBakeEntries(
    entries: BakeDirEntry[],
    liveFilePaths: Iterable<string>,
    bakeDir: string,
): string[] {
    const keep = new Set<string>();
    for (const filePath of liveFilePaths) {
        if (typeof filePath !== "string") continue;
        const trimmed = filePath.trim();
        if (trimmed) keep.add(path.resolve(trimmed));
    }

    const doomed: string[] = [];
    for (const entry of entries) {
        if (!entry?.name) continue;
        const full = path.resolve(bakeDir, entry.name);
        // The sweep deletes, so it stays inside the configured directory no
        // matter what the entry name claims.
        if (!isSafeBakedPath(full, bakeDir) || full === path.resolve(bakeDir)) continue;
        if (entry.isDirectory) {
            // Only a work directory abandoned by a killed render looks like
            // this; a finished bake always removes its own.
            if (JOB_ID.test(entry.name)) doomed.push(full);
            continue;
        }
        if (!entry.name.toLowerCase().endsWith(".mp4")) continue;
        if (keep.has(full)) continue;
        doomed.push(full);
    }
    return doomed;
}

/**
 * Delete every unreachable bake under `bakeDir`. Returns what went, so the
 * caller can say how much it reclaimed.
 */
export async function sweepBakeDir(
    bakeDir: string,
    liveFilePaths: Iterable<string>,
): Promise<string[]> {
    let entries: BakeDirEntry[];
    try {
        const dirents = await readdir(bakeDir, { withFileTypes: true });
        entries = dirents.map((d) => ({ name: d.name, isDirectory: d.isDirectory() }));
    } catch {
        // No bake directory yet is the normal state on a fresh install.
        return [];
    }

    const removed: string[] = [];
    for (const target of unreferencedBakeEntries(entries, liveFilePaths, bakeDir)) {
        try {
            await rm(target, { recursive: true, force: true });
            removed.push(target);
        } catch (err) {
            console.warn(`Could not sweep stale bake ${target}:`, err);
        }
    }
    return removed;
}
