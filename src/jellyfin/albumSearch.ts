/** Merge and tighten Jellyfin album search so artist + title queries still hit. */

export type SearchAlbum = {
    itemId: string;
    name: string | null;
    artist: string | null;
    matchedTrack?: string | null;
};

export type TrackHit = {
    AlbumId?: string | null;
    ParentId?: string | null;
    Name?: string | null;
};

export function parentAlbumIdFromTrack(track: TrackHit): string | null {
    const albumId = (track.AlbumId || "").trim();
    if (albumId) return albumId;
    const parentId = (track.ParentId || "").trim();
    return parentId || null;
}

export function groupTrackNamesByAlbum(tracks: TrackHit[]): Map<string, string[]> {
    const grouped = new Map<string, string[]>();
    for (const track of tracks) {
        const albumId = parentAlbumIdFromTrack(track);
        if (!albumId) continue;
        const names = grouped.get(albumId) || [];
        if (track.Name) names.push(track.Name);
        grouped.set(albumId, names);
    }
    return grouped;
}

export function publicAlbumSearchCard<T extends { matchedTrack?: string | null }>(
    row: T,
): Omit<T, "matchedTrack"> {
    const card = { ...row };
    delete card.matchedTrack;
    return card;
}

export function albumSearchQueries(searchTerm: string): string[] {
    const tokens = albumSearchTokens(searchTerm);
    return [searchTerm, ...tokens.filter((token) => token !== searchTerm.toLowerCase())];
}

export function albumSearchTokens(query: string): string[] {
    return query
        .trim()
        .toLowerCase()
        .split(/\s+/)
        .filter(Boolean);
}

export function albumMatchesTokens(album: SearchAlbum, tokens: string[]): boolean {
    if (!tokens.length) return true;
    const blob = `${album.name || ""} ${album.artist || ""} ${album.matchedTrack || ""}`.toLowerCase();
    return tokens.every((token) => blob.includes(token));
}

export function mergeAlbumSearchResults<T extends SearchAlbum>(
    groups: T[][],
    query: string,
    limit: number,
): T[] {
    const tokens = albumSearchTokens(query);
    const seen = new Set<string>();
    const merged: T[] = [];
    for (const group of groups) {
        for (const album of group) {
            if (!album?.itemId || seen.has(album.itemId)) continue;
            if (!albumMatchesTokens(album, tokens)) continue;
            seen.add(album.itemId);
            merged.push(album);
            if (merged.length >= limit) return merged;
        }
    }
    return merged;
}
