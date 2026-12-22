/**
 * Turn a written tracklist into a mix cart running order.
 * Lets a person paste a set list, and lets an agent post one, instead of
 * clicking a cart together track by track.
 *
 * Searching runs a few lines at a time: a 100-line paste done strictly in
 * sequence would hold the request open past Cloudflare's ~100s origin timeout.
 * The library search arrives as an argument so this stays testable without the
 * Jellyfin client singleton.
 */

import {
    CART_MAX,
    looksLikeM3u,
    parseM3uEntries,
    parseTracklistLines,
    rankTrackMatches,
} from "./listenCart";
import type { MixTrack } from "./listenMix";

export type CartTrackSearch = (
    libraryId: string | undefined,
    searchTerm: string,
    limit: number,
) => Promise<MixTrack[]>;

export type ResolveCartOptions = {
    search: CartTrackSearch;
    libraryId?: string;
};

export type ResolvedCart = {
    tracks: Array<MixTrack & { query: string }>;
    unmatched: string[];
};

const SEARCH_CANDIDATES = 12;
const SEARCH_CONCURRENCY = 5;

/** Drop the "Artist - " half when the whole line finds nothing. */
export function fallbackQueries(query: string): string[] {
    const parts = query.split(/\s+[-–—]\s+/);
    if (parts.length < 2) return [];
    const tail = parts.slice(1).join(" - ").trim();
    const head = parts[0].trim();
    return [tail, head].filter((part) => part.length > 1);
}

/** Ordered results from a bounded worker pool. */
export async function mapBounded<In, Out>(
    items: In[],
    limit: number,
    task: (item: In) => Promise<Out>,
): Promise<Out[]> {
    const results: Out[] = new Array(items.length);
    let next = 0;
    const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
        while (true) {
            const index = next;
            next += 1;
            if (index >= items.length) return;
            results[index] = await task(items[index]);
        }
    });
    await Promise.all(workers);
    return results;
}

/** Every library row that could be this line, best first. */
async function candidatesFor(query: string, options: ResolveCartOptions): Promise<MixTrack[]> {
    for (const term of [query, ...fallbackQueries(query)]) {
        const rows = await options.search(options.libraryId, term, SEARCH_CANDIDATES);
        const ranked = rankTrackMatches(query, rows);
        if (ranked.length) return ranked;
    }
    return [];
}

export async function resolveCartQueries(
    queries: string[],
    options: ResolveCartOptions,
): Promise<ResolvedCart> {
    const wanted = queries.slice(0, CART_MAX);
    const pools = await mapBounded(wanted, SEARCH_CONCURRENCY, (query) =>
        candidatesFor(query, options),
    );

    const tracks: Array<MixTrack & { query: string }> = [];
    const unmatched: string[] = [];
    const taken = new Set<string>();
    // Selection stays sequential so a repeated line takes the next best row
    // instead of the same one twice.
    wanted.forEach((query, index) => {
        const hit = pools[index].find((row) => !taken.has(row.itemId));
        if (!hit) {
            unmatched.push(query);
            return;
        }
        taken.add(hit.itemId);
        tracks.push({
            itemId: hit.itemId,
            name: hit.name,
            artist: hit.artist,
            albumId: hit.albumId ?? null,
            runtimeTicks: hit.runtimeTicks ?? null,
            query,
        });
    });

    return { tracks, unmatched };
}

/**
 * Written tracklist or exported playlist - both reduce to query lines, so the
 * same matcher serves a pasted set list and a dropped `.m3u`.
 */
export async function resolveCartText(
    text: unknown,
    options: ResolveCartOptions,
): Promise<ResolvedCart> {
    const queries = looksLikeM3u(text) ? parseM3uEntries(text) : parseTracklistLines(text);
    return resolveCartQueries(queries, options);
}
