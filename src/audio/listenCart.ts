/**
 * Hand-picked Listen mix cart: an explicit ordered list of track ids.
 * The running order *is* the data, so the bake key carries the ids. Bakes stay
 * stateless and reuse the same way album and radio keys do - a second bake of
 * the same order hits the existing capability instead of re-encoding.
 */

/** Same ceiling as radio mixes (`MIX_MAX`) so one bake stays a sane MP4. */
export const CART_MAX = 100;

/** Jellyfin item ids are hex GUIDs, dashed or not. */
const TRACK_ID = /^[A-Za-z0-9-]{1,64}$/;

export function normalizeCartTrackIds(value: unknown): string[] {
    if (!Array.isArray(value)) return [];
    const ids: string[] = [];
    for (const raw of value) {
        const id = typeof raw === "string" ? raw.trim() : "";
        if (!TRACK_ID.test(id) || ids.includes(id)) continue;
        ids.push(id);
        if (ids.length >= CART_MAX) break;
    }
    return ids;
}

export function cartBakeKey(trackIds: string[]): string {
    return `cart1:${trackIds.join(",")}`;
}

export function parseCartBakeKey(bakeKey: string): string[] | null {
    const match = /^cart1:([^:]+)$/.exec(bakeKey);
    if (!match) return null;
    const ids = normalizeCartTrackIds(match[1].split(","));
    return ids.length ? ids : null;
}

/**
 * A hand-picked set usually already exists as text - a 1001tracklists page, a
 * Rekordbox export, a chat message, an agent's answer. One line per track,
 * "Artist - Title", with set-list noise (indexes, timestamps, labels) dropped.
 */
export function parseTracklistLines(text: unknown): string[] {
    if (typeof text !== "string") return [];
    const lines: string[] = [];
    for (const raw of text.split(/\r?\n/)) {
        const line = raw
            // leading "01.", "1)", "- ", "* "
            .replace(/^\s*(?:[-*•]|\(?\d{1,3}[.)])\s*/, "")
            // leading or trailing set timestamps: 00:00, [1:02:03], (4:12)
            .replace(/^\s*[[(]?\d{1,2}:\d{2}(?::\d{2})?[\])]?\s*[-–]?\s*/, "")
            .replace(/\s*[[(]?\d{1,2}:\d{2}(?::\d{2})?[\])]?\s*$/, "")
            .trim();
        if (!line || line.length > 200) continue;
        lines.push(line);
        if (lines.length >= CART_MAX) break;
    }
    return lines;
}

/**
 * M3U / M3U8 is what rekordbox, Serato, foobar2000 and VLC export, and its
 * `#EXTINF:` lines already carry the "Artist - Title" the matcher wants. File
 * paths and other directives are ignored: a path tells us where the file sat on
 * someone else's disk, which says nothing about this library.
 */
export function looksLikeM3u(text: unknown): boolean {
    if (typeof text !== "string") return false;
    return /^\s*#EXTM3U/i.test(text) || /^\s*#EXTINF:/im.test(text);
}

export function parseM3uEntries(text: unknown): string[] {
    if (typeof text !== "string") return [];
    const entries: string[] = [];
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim();
        if (!/^#EXTINF:/i.test(line)) continue;
        // Standard form is `#EXTINF:<seconds>,<title>`. IPTV-style lines carry
        // `key="value"` attributes first, where the title follows the last comma.
        const hasAttributes = /="/.test(line);
        const cut = hasAttributes ? line.lastIndexOf(",") : line.indexOf(",");
        if (cut < 0) continue;
        const title = line.slice(cut + 1).trim();
        if (!title || title.length > 200) continue;
        entries.push(title);
        if (entries.length >= CART_MAX) break;
    }
    return entries;
}

/** Explicit query list (agents post this instead of free text). */
export function normalizeCartQueries(value: unknown): string[] {
    if (!Array.isArray(value)) return [];
    const queries: string[] = [];
    for (const raw of value) {
        const query = typeof raw === "string" ? raw.trim() : "";
        if (!query || query.length > 200) continue;
        queries.push(query);
        if (queries.length >= CART_MAX) break;
    }
    return queries;
}

function matchTokens(value: string | null | undefined): string[] {
    if (typeof value !== "string") return [];
    return value
        .toLowerCase()
        .replace(/[‘’]/g, "'")
        .replace(/[^a-z0-9']+/g, " ")
        .split(" ")
        .filter((token) => token.length > 1 || /^\d$/.test(token));
}

/**
 * Share of the query's words the candidate covers. Deliberately order-free so
 * "Artist - Title" and "Title by Artist" both land on the same track.
 */
export function trackMatchScore(query: string, candidate: { name?: string | null; artist?: string | null }): number {
    const wanted = matchTokens(query);
    if (!wanted.length) return 0;
    const have = new Set([...matchTokens(candidate.name), ...matchTokens(candidate.artist)]);
    let hit = 0;
    for (const token of wanted) {
        if (have.has(token)) hit += 1;
    }
    return hit / wanted.length;
}

/** Below this a "match" is noise - better to report the line as unmatched. */
export const TRACK_MATCH_FLOOR = 0.5;

/** Candidates that clear the floor, best first. */
export function rankTrackMatches<T extends { name?: string | null; artist?: string | null }>(
    query: string,
    candidates: T[],
    floor = TRACK_MATCH_FLOOR,
): T[] {
    return candidates
        .map((candidate) => ({ candidate, score: trackMatchScore(query, candidate) }))
        .filter((hit) => hit.score >= floor)
        .sort((a, b) => b.score - a.score)
        .map((hit) => hit.candidate);
}

export function pickBestTrackMatch<T extends { name?: string | null; artist?: string | null }>(
    query: string,
    candidates: T[],
    floor = TRACK_MATCH_FLOOR,
): T | null {
    return rankTrackMatches(query, candidates, floor)[0] ?? null;
}
