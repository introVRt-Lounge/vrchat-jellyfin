import { client } from "../jellyfin";
import {
    MAX_RECORDINGS_PER_ARTIST,
    MIX_MAX,
    assembleGenreMix,
    assembleListenMix,
    fetchSimilarArtists,
    fetchTagRecordings,
    normalizeGenreName,
    normalizeMixCount,
    selectMixWindow,
    type MixTrack,
} from "./listenMix";

const ARTIST_TRACKS = MAX_RECORDINGS_PER_ARTIST;
const ARTIST_LOOKUPS = 40;
const TAG_RECORDING_COUNT = 100;

export type ListenMixWindow = {
    tracks: MixTrack[];
    available: number;
    count: number;
    seed: string;
    canExtend: boolean;
    max: number;
    /**
     * True when ListenBrainz could not be consulted and the pool came from the
     * local library alone. The same seed and count can therefore yield a
     * different tracklist from a mix built while the tag radio was up, so
     * anything that compares a proof against a pressing must check this.
     */
    tagRadioUnavailable?: boolean;
};

export async function buildAlbumListenMix(
    albumId: string,
    options: { seed: string; count?: number } = { seed: "mix" },
): Promise<ListenMixWindow> {
    const album = await client.getAlbumDetails(albumId);
    if (!album) throw new Error("Album not found");
    if (!album.tracks.length) throw new Error("Album has no tracks");

    const seedTracks: MixTrack[] = album.tracks.map((track) => ({
        itemId: track.itemId,
        name: track.name,
        artist: album.album.artist,
        artistMbid: album.musicBrainzArtistId,
        albumId,
        runtimeTicks: track.runtimeTicks,
    }));

    const similarArtists = album.musicBrainzArtistId
        ? await fetchSimilarArtists(album.musicBrainzArtistId)
        : [];

    const localTracksByArtist: Record<string, MixTrack[]> = {};
    let lookups = 0;
    for (const artist of similarArtists) {
        if (lookups >= ARTIST_LOOKUPS) break;
        const filled = assembleListenMix({
            seedTracks,
            similarArtists,
            localTracksByArtist,
            limit: MIX_MAX,
        });
        if (filled.length >= MIX_MAX) break;
        lookups += 1;
        const local = await client.getLocalArtistTracks(artist.name, artist.mbid, ARTIST_TRACKS);
        if (local.length) {
            localTracksByArtist[artist.mbid] = local.map((track) => ({
                itemId: track.itemId,
                name: track.name,
                artist: track.artist,
                artistMbid: track.artistMbid,
                albumId: track.albumId ?? null,
                runtimeTicks: track.runtimeTicks,
            }));
        }
    }

    const pool = assembleListenMix({
        seedTracks,
        similarArtists,
        localTracksByArtist,
        limit: MIX_MAX,
    });
    if (!pool.length) throw new Error("Listen mix returned no tracks");

    const count = Math.min(normalizeMixCount(options.count), pool.length);
    const tracks = selectMixWindow(pool, options.seed, count);
    return {
        tracks,
        available: pool.length,
        count: tracks.length,
        seed: options.seed,
        canExtend: tracks.length < Math.min(MIX_MAX, pool.length),
        max: Math.min(MIX_MAX, pool.length),
    };
}

export async function buildGenreListenMix(
    libraryId: string,
    genreInput: string,
    options: { seed: string; count?: number } = { seed: "mix" },
): Promise<ListenMixWindow & { genre: string; coverItemId: string }> {
    const genre = normalizeGenreName(genreInput);
    if (!genre) throw new Error("Genre required");

    // Tag radio only ranks the pool; the local library supplies the tracks, so
    // it can build a mix on its own. A ListenBrainz fault used to fail the whole
    // bake - observed in production as a TLS altname error when the API briefly
    // served a MusicBrainz certificate, which killed every genre bake until it
    // cleared upstream. Degrade instead, and say so in the result.
    let tagRows: Awaited<ReturnType<typeof fetchTagRecordings>> = [];
    let tagRadioUnavailable = false;
    try {
        tagRows = await fetchTagRecordings(genre, TAG_RECORDING_COUNT);
    } catch (err) {
        // Only a failure to reach or read the tag radio degrades the mix. A
        // programming error in our own parsing should still surface.
        if (!isTagRadioOutage(err)) throw err;
        tagRadioUnavailable = true;
        console.warn(
            `ListenBrainz tag radio unavailable for "${genre}"; building from the local library only:`,
            err instanceof Error ? err.message : err,
        );
    }
    const preferred = tagRows.length
        ? await client.getTracksByRecordingMbids(
              libraryId,
              tagRows.map((row) => row.recordingMbid),
          )
        : [];
    const filler = await client.getLocalGenreTracks(libraryId, genre, MIX_MAX * 2);
    const pool = assembleGenreMix({
        preferred,
        filler,
        limit: MIX_MAX,
    });
    if (!pool.length) {
        throw new Error(`No local tracks found for genre "${genre}"`);
    }

    const count = Math.min(normalizeMixCount(options.count), pool.length);
    const tracks = selectMixWindow(pool, options.seed, count);
    return {
        genre,
        coverItemId: tracks[0]?.itemId || libraryId,
        tracks,
        available: pool.length,
        count: tracks.length,
        seed: options.seed,
        canExtend: tracks.length < Math.min(MIX_MAX, pool.length),
        max: Math.min(MIX_MAX, pool.length),
        ...(tagRadioUnavailable ? { tagRadioUnavailable: true } : {}),
    };
}

/**
 * A reachability or response failure from the tag radio, as opposed to a bug on
 * our side of the call. fetchTagRecordings throws plain Errors for a bad HTTP
 * status and node-fetch FetchErrors for transport faults; both mean the pool
 * has to come from the library instead. A TypeError and friends mean we broke
 * something and should not be papered over.
 */
function isTagRadioOutage(err: unknown): boolean {
    if (!(err instanceof Error)) return false;
    return !(err instanceof TypeError || err instanceof RangeError || err instanceof ReferenceError);
}
