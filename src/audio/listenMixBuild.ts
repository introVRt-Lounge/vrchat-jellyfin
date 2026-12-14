import { client } from "../jellyfin";
import {
    assembleListenMix,
    fetchSimilarArtists,
    type MixTrack,
} from "./listenMix";

const MIX_LIMIT = 20;

export async function buildAlbumListenMix(albumId: string): Promise<MixTrack[]> {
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
        if (seedTracks.length >= MIX_LIMIT || lookups >= MIX_LIMIT) break;
        lookups += 1;
        const local = await client.getLocalArtistTracks(artist.name, artist.mbid, 4);
        if (local.length) localTracksByArtist[artist.mbid] = local;
        const filled = assembleListenMix({
            seedTracks,
            similarArtists,
            localTracksByArtist,
            limit: MIX_LIMIT,
        });
        if (filled.length >= MIX_LIMIT) break;
    }

    const mix = assembleListenMix({
        seedTracks,
        similarArtists,
        localTracksByArtist,
        limit: MIX_LIMIT,
    });
    if (!mix.length) throw new Error("Listen mix returned no tracks");
    return mix;
}
