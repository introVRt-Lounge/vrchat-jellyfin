/**
 * Turn a written tracklist into a mix cart running order.
 * Lets a person paste a set list, and lets an agent post one, instead of
 * clicking a cart together track by track.
 */

import { client } from "../jellyfin";
import { CART_MAX, parseTracklistLines, pickBestTrackMatch } from "./listenCart";
import type { MixTrack } from "./listenMix";

export type ResolvedCart = {
    tracks: Array<MixTrack & { query: string }>;
    unmatched: string[];
};

const SEARCH_CANDIDATES = 12;

/** Drop the "Artist - " half when the whole line finds nothing. */
function fallbackQueries(query: string): string[] {
    const parts = query.split(/\s+[-–—]\s+/);
    if (parts.length < 2) return [];
    const tail = parts.slice(1).join(" - ").trim();
    const head = parts[0].trim();
    return [tail, head].filter((part) => part.length > 1);
}

export async function resolveCartQueries(
    queries: string[],
    options: { libraryId?: string } = {},
): Promise<ResolvedCart> {
    const tracks: Array<MixTrack & { query: string }> = [];
    const unmatched: string[] = [];
    const taken = new Set<string>();

    for (const query of queries.slice(0, CART_MAX)) {
        let hit: (MixTrack & { thumbnailUrl: string | null }) | null = null;
        for (const term of [query, ...fallbackQueries(query)]) {
            const candidates = await client.searchMusicTracks(
                options.libraryId,
                term,
                SEARCH_CANDIDATES,
            );
            const fresh = candidates.filter((row) => !taken.has(row.itemId));
            hit = pickBestTrackMatch(query, fresh);
            if (hit) break;
        }
        if (!hit) {
            unmatched.push(query);
            continue;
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
    }

    return { tracks, unmatched };
}

export async function resolveCartText(
    text: unknown,
    options: { libraryId?: string } = {},
): Promise<ResolvedCart> {
    return resolveCartQueries(parseTracklistLines(text), options);
}
