/** Client + poller helpers for Listen album ready toasts (no Discord). */

export const ALBUM_READY_WATCH_STORAGE_KEY = "vj-album-ready-watch-v1";

/** Keep `available` visible for client toast/ack; then prune. */
export const DEFAULT_ALBUM_READY_GRACE_MS = 7 * 24 * 60 * 60 * 1000;

export type AlbumReadyWatch = {
    requestId: string;
    title: string;
    artist: string | null;
    confirmedToast: true;
};

export type AlbumReadyPublicRow = {
    id: string;
    status: string;
    title?: string;
    artist?: string | null;
};

export function parseAlbumReadyWatch(raw: string | null | undefined): AlbumReadyWatch[] {
    if (!raw || typeof raw !== "string") return [];
    try {
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        const out: AlbumReadyWatch[] = [];
        for (const row of parsed) {
            if (!row || typeof row !== "object") continue;
            const requestId = typeof row.requestId === "string" ? row.requestId.trim() : "";
            const title = typeof row.title === "string" ? row.title.trim() : "";
            if (!requestId || !title) continue;
            const artist =
                typeof row.artist === "string"
                    ? row.artist
                    : row.artist === null
                      ? null
                      : null;
            out.push({ requestId, title, artist, confirmedToast: true });
        }
        return out;
    } catch {
        return [];
    }
}

export function serializeAlbumReadyWatch(list: AlbumReadyWatch[]): string {
    return JSON.stringify(list);
}

export function upsertAlbumReadyWatch(
    list: AlbumReadyWatch[],
    entry: { requestId: string; title: string; artist: string | null },
): AlbumReadyWatch[] {
    const requestId = entry.requestId.trim();
    if (!requestId) return list.slice();
    const next: AlbumReadyWatch = {
        requestId,
        title: entry.title.trim() || "Album",
        artist: entry.artist,
        confirmedToast: true,
    };
    const without = list.filter((r) => r.requestId !== requestId);
    without.push(next);
    return without;
}

export function removeAlbumReadyWatch(
    list: AlbumReadyWatch[],
    requestId: string,
): AlbumReadyWatch[] {
    return list.filter((r) => r.requestId !== requestId);
}

/** Watched requests whose public status is available (ready for toast). */
export function readyRowsToToast(
    watchList: AlbumReadyWatch[],
    publicRows: AlbumReadyPublicRow[],
): AlbumReadyWatch[] {
    const available = new Set(
        publicRows.filter((r) => r.status === "available").map((r) => r.id),
    );
    return watchList.filter((w) => available.has(w.requestId));
}

export function availablePastGrace(
    availableAt: string | null | undefined,
    nowMs: number,
    graceMs: number,
): boolean {
    if (!availableAt) return false;
    const t = Date.parse(availableAt);
    if (!Number.isFinite(t)) return false;
    return nowMs - t >= graceMs;
}

export function albumReadyToastLabel(title: string, artist: string | null): string {
    if (artist && artist.trim()) return `${artist.trim()} - ${title}`;
    return title;
}
