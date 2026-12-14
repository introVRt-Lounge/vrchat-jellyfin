/** Listen library listing: newest albums by default, search for the rest. */

export const RECENT_ALBUM_LIMIT = 20;
export const SEARCH_ALBUM_LIMIT = 50;

export type AlbumListQuery = {
    mode: "recent" | "search";
    q: string;
    limit: number;
    offset: number;
};

function firstString(value: unknown): string {
    if (typeof value === "string") return value;
    if (Array.isArray(value) && typeof value[0] === "string") return value[0];
    return "";
}

export function parseAlbumListQuery(query: {
    q?: unknown;
    limit?: unknown;
    offset?: unknown;
}): AlbumListQuery {
    const q = firstString(query.q).trim();
    if (q) {
        return {
            mode: "search",
            q,
            limit: SEARCH_ALBUM_LIMIT,
            offset: 0,
        };
    }
    return {
        mode: "recent",
        q: "",
        limit: RECENT_ALBUM_LIMIT,
        offset: 0,
    };
}
