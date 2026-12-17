/** Client helpers for movie ready toasts (Discord still fires separately). */

import {
    availablePastGrace,
    DEFAULT_ALBUM_READY_GRACE_MS,
    readyRowsToToast,
    type AlbumReadyPublicRow,
    type AlbumReadyWatch,
} from "./albumReadyNotify";

export const MOVIE_READY_WATCH_STORAGE_KEY = "vj-movie-ready-watch-v1";
export const DEFAULT_MOVIE_READY_GRACE_MS = DEFAULT_ALBUM_READY_GRACE_MS;

export type MovieReadyWatch = {
    requestId: string;
    title: string;
    year: number | null;
    confirmedToast: true;
};

export type MovieReadyPublicRow = {
    id: string;
    status: string;
    title?: string;
    year?: number | null;
};

export { availablePastGrace, readyRowsToToast };

export function parseMovieReadyWatch(raw: string | null | undefined): MovieReadyWatch[] {
    if (!raw || typeof raw !== "string") return [];
    try {
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        const out: MovieReadyWatch[] = [];
        for (const row of parsed) {
            if (!row || typeof row !== "object") continue;
            const requestId = typeof row.requestId === "string" ? row.requestId.trim() : "";
            const title = typeof row.title === "string" ? row.title.trim() : "";
            if (!requestId || !title) continue;
            const year =
                typeof row.year === "number" && Number.isFinite(row.year) ? row.year : null;
            out.push({ requestId, title, year, confirmedToast: true });
        }
        return out;
    } catch {
        return [];
    }
}

export function serializeMovieReadyWatch(list: MovieReadyWatch[]): string {
    return JSON.stringify(list);
}

export function upsertMovieReadyWatch(
    list: MovieReadyWatch[],
    entry: { requestId: string; title: string; year: number | null },
): MovieReadyWatch[] {
    const requestId = entry.requestId.trim();
    if (!requestId) return list.slice();
    const next: MovieReadyWatch = {
        requestId,
        title: entry.title.trim() || "Movie",
        year: entry.year,
        confirmedToast: true,
    };
    const without = list.filter((r) => r.requestId !== requestId);
    without.push(next);
    return without;
}

export function removeMovieReadyWatch(
    list: MovieReadyWatch[],
    requestId: string,
): MovieReadyWatch[] {
    return list.filter((r) => r.requestId !== requestId);
}

export function movieReadyRowsToToast(
    watchList: MovieReadyWatch[],
    publicRows: MovieReadyPublicRow[],
): MovieReadyWatch[] {
    const asAlbumWatch: AlbumReadyWatch[] = watchList.map((w) => ({
        requestId: w.requestId,
        title: w.title,
        artist: w.year != null ? String(w.year) : null,
        confirmedToast: true as const,
    }));
    const asPublic: AlbumReadyPublicRow[] = publicRows.map((r) => ({
        id: r.id,
        status: r.status,
        title: r.title,
        artist: null,
    }));
    const hit = new Set(readyRowsToToast(asAlbumWatch, asPublic).map((w) => w.requestId));
    return watchList.filter((w) => hit.has(w.requestId));
}

export function movieReadyToastLabel(title: string, year: number | null): string {
    return year != null ? `${title} (${year})` : title;
}
