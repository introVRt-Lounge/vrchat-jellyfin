/** Merge and tighten Jellyfin album search so artist + title queries still hit. */

export type SearchAlbum = {
    itemId: string;
    name: string | null;
    artist: string | null;
};

export function albumSearchTokens(query: string): string[] {
    return query
        .trim()
        .toLowerCase()
        .split(/\s+/)
        .filter(Boolean);
}

export function albumMatchesTokens(album: SearchAlbum, tokens: string[]): boolean {
    if (!tokens.length) return true;
    const blob = `${album.name || ""} ${album.artist || ""}`.toLowerCase();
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
