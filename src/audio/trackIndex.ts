/**
 * Local full-text index of the music library, for building a mix by typing.
 *
 * Measured on production before this existed: a track search for "love" took
 * 8.6s and a bare "a" took 7.0s, because every keystroke went to Jellyfin and
 * broad queries scan hardest. Those are exactly the prefixes you pass through
 * on the way to a word, so no amount of debouncing helps. Separately, the
 * in-memory recording index paged the whole library in 109s - past Cloudflare's
 * ~100s origin timeout - and expired every 10 minutes.
 *
 * So the index is persistent, built once, refreshed in the background, and
 * queried with SQLite FTS5 (bundled with Node, no dependency). Searching is
 * then a local millisecond query and typing feels like typing.
 */

import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "fs";
import path from "path";

export type IndexedTrack = {
    itemId: string;
    libraryId: string;
    name: string | null;
    artist: string | null;
    album: string | null;
    albumId: string | null;
    genres: string[];
    year: number | null;
    runtimeTicks: number | null;
    playCount: number;
    favorite: boolean;
    createdAt: string | null;
};

export type TrackSearchRow = IndexedTrack & {
    /** Other copies of the same artist+title collapsed into this row. */
    copies: number;
};

export function trackIndexPath(): string {
    const configured = (process.env.LISTEN_INDEX_PATH || "").trim();
    if (configured) return configured;
    const store = process.env.PROXY_STORE_PATH || "./data/proxies.json";
    return path.join(path.dirname(store), "listen-index.db");
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS tracks (
    itemId        TEXT PRIMARY KEY,
    libraryId     TEXT NOT NULL,
    name          TEXT,
    artist        TEXT,
    album         TEXT,
    albumId       TEXT,
    year          INTEGER,
    runtimeTicks  INTEGER,
    playCount     INTEGER NOT NULL DEFAULT 0,
    favorite      INTEGER NOT NULL DEFAULT 0,
    createdAt     TEXT
);
CREATE INDEX IF NOT EXISTS tracks_library ON tracks(libraryId);
CREATE INDEX IF NOT EXISTS tracks_play ON tracks(libraryId, playCount DESC);
CREATE INDEX IF NOT EXISTS tracks_added ON tracks(libraryId, createdAt DESC);

-- Genres get their own rows so a facet filter is an exact join, not a LIKE.
CREATE TABLE IF NOT EXISTS track_genres (
    itemId TEXT NOT NULL,
    genre  TEXT NOT NULL,
    PRIMARY KEY (itemId, genre)
);
CREATE INDEX IF NOT EXISTS track_genres_genre ON track_genres(genre);

-- Standalone FTS5 (itemId unindexed) rather than an external-content table:
-- no triggers to keep honest, and the join is on a text key we already have.
CREATE VIRTUAL TABLE IF NOT EXISTS tracks_fts USING fts5(
    itemId UNINDEXED,
    name,
    artist,
    album,
    tokenize = 'unicode61 remove_diacritics 2'
);

CREATE TABLE IF NOT EXISTS index_state (
    libraryId  TEXT PRIMARY KEY,
    builtAt    TEXT,
    trackCount INTEGER NOT NULL DEFAULT 0,
    status     TEXT NOT NULL DEFAULT 'empty'
);
`;

let db: DatabaseSync | null = null;

export function openTrackIndex(filePath = trackIndexPath()): DatabaseSync {
    if (db) return db;
    if (filePath !== ":memory:") {
        mkdirSync(path.dirname(filePath), { recursive: true });
    }
    const opened = new DatabaseSync(filePath);
    // WAL keeps reads fast while a rebuild writes.
    if (filePath !== ":memory:") opened.exec("PRAGMA journal_mode = WAL");
    opened.exec(SCHEMA);
    db = opened;
    return opened;
}

export function closeTrackIndex(): void {
    db?.close();
    db = null;
}

/**
 * Turn typed text into an FTS5 prefix query.
 *
 * Every token becomes a prefix match so results appear while still typing, and
 * tokens are ANDed so each extra letter narrows rather than widens. Quotes are
 * stripped rather than escaped: FTS5 treats them as phrase syntax, and a stray
 * one from a song title would be a syntax error rather than a search.
 */
export function ftsQuery(raw: string): string | null {
    const tokens = (raw || "")
        .toLowerCase()
        .replace(/["'`^*:()-]/g, " ")
        .split(/\s+/)
        .filter((token) => token.length > 0);
    if (!tokens.length) return null;
    return tokens.map((token) => `"${token}"*`).join(" AND ");
}

/** Longest copy wins: a 7-second "intro" row is rarely the one you meant. */
export function collapseDuplicates(rows: TrackSearchRow[]): TrackSearchRow[] {
    const byKey = new Map<string, TrackSearchRow>();
    for (const row of rows) {
        const key = `${(row.artist || "").toLowerCase()}|${(row.name || "").toLowerCase()}`;
        const seen = byKey.get(key);
        if (!seen) {
            byKey.set(key, { ...row, copies: 1 });
            continue;
        }
        seen.copies += 1;
        if ((row.runtimeTicks || 0) > (seen.runtimeTicks || 0)) {
            byKey.set(key, { ...row, copies: seen.copies });
        }
    }
    return [...byKey.values()];
}

export type TrackSearchOptions = {
    libraryId: string;
    q?: string;
    genre?: string;
    limit?: number;
    /** Newest additions first instead of relevance - for an empty query. */
    sort?: "relevance" | "recent" | "played";
};

export type TrackSearchResult = {
    tracks: TrackSearchRow[];
    /** How many rows matched before the page limit - "60 of 3,435". */
    total: number;
};

export function searchTracks(opts: TrackSearchOptions): TrackSearchRow[] {
    return searchTracksPage(opts).tracks;
}

export function searchTracksPage(opts: TrackSearchOptions): TrackSearchResult {
    const handle = openTrackIndex();
    const limit = Math.min(200, Math.max(1, opts.limit || 50));
    // Over-fetch so collapsing duplicates still fills the page.
    const fetchLimit = limit * 3;
    const match = opts.q ? ftsQuery(opts.q) : null;

    const where: string[] = ["t.libraryId = ?"];
    const params: Array<string | number> = [opts.libraryId];
    let from = "tracks t";

    if (match) {
        from = "tracks_fts f JOIN tracks t ON t.itemId = f.itemId";
        where.push("tracks_fts MATCH ?");
        params.push(match);
    }
    if (opts.genre) {
        from += " JOIN track_genres g ON g.itemId = t.itemId";
        where.push("g.genre = ?");
        params.push(opts.genre);
    }

    const order =
        opts.sort === "recent"
            ? "t.createdAt DESC"
            : opts.sort === "played"
              ? "t.playCount DESC, t.createdAt DESC"
              : match
                ? "bm25(tracks_fts), t.playCount DESC"
                : "t.playCount DESC, t.createdAt DESC";

    const sql = `
        SELECT t.itemId, t.libraryId, t.name, t.artist, t.album, t.albumId,
               t.year, t.runtimeTicks, t.playCount, t.favorite, t.createdAt
        FROM ${from}
        WHERE ${where.join(" AND ")}
        ORDER BY ${order}
        LIMIT ?
    `;
    params.push(fetchLimit);

    // Same filter, no limit: the UI has to be able to say what it is not showing.
    const countSql = `SELECT COUNT(*) AS n FROM ${from} WHERE ${where.join(" AND ")}`;
    const counted = handle.prepare(countSql).get(...params.slice(0, -1)) as { n?: number } | undefined;
    const total = Number(counted?.n || 0);

    const rows = handle.prepare(sql).all(...params) as Array<Record<string, unknown>>;
    const genreStmt = handle.prepare("SELECT genre FROM track_genres WHERE itemId = ? ORDER BY genre");
    const mapped: TrackSearchRow[] = rows.map((row) => ({
        itemId: String(row.itemId),
        libraryId: String(row.libraryId),
        name: (row.name as string) ?? null,
        artist: (row.artist as string) ?? null,
        album: (row.album as string) ?? null,
        albumId: (row.albumId as string) ?? null,
        genres: (genreStmt.all(String(row.itemId)) as Array<{ genre: string }>).map((g) => g.genre),
        year: row.year == null ? null : Number(row.year),
        runtimeTicks: row.runtimeTicks == null ? null : Number(row.runtimeTicks),
        playCount: Number(row.playCount || 0),
        favorite: Number(row.favorite || 0) === 1,
        createdAt: (row.createdAt as string) ?? null,
        copies: 1,
    }));
    return { tracks: collapseDuplicates(mapped).slice(0, limit), total };
}

/** Genres present in this library, with how many tracks carry each. */
export function indexedGenres(libraryId: string, limit = 1000): Array<{ genre: string; tracks: number }> {
    const handle = openTrackIndex();
    const rows = handle
        .prepare(
            `SELECT g.genre AS genre, COUNT(*) AS tracks
             FROM track_genres g JOIN tracks t ON t.itemId = g.itemId
             WHERE t.libraryId = ?
             GROUP BY g.genre
             ORDER BY tracks DESC, g.genre ASC
             LIMIT ?`,
        )
        .all(libraryId, limit) as Array<{ genre: string; tracks: number }>;
    return rows.map((row) => ({ genre: String(row.genre), tracks: Number(row.tracks) }));
}

export function replaceLibraryTracks(libraryId: string, tracks: IndexedTrack[]): void {
    const handle = openTrackIndex();
    handle.exec("BEGIN");
    try {
        const ids = handle
            .prepare("SELECT itemId FROM tracks WHERE libraryId = ?")
            .all(libraryId) as Array<{ itemId: string }>;
        const dropGenres = handle.prepare("DELETE FROM track_genres WHERE itemId = ?");
        const dropFts = handle.prepare("DELETE FROM tracks_fts WHERE itemId = ?");
        for (const row of ids) {
            dropGenres.run(row.itemId);
            dropFts.run(row.itemId);
        }
        handle.prepare("DELETE FROM tracks WHERE libraryId = ?").run(libraryId);

        const insertTrack = handle.prepare(
            `INSERT INTO tracks (itemId, libraryId, name, artist, album, albumId, year,
                                 runtimeTicks, playCount, favorite, createdAt)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        const insertFts = handle.prepare(
            "INSERT INTO tracks_fts (itemId, name, artist, album) VALUES (?, ?, ?, ?)",
        );
        const insertGenre = handle.prepare(
            "INSERT OR IGNORE INTO track_genres (itemId, genre) VALUES (?, ?)",
        );
        for (const track of tracks) {
            insertTrack.run(
                track.itemId,
                track.libraryId,
                track.name,
                track.artist,
                track.album,
                track.albumId,
                track.year,
                track.runtimeTicks,
                track.playCount,
                track.favorite ? 1 : 0,
                track.createdAt,
            );
            insertFts.run(track.itemId, track.name || "", track.artist || "", track.album || "");
            for (const genre of track.genres) {
                if (genre) insertGenre.run(track.itemId, genre);
            }
        }
        handle
            .prepare(
                `INSERT INTO index_state (libraryId, builtAt, trackCount, status)
                 VALUES (?, ?, ?, 'ready')
                 ON CONFLICT(libraryId) DO UPDATE SET
                   builtAt = excluded.builtAt,
                   trackCount = excluded.trackCount,
                   status = 'ready'`,
            )
            .run(libraryId, new Date().toISOString(), tracks.length);
        handle.exec("COMMIT");
    } catch (err) {
        handle.exec("ROLLBACK");
        throw err;
    }
}

export type IndexState = {
    libraryId: string;
    builtAt: string | null;
    trackCount: number;
    status: string;
};

export function indexState(libraryId: string): IndexState {
    const handle = openTrackIndex();
    const row = handle
        .prepare("SELECT libraryId, builtAt, trackCount, status FROM index_state WHERE libraryId = ?")
        .get(libraryId) as Record<string, unknown> | undefined;
    if (!row) return { libraryId, builtAt: null, trackCount: 0, status: "empty" };
    return {
        libraryId: String(row.libraryId),
        builtAt: (row.builtAt as string) ?? null,
        trackCount: Number(row.trackCount || 0),
        status: String(row.status || "empty"),
    };
}

export function markIndexStatus(libraryId: string, status: string): void {
    const handle = openTrackIndex();
    handle
        .prepare(
            `INSERT INTO index_state (libraryId, builtAt, trackCount, status)
             VALUES (?, NULL, 0, ?)
             ON CONFLICT(libraryId) DO UPDATE SET status = excluded.status`,
        )
        .run(libraryId, status);
}
