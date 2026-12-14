/**
 * Album radio from ListenBrainz similar artists.
 * Jellyfin's ListenBrainz plugin uses this Labs algorithm for artist similarity.
 * Instant Mix itself is still a random genre draw, so radio is built here.
 */

import https from "https";
import fetch, { RequestInit, Response } from "node-fetch";

export const JELLYFIN_LISTENBRAINZ_ALGORITHM =
    "session_based_days_1825_session_300_contribution_3_threshold_10_limit_100_filter_True_skip_30";

export const LISTENBRAINZ_LABS = "https://labs.api.listenbrainz.org";

export type MixTrack = {
    itemId: string;
    name: string | null;
    artist: string | null;
    artistMbid?: string | null;
    runtimeTicks?: number | null;
};

export type SimilarArtist = {
    name: string;
    mbid: string;
    score: number;
};

export function mixBakeKey(albumId: string): string {
    return `mix2:${albumId}`;
}

export function artistNameMatches(wanted: string, candidate: string): boolean {
    const fold = (value: string) => value.trim().replace(/\s+/g, " ").toLowerCase();
    return fold(wanted) === fold(candidate);
}

export function parseSimilarArtists(rows: unknown): SimilarArtist[] {
    if (!Array.isArray(rows)) return [];
    const parsed: SimilarArtist[] = [];
    for (const row of rows) {
        if (!row || typeof row !== "object") continue;
        const item = row as { name?: unknown; artist_mbid?: unknown; score?: unknown };
        const name = typeof item.name === "string" ? item.name.trim() : "";
        const mbid = typeof item.artist_mbid === "string" ? item.artist_mbid.trim() : "";
        const score = typeof item.score === "number" ? item.score : Number(item.score);
        if (!name || !mbid || !Number.isFinite(score)) continue;
        parsed.push({ name, mbid, score });
    }
    parsed.sort((a, b) => b.score - a.score);
    return parsed;
}

export function assembleListenMix(opts: {
    seedTracks: MixTrack[];
    similarArtists: SimilarArtist[];
    localTracksByArtist: Record<string, MixTrack[]>;
    limit: number;
}): MixTrack[] {
    const limit = opts.limit > 0 ? opts.limit : 20;
    const seen = new Set<string>();
    const mix: MixTrack[] = [];
    const push = (track: MixTrack) => {
        if (!track?.itemId || seen.has(track.itemId) || mix.length >= limit) return;
        seen.add(track.itemId);
        mix.push(track);
    };
    for (const track of opts.seedTracks) push(track);
    for (const artist of opts.similarArtists) {
        const local = opts.localTracksByArtist[artist.mbid] || [];
        for (const track of local) push(track);
        if (mix.length >= limit) break;
    }
    return mix;
}

/** ffmpeg silencedetect default notification window is 2 seconds. */
export function isMostlySilent(opts: { durationSec: number; silenceSec: number }): boolean {
    if (!(opts.durationSec > 0)) return true;
    return opts.silenceSec >= Math.max(0, opts.durationSec - 2);
}

const LISTENBRAINZ_ATTEMPTS = 4;
const LISTENBRAINZ_TIMEOUT_MS = 25000;
const LISTENBRAINZ_CACHE_MS = 10 * 60 * 1000;
const ipv4Agent = new https.Agent({ family: 4, keepAlive: true });
const similarArtistCache = new Map<string, { at: number; artists: SimilarArtist[] }>();

type SimilarArtistTransport = (url: string, init: RequestInit) => Promise<Response>;

let similarArtistTransport: SimilarArtistTransport | null = null;

/** Test seam. Production always uses node-fetch. */
export function setSimilarArtistTransportForTests(transport: SimilarArtistTransport | null): void {
    similarArtistTransport = transport;
    similarArtistCache.clear();
}

function transientListenBrainzError(error: unknown): boolean {
    if (!error || typeof error !== "object") return false;
    const code = "code" in error ? String((error as { code?: unknown }).code || "") : "";
    const type = "type" in error ? String((error as { type?: unknown }).type || "") : "";
    return (
        type === "request-timeout" ||
        code === "ETIMEDOUT" ||
        code === "ECONNRESET" ||
        code === "ECONNREFUSED" ||
        code === "EAI_AGAIN" ||
        code === "ENETUNREACH" ||
        code === "EPIPE"
    );
}

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function fetchSimilarArtists(artistMbid: string): Promise<SimilarArtist[]> {
    const cached = similarArtistCache.get(artistMbid);
    if (cached && Date.now() - cached.at < LISTENBRAINZ_CACHE_MS) return cached.artists;

    const url =
        `${LISTENBRAINZ_LABS}/similar-artists/json` +
        `?artist_mbids=${encodeURIComponent(artistMbid)}` +
        `&algorithm=${encodeURIComponent(JELLYFIN_LISTENBRAINZ_ALGORITHM)}`;
    const request = similarArtistTransport || ((target: string, init: RequestInit) => fetch(target, init));
    let lastError: unknown;
    for (let attempt = 1; attempt <= LISTENBRAINZ_ATTEMPTS; attempt++) {
        try {
            const response = await request(url, {
                agent: ipv4Agent,
                timeout: LISTENBRAINZ_TIMEOUT_MS,
                headers: { "User-Agent": "vrchat-jellyfin listen mix" },
            });
            if (!response.ok) {
                const error = new Error(`ListenBrainz similar artists failed (${response.status})`) as Error & {
                    status?: number;
                };
                error.status = response.status;
                throw error;
            }
            const artists = parseSimilarArtists(await response.json());
            similarArtistCache.set(artistMbid, { at: Date.now(), artists });
            return artists;
        } catch (error) {
            lastError = error;
            const status = error && typeof error === "object" && "status" in error ? Number((error as { status?: unknown }).status) : 0;
            const retryable = transientListenBrainzError(error) || status === 502 || status === 503 || status === 504;
            if (!retryable || attempt === LISTENBRAINZ_ATTEMPTS) throw error;
            if (!similarArtistTransport) await sleep(300 * attempt);
        }
    }
    throw lastError;
}
