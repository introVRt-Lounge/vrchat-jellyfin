import { client } from "../jellyfin";
import {
    MAX_RECORDINGS_PER_ARTIST,
    MIX_MAX,
    assembleListenMix,
    fetchSimilarArtists,
    normalizeMixCount,
    selectMixWindow,
    type MixTrack,
} from "./listenMix";

const ARTIST_TRACKS = MAX_RECORDINGS_PER_ARTIST;
const ARTIST_LOOKUPS = 40;

export type ListenMixWindow = {
    tracks: MixTrack[];
    available: number;
    count: number;
    seed: string;
    canExtend: boolean;
    max: number;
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
        if (local.length) localTracksByArtist[artist.mbid] = local;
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
