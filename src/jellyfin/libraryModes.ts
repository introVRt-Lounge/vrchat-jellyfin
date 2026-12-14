/** Home Watch vs Listen library filters. CollectionType is case-insensitive. */

function norm(type: string | null | undefined): string {
    return (type || "").trim().toLowerCase();
}

export function isWatchLibrary(type: string | null | undefined): boolean {
    const t = norm(type);
    return t === "movies" || t === "tvshows";
}

export function isListenLibrary(type: string | null | undefined): boolean {
    return norm(type) === "music";
}
