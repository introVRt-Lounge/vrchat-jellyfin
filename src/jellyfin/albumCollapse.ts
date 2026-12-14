/** Collapse clone album rows so Listen shows one fattest copy per title. */

export type CollapsibleAlbum = {
    itemId: string;
    name: string | null;
    artist: string | null;
    year: number | null;
    runtimeTicks: number | null;
    thumbnailUrl: string | null;
    copyCount?: number;
};

export function normalizeAlbumToken(value: string | null | undefined): string {
    return (value || "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, " ")
        .trim()
        .replace(/\s+/g, " ");
}

export function albumCollapseKey(album: {
    name?: string | null;
    artist?: string | null;
    year?: number | null;
}): string {
    const artist = normalizeAlbumToken(album.artist).replace(/ /g, "");
    const name = normalizeAlbumToken(album.name).replace(/ /g, "");
    return `${artist}|${name}`;
}

function runtimeOf(album: CollapsibleAlbum): number {
    return typeof album.runtimeTicks === "number" && Number.isFinite(album.runtimeTicks)
        ? album.runtimeTicks
        : 0;
}

function betterCopy(a: CollapsibleAlbum, b: CollapsibleAlbum): CollapsibleAlbum {
    const runtime = runtimeOf(a) - runtimeOf(b);
    if (runtime !== 0) return runtime > 0 ? a : b;
    const art = Number(Boolean(a.thumbnailUrl)) - Number(Boolean(b.thumbnailUrl));
    if (art !== 0) return art > 0 ? a : b;
    return a;
}

export function collapseAlbumRows<T extends CollapsibleAlbum>(albums: T[]): Array<T & { copyCount: number }> {
    const order: string[] = [];
    const groups = new Map<string, T[]>();
    for (const album of albums) {
        if (!album?.itemId) continue;
        const key = albumCollapseKey(album);
        const group = groups.get(key);
        if (!group) {
            groups.set(key, [album]);
            order.push(key);
            continue;
        }
        group.push(album);
    }
    return order.map((key) => {
        const group = groups.get(key) || [];
        const winner = group.reduce((best, row) => betterCopy(best, row) as T);
        return { ...winner, copyCount: group.length };
    });
}
