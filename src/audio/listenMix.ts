/**
 * Album radio from ListenBrainz similar artists.
 * Jellyfin's ListenBrainz plugin uses this Labs algorithm for artist similarity.
 * Instant Mix itself is still a random genre draw, so radio is built here.
 */

import https from "https";
import fetch, { RequestInit, Response } from "node-fetch";
import { parseCartBakeKey } from "./listenCart";

export const JELLYFIN_LISTENBRAINZ_ALGORITHM =
    "session_based_days_1825_session_300_contribution_3_threshold_10_limit_100_filter_True_skip_30";

export const LISTENBRAINZ_LABS = "https://labs.api.listenbrainz.org";

export type MixTrack = {
    itemId: string;
    name: string | null;
    artist: string | null;
    artistMbid?: string | null;
    /** Parent MusicAlbum id when known - used for cover fallback. */
    albumId?: string | null;
    runtimeTicks?: number | null;
};

/** Prefer track Primary, then album art (Jellyfin Audio often has no own Primary). */
export function mixCoverCandidateIds(track: Pick<MixTrack, "itemId" | "albumId">): string[] {
    const ids: string[] = [];
    const push = (raw: string | null | undefined) => {
        const id = typeof raw === "string" ? raw.trim() : "";
        if (id && !ids.includes(id)) ids.push(id);
    };
    push(track.itemId);
    push(track.albumId);
    return ids;
}

export type SimilarArtist = {
    name: string;
    mbid: string;
    score: number;
};

export const MIX_BATCH = 20;
export const MIX_MAX = 100;
/** Same default as ListenBrainz lb-radio `max_recordings_per_artist`. */
export const MAX_RECORDINGS_PER_ARTIST = 5;

export function mixBakeKey(albumId: string, seed: string, count: number): string {
    return `mix5:${albumId}:${seed}:${count}`;
}

export function parseMixBakeKey(bakeKey: string): { albumId: string; seed: string; count: number } | null {
    const match = /^mix5:([^:]+):([^:]+):(\d+)$/.exec(bakeKey);
    if (!match) return null;
    const count = Number(match[3]);
    if (!Number.isFinite(count) || count < 1) return null;
    return { albumId: match[1], seed: match[2], count };
}

export function normalizeMixSeed(seed: unknown): string {
    const value = typeof seed === "string" ? seed.trim() : "";
    if (/^[A-Za-z0-9_-]{1,64}$/.test(value)) return value;
    return "";
}

export function normalizeMixCount(count: unknown): number {
    const value = typeof count === "number" ? count : Number(count);
    if (!Number.isFinite(value)) return MIX_BATCH;
    const rounded = Math.ceil(value / MIX_BATCH) * MIX_BATCH;
    return Math.min(MIX_MAX, Math.max(MIX_BATCH, rounded));
}

function hashSeed(seed: string): number {
    let hash = 2166136261;
    for (let i = 0; i < seed.length; i += 1) {
        hash ^= seed.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
    }
    return hash >>> 0;
}

/** Fisher-Yates with a seeded mulberry32 generator so preview and bake share an order. */
export function shuffleTracks<T>(tracks: T[], seed: string): T[] {
    const shuffled = tracks.slice();
    let state = hashSeed(seed) || 1;
    const random = () => {
        state |= 0;
        state = (state + 0x6d2b79f5) | 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    for (let i = shuffled.length - 1; i > 0; i -= 1) {
        const j = Math.floor(random() * (i + 1));
        const swap = shuffled[i];
        shuffled[i] = shuffled[j];
        shuffled[j] = swap;
    }
    return shuffled;
}

/** Shuffle each batch of 20 on its own so an extension keeps the earlier page. */
export function selectMixWindow<T>(tracks: T[], seed: string, count: number): T[] {
    const limit = Math.min(MIX_MAX, Math.max(1, Math.floor(count) || MIX_BATCH), tracks.length);
    const selected: T[] = [];
    for (let start = 0; start < limit; start += MIX_BATCH) {
        const batch = tracks.slice(start, Math.min(start + MIX_BATCH, limit));
        selected.push(...shuffleTracks(batch, `${seed}:${start}`));
    }
    return selected;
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
    maxPerArtist?: number;
}): MixTrack[] {
    const limit = opts.limit > 0 ? opts.limit : 20;
    const maxPerArtist =
        opts.maxPerArtist && opts.maxPerArtist > 0
            ? opts.maxPerArtist
            : MAX_RECORDINGS_PER_ARTIST;
    const seen = new Set<string>();
    const mix: MixTrack[] = [];
    const push = (track: MixTrack): boolean => {
        if (!track?.itemId || seen.has(track.itemId) || mix.length >= limit) return false;
        seen.add(track.itemId);
        mix.push(track);
        return true;
    };
    let seedTaken = 0;
    for (const track of opts.seedTracks) {
        if (seedTaken >= maxPerArtist || mix.length >= limit) break;
        if (push(track)) seedTaken += 1;
    }
    for (const artist of opts.similarArtists) {
        if (mix.length >= limit) break;
        const local = opts.localTracksByArtist[artist.mbid] || [];
        let taken = 0;
        for (const track of local) {
            if (taken >= maxPerArtist || mix.length >= limit) break;
            if (push(track)) taken += 1;
        }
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


export const LISTENBRAINZ_API = "https://api.listenbrainz.org";

export type TagRecording = {
    recordingMbid: string;
    percent: number;
};

export function parseTagRecordings(rows: unknown): TagRecording[] {
    if (!Array.isArray(rows)) return [];
    const parsed: TagRecording[] = [];
    for (const row of rows) {
        if (!row || typeof row !== "object") continue;
        const item = row as { recording_mbid?: unknown; percent?: unknown };
        const recordingMbid =
            typeof item.recording_mbid === "string" ? item.recording_mbid.trim() : "";
        const percent = typeof item.percent === "number" ? item.percent : Number(item.percent);
        if (!recordingMbid || !Number.isFinite(percent)) continue;
        parsed.push({ recordingMbid, percent });
    }
    parsed.sort((a, b) => b.percent - a.percent);
    return parsed;
}

export function genreMixBakeKey(
    libraryId: string,
    genre: string,
    seed: string,
    count: number,
): string {
    return `genre2:${encodeURIComponent(`${libraryId}|${genre}`)}:${seed}:${count}`;
}

export function parseGenreMixBakeKey(
    bakeKey: string,
): { genre: string; seed: string; count: number } | null {
    const match = /^genre2:([^:]+):([^:]+):(\d+)$/.exec(bakeKey);
    if (!match) return null;
    const count = Number(match[3]);
    if (!Number.isFinite(count) || count < 1) return null;
    try {
        return { genre: decodeURIComponent(match[1]), seed: match[2], count };
    } catch {
        return null;
    }
}

/** Album / genre radio and mix cart bakes use one still per track; plain album bakes do not. */
export function isPerTrackCoverBakeKey(bakeKey: string): boolean {
    return Boolean(
        parseMixBakeKey(bakeKey) || parseGenreMixBakeKey(bakeKey) || parseCartBakeKey(bakeKey),
    );
}

export function normalizeGenreName(genre: unknown): string {
    const value = typeof genre === "string" ? genre.trim() : "";
    if (!value || value.length > 80) return "";
    return value;
}

/**
 * Prefer ListenBrainz tag-radio recordings that exist locally, then fill from
 * other local matches while capping each artist.
 */
export function assembleGenreMix(opts: {
    preferred: MixTrack[];
    filler: MixTrack[];
    limit: number;
    maxPerArtist?: number;
}): MixTrack[] {
    const limit = opts.limit > 0 ? opts.limit : MIX_BATCH;
    const maxPerArtist =
        opts.maxPerArtist && opts.maxPerArtist > 0
            ? opts.maxPerArtist
            : MAX_RECORDINGS_PER_ARTIST;
    const seen = new Set<string>();
    const perArtist = new Map<string, number>();
    const mix: MixTrack[] = [];
    const artistKey = (track: MixTrack) =>
        (track.artistMbid || track.artist || track.itemId || "").toLowerCase();
    const push = (track: MixTrack): boolean => {
        if (!track?.itemId || seen.has(track.itemId) || mix.length >= limit) return false;
        const key = artistKey(track);
        const taken = perArtist.get(key) || 0;
        if (taken >= maxPerArtist) return false;
        seen.add(track.itemId);
        perArtist.set(key, taken + 1);
        mix.push(track);
        return true;
    };
    for (const track of opts.preferred) push(track);
    for (const track of opts.filler) {
        if (mix.length >= limit) break;
        push(track);
    }
    return mix;
}

type TagTransport = (url: string, init: RequestInit) => Promise<Response>;
let tagTransport: TagTransport | null = null;
const tagCache = new Map<string, { at: number; rows: TagRecording[] }>();
/**
 * Remember an outage, not just a success. Four attempts against a dead host
 * burn 4 x 25 s of timeout plus backoff, so without this every preview and
 * every bake pays ~100 s again to learn what the last one already found out.
 * Short enough that a recovered tag radio is picked up on the next mix.
 */
const tagFailureCache = new Map<string, { at: number; error: Error }>();
const TAG_FAILURE_CACHE_MS = 60 * 1000;

/** Test seam. Production always uses node-fetch. */
export function setTagRecordingTransportForTests(transport: TagTransport | null): void {
    tagTransport = transport;
    tagCache.clear();
    tagFailureCache.clear();
}

export async function fetchTagRecordings(tag: string, count = 100): Promise<TagRecording[]> {
    const key = `${tag.toLowerCase()}:${count}`;
    const cached = tagCache.get(key);
    if (cached && Date.now() - cached.at < LISTENBRAINZ_CACHE_MS) return cached.rows;
    const failed = tagFailureCache.get(key);
    if (failed && Date.now() - failed.at < TAG_FAILURE_CACHE_MS) throw failed.error;

    const url =
        `${LISTENBRAINZ_API}/1/lb-radio/tags` +
        `?tag=${encodeURIComponent(tag)}` +
        `&operator=OR&pop_begin=0&pop_end=100&count=${Math.max(1, Math.min(200, count))}`;
    const request = tagTransport || ((target: string, init: RequestInit) => fetch(target, init));
    let lastError: unknown;
    for (let attempt = 1; attempt <= LISTENBRAINZ_ATTEMPTS; attempt++) {
        try {
            const response = await request(url, {
                agent: ipv4Agent,
                timeout: LISTENBRAINZ_TIMEOUT_MS,
                headers: { "User-Agent": "vrchat-jellyfin listen mix" },
            });
            if (!response.ok) {
                const error = new Error(`ListenBrainz tag radio failed (${response.status})`) as Error & {
                    status?: number;
                };
                error.status = response.status;
                throw error;
            }
            const rows = parseTagRecordings(await response.json());
            tagCache.set(key, { at: Date.now(), rows });
            return rows;
        } catch (error) {
            lastError = error;
            const status =
                error && typeof error === "object" && "status" in error
                    ? Number((error as { status?: unknown }).status)
                    : 0;
            const retryable =
                transientListenBrainzError(error) || status === 502 || status === 503 || status === 504;
            if (!retryable || attempt === LISTENBRAINZ_ATTEMPTS) {
                rememberTagFailure(key, error);
                throw error;
            }
            if (!tagTransport) await sleep(300 * attempt);
        }
    }
    rememberTagFailure(key, lastError);
    throw lastError;
}

function rememberTagFailure(key: string, error: unknown): void {
    tagFailureCache.set(key, {
        at: Date.now(),
        error: error instanceof Error ? error : new Error(String(error)),
    });
}
