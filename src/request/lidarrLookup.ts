export interface LidarrLookupHit {
    foreignAlbumId: string;
    title: string;
    artist: string | null;
    year: number | null;
    coverUrl: string | null;
    alreadyAvailable: boolean;
    lidarrId: number | null;
}

function yearFromRelease(value: unknown): number | null {
    if (typeof value !== "string" || value.length < 4) return null;
    const year = parseInt(value.slice(0, 4), 10);
    return Number.isFinite(year) && year > 1800 ? year : null;
}

function coverFromImages(images: unknown): string | null {
    if (!Array.isArray(images)) return null;
    const cover = images.find(
        (img) =>
            img &&
            typeof img === "object" &&
            ((img as { coverType?: string }).coverType === "cover" ||
                (img as { coverType?: string }).coverType === "poster"),
    ) as { remoteUrl?: string; url?: string } | undefined;
    const url = cover?.remoteUrl || cover?.url;
    return typeof url === "string" && url.startsWith("http") ? url : null;
}

export function mapLidarrLookupHits(rows: unknown, limit = 5): LidarrLookupHit[] {
    if (!Array.isArray(rows)) return [];
    const cap = Math.max(1, Math.min(limit, 10));
    const hits: LidarrLookupHit[] = [];
    for (const row of rows) {
        if (!row || typeof row !== "object") continue;
        const rec = row as Record<string, unknown>;
        const foreignAlbumId =
            typeof rec.foreignAlbumId === "string" ? rec.foreignAlbumId.trim() : "";
        const title = typeof rec.title === "string" ? rec.title.trim() : "";
        if (!foreignAlbumId || !title) continue;
        const artistObj = rec.artist && typeof rec.artist === "object" ? rec.artist as Record<string, unknown> : null;
        const artist =
            (artistObj && typeof artistObj.artistName === "string" && artistObj.artistName) ||
            (typeof rec.artistName === "string" ? rec.artistName : null);
        const lidarrId = typeof rec.id === "number" && rec.id > 0 ? rec.id : null;
        hits.push({
            foreignAlbumId,
            title,
            artist: artist || null,
            year: yearFromRelease(rec.releaseDate),
            coverUrl: coverFromImages(rec.images),
            alreadyAvailable: albumPercentComplete(rec.statistics),
            lidarrId,
        });
        if (hits.length >= cap) break;
    }
    return hits;
}

function albumPercentComplete(statistics: unknown): boolean {
    if (!statistics || typeof statistics !== "object") return false;
    const pct = (statistics as { percentOfTracks?: unknown }).percentOfTracks;
    return typeof pct === "number" && pct >= 100;
}
