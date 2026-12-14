import fetch from "node-fetch";
import { mapLidarrLookupHits, type LidarrLookupHit } from "./lidarrLookup";
import { albumHasAllTracks, queueEtaLabel } from "./lidarrQueue";

export interface LidarrConfig {
    baseUrl: string;
    apiKey: string;
    qualityProfileId: number;
    metadataProfileId: number;
    rootFolder: string;
}

export interface LidarrAlbumStatus {
    id: number;
    foreignAlbumId: string;
    title: string;
    artist: string | null;
    year: number | null;
    ready: boolean;
}

export interface LidarrQueueSnapshot {
    albumId: number | null;
    foreignAlbumId: string | null;
    eta: string;
}

export function readLidarrConfig(env: NodeJS.ProcessEnv = process.env): LidarrConfig | null {
    const baseUrl = (env.LIDARR_URL || "").trim().replace(/\/+$/, "");
    const apiKey = (env.LIDARR_API_KEY || "").trim();
    if (!baseUrl || !apiKey) return null;

    const qualityProfileId = parseInt(env.LIDARR_QUALITY_PROFILE_ID || "3", 10);
    const metadataProfileId = parseInt(env.LIDARR_METADATA_PROFILE_ID || "1", 10);
    const rootFolder = (env.LIDARR_ROOT_FOLDER || "/data/music").trim();
    if (!Number.isFinite(qualityProfileId) || qualityProfileId < 1) return null;
    if (!Number.isFinite(metadataProfileId) || metadataProfileId < 1) return null;
    if (!rootFolder) return null;

    return { baseUrl, apiKey, qualityProfileId, metadataProfileId, rootFolder };
}

function yearFromRelease(value: unknown): number | null {
    if (typeof value !== "string" || value.length < 4) return null;
    const year = parseInt(value.slice(0, 4), 10);
    return Number.isFinite(year) && year > 1800 ? year : null;
}

export class LidarrClient {
    constructor(private readonly config: LidarrConfig) {}

    private headers(): Record<string, string> {
        return {
            "X-Api-Key": this.config.apiKey,
            Accept: "application/json",
            "Content-Type": "application/json",
            "User-Agent": "vrchat-jellyfin-album-request/1.0",
        };
    }

    private api(path: string): string {
        const p = path.startsWith("/") ? path : `/${path}`;
        return `${this.config.baseUrl}/api/v1${p}`;
    }

    async lookup(term: string, limit = 5): Promise<LidarrLookupHit[]> {
        const q = term.trim();
        if (!q) return [];
        const url = `${this.api("/album/lookup")}?term=${encodeURIComponent(q)}`;
        const res = await fetch(url, { headers: this.headers() });
        if (!res.ok) {
            throw new Error(`album lookup failed (${res.status})`);
        }
        const data = await res.json();
        return mapLidarrLookupHits(data, limit).map((hit) => ({
            ...hit,
            coverUrl: this.publicCoverUrl(hit.coverUrl),
        }));
    }

    async getByForeignAlbumId(foreignAlbumId: string): Promise<LidarrAlbumStatus | null> {
        const url = `${this.api("/album")}?foreignAlbumId=${encodeURIComponent(foreignAlbumId)}`;
        const res = await fetch(url, { headers: this.headers() });
        if (!res.ok) {
            throw new Error(`album query failed (${res.status})`);
        }
        const data = (await res.json()) as unknown;
        const rows = Array.isArray(data) ? data : data && typeof data === "object" ? [data] : [];
        if (rows.length === 0) return null;
        return this.statusFromRow(rows[0] as Record<string, unknown>, foreignAlbumId);
    }

    async getById(id: number): Promise<LidarrAlbumStatus | null> {
        const res = await fetch(this.api(`/album/${id}`), { headers: this.headers() });
        if (res.status === 404) return null;
        if (!res.ok) {
            throw new Error(`album id query failed (${res.status})`);
        }
        const row = (await res.json()) as Record<string, unknown>;
        return this.statusFromRow(row, typeof row.foreignAlbumId === "string" ? row.foreignAlbumId : "");
    }

    async coverUrlFor(foreignAlbumId: string): Promise<string | null> {
        const row = await this.lookupRaw(foreignAlbumId);
        if (!row) return null;
        const mapped = mapLidarrLookupHits([row], 1)[0];
        return this.publicCoverUrl(mapped?.coverUrl || null);
    }

    async lookupRaw(foreignAlbumId: string): Promise<Record<string, unknown> | null> {
        const terms = [`lidarr:${foreignAlbumId}`, foreignAlbumId];
        for (const term of terms) {
            const url = `${this.api("/album/lookup")}?term=${encodeURIComponent(term)}`;
            const res = await fetch(url, { headers: this.headers() });
            if (!res.ok) continue;
            const data = (await res.json()) as unknown;
            if (!Array.isArray(data)) continue;
            const row = data.find(
                (item) =>
                    item &&
                    typeof item === "object" &&
                    (item as { foreignAlbumId?: string }).foreignAlbumId === foreignAlbumId,
            );
            if (row && typeof row === "object") return row as Record<string, unknown>;
        }
        return null;
    }

    async requestAlbum(foreignAlbumId: string): Promise<{
        status: "added" | "already_present" | "already_available";
        album: LidarrAlbumStatus;
    }> {
        const existing = await this.getByForeignAlbumId(foreignAlbumId);
        if (existing?.ready) {
            return { status: "already_available", album: existing };
        }
        if (existing && existing.id > 0) {
            await this.monitorAlbum(existing.id);
            await this.commandSearch([existing.id]);
            return { status: "already_present", album: existing };
        }

        const lookup = await this.lookupRaw(foreignAlbumId);
        if (!lookup) {
            throw new Error("album not found");
        }

        const artistRaw =
            lookup.artist && typeof lookup.artist === "object"
                ? { ...(lookup.artist as Record<string, unknown>) }
                : {};
        artistRaw.qualityProfileId = this.config.qualityProfileId;
        artistRaw.metadataProfileId = this.config.metadataProfileId;
        artistRaw.rootFolderPath = this.config.rootFolder;
        artistRaw.monitored = false;
        artistRaw.addOptions = { monitor: "none", searchForMissingAlbums: false };

        const body: Record<string, unknown> = {
            ...lookup,
            monitored: true,
            anyReleaseOk: true,
            artist: artistRaw,
            addOptions: { searchForNewAlbum: false },
        };

        const addRes = await fetch(this.api("/album"), {
            method: "POST",
            headers: this.headers(),
            body: JSON.stringify(body),
        });
        if (!addRes.ok) {
            throw new Error(`album add failed (${addRes.status})`);
        }
        const added = (await addRes.json()) as Record<string, unknown>;
        const album = this.statusFromRow(added, foreignAlbumId);
        if (!album || album.id < 1) {
            throw new Error("album add returned no id");
        }
        await this.monitorAlbum(album.id);
        await this.commandSearch([album.id]);
        return { status: "added", album };
    }

    async queueSnapshot(): Promise<LidarrQueueSnapshot[]> {
        const url = `${this.api("/queue")}?page=1&pageSize=100&includeAlbum=true`;
        const res = await fetch(url, { headers: this.headers() });
        if (!res.ok) {
            throw new Error(`album queue failed (${res.status})`);
        }
        const data = (await res.json()) as { records?: unknown };
        const records = Array.isArray(data?.records) ? data.records : Array.isArray(data) ? data : [];
        return records
            .filter((row) => row && typeof row === "object")
            .map((row) => {
                const rec = row as Record<string, unknown>;
                const album =
                    rec.album && typeof rec.album === "object"
                        ? (rec.album as Record<string, unknown>)
                        : null;
                const albumId =
                    typeof rec.albumId === "number"
                        ? rec.albumId
                        : album && typeof album.id === "number"
                          ? album.id
                          : null;
                const foreignAlbumId =
                    album && typeof album.foreignAlbumId === "string" ? album.foreignAlbumId : null;
                return {
                    albumId,
                    foreignAlbumId,
                    eta: queueEtaLabel(rec),
                };
            });
    }

    private publicCoverUrl(url: string | null): string | null {
        if (!url) return null;
        try {
            const parsed = new URL(url);
            const base = new URL(this.config.baseUrl);
            if (parsed.hostname === base.hostname) return null;
            if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
            return url;
        } catch {
            return null;
        }
    }

    private statusFromRow(row: Record<string, unknown>, fallbackForeignId: string): LidarrAlbumStatus {
        const artistObj =
            row.artist && typeof row.artist === "object" ? (row.artist as Record<string, unknown>) : null;
        return {
            id: Number(row.id) || 0,
            foreignAlbumId:
                typeof row.foreignAlbumId === "string" && row.foreignAlbumId
                    ? row.foreignAlbumId
                    : fallbackForeignId,
            title: typeof row.title === "string" ? row.title : "Unknown",
            artist:
                (artistObj && typeof artistObj.artistName === "string" && artistObj.artistName) || null,
            year: yearFromRelease(row.releaseDate),
            ready: albumHasAllTracks(row.statistics),
        };
    }

    private async monitorAlbum(albumId: number): Promise<void> {
        const res = await fetch(this.api("/album/monitor"), {
            method: "PUT",
            headers: this.headers(),
            body: JSON.stringify({ albumIds: [albumId], monitored: true }),
        });
        if (!res.ok) {
            throw new Error(`album monitor failed (${res.status})`);
        }
    }

    private async commandSearch(albumIds: number[]): Promise<void> {
        const res = await fetch(this.api("/command"), {
            method: "POST",
            headers: this.headers(),
            body: JSON.stringify({ name: "AlbumSearch", albumIds }),
        });
        if (!res.ok) {
            throw new Error(`album search failed (${res.status})`);
        }
    }
}
