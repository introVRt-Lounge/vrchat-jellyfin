/**
 * Music album / track DTOs for the Listen UI.
 * Keep list queries free of MediaStreams, same as movie browse.
 */

export type AlbumLike = {
    Id?: string | null;
    Name?: string | null;
    Type?: string | null;
    AlbumArtist?: string | null;
    Artists?: string[] | null;
    ProductionYear?: number | null;
    RunTimeTicks?: number | null;
    ImageTags?: { [key: string]: string } | null;
};

export type TrackLike = {
    Id?: string | null;
    Name?: string | null;
    Type?: string | null;
    IndexNumber?: number | null;
    ParentIndexNumber?: number | null;
    RunTimeTicks?: number | null;
};

export type AlbumListItem = {
    itemId: string;
    name: string | null;
    type: string;
    artist: string | null;
    year: number | null;
    runtimeTicks: number | null;
    thumbnailUrl: string | null;
    copyCount?: number;
};

export type AlbumTrack = {
    itemId: string;
    name: string | null;
    type: string;
    index: number | null;
    disc: number | null;
    runtimeTicks: number | null;
};

export function albumArtistName(item: {
    AlbumArtist?: string | null;
    Artists?: string[] | null;
}): string | null {
    const albumArtist = (item.AlbumArtist || "").trim();
    if (albumArtist) return albumArtist;
    const first = (item.Artists || []).map((a) => (a || "").trim()).find(Boolean);
    return first || null;
}

export function mapAlbumItem(
    item: AlbumLike,
    imageUrl: (
        itemId: string,
        imageType: string,
        imageTags?: { [key: string]: string } | null,
    ) => string | null,
): AlbumListItem | null {
    const itemId = item.Id;
    if (!itemId) return null;
    return {
        itemId,
        name: item.Name ?? null,
        type: item.Type ?? "MusicAlbum",
        artist: albumArtistName(item),
        year: typeof item.ProductionYear === "number" ? item.ProductionYear : null,
        runtimeTicks: typeof item.RunTimeTicks === "number" ? item.RunTimeTicks : null,
        thumbnailUrl: imageUrl(itemId, "Primary", item.ImageTags),
    };
}

export function mapAlbumTrack(item: TrackLike): AlbumTrack | null {
    const itemId = item.Id;
    if (!itemId) return null;
    return {
        itemId,
        name: item.Name ?? null,
        type: item.Type ?? "Audio",
        index: typeof item.IndexNumber === "number" ? item.IndexNumber : null,
        disc: typeof item.ParentIndexNumber === "number" ? item.ParentIndexNumber : null,
        runtimeTicks: typeof item.RunTimeTicks === "number" ? item.RunTimeTicks : null,
    };
}

function sortKey(value: number | null | undefined): number {
    return typeof value === "number" && Number.isFinite(value) ? value : Number.POSITIVE_INFINITY;
}

function compareSortKeys(a: number, b: number): number {
    if (a === b) return 0;
    return a < b ? -1 : 1;
}

/** Disc, then track, then name. Missing numbers sort last within their group. */
export function sortAlbumTracks<T extends { name?: string | null; disc?: number | null; index?: number | null }>(
    tracks: T[],
): T[] {
    return [...tracks].sort((a, b) => {
        const disc = compareSortKeys(sortKey(a.disc), sortKey(b.disc));
        if (disc !== 0) return disc;
        const index = compareSortKeys(sortKey(a.index), sortKey(b.index));
        if (index !== 0) return index;
        const an = (a.name || "").toLowerCase();
        const bn = (b.name || "").toLowerCase();
        if (an < bn) return -1;
        if (an > bn) return 1;
        return 0;
    });
}

export function totalRuntimeTicks(
    tracks: Array<{ runtimeTicks?: number | null }>,
): number {
    return tracks.reduce((sum, track) => {
        const ticks = track.runtimeTicks;
        return sum + (typeof ticks === "number" && Number.isFinite(ticks) ? ticks : 0);
    }, 0);
}
