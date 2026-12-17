import fs from "fs";
import path from "path";

export type AlbumRequestStatus = "queued" | "available" | "notified";

export interface AlbumRequestRecord {
    id: string;
    foreignAlbumId: string;
    title: string;
    artist: string | null;
    year: number | null;
    discordUserId: string;
    lidarrId: number | null;
    status: AlbumRequestStatus;
    createdAt: string;
    availableAt: string | null;
    notifiedAt: string | null;
}

export interface AlbumRequestPublicRow {
    id: string;
    title: string;
    artist: string | null;
    year: number | null;
    status: AlbumRequestStatus;
}

interface StoreFile {
    version: 1;
    requests: AlbumRequestRecord[];
}

function emptyStore(): StoreFile {
    return { version: 1, requests: [] };
}

export class AlbumRequestStore {
    constructor(private readonly filePath: string) {}

    private read(): StoreFile {
        try {
            if (!fs.existsSync(this.filePath)) return emptyStore();
            const raw = fs.readFileSync(this.filePath, "utf8");
            const parsed = JSON.parse(raw) as StoreFile;
            if (!parsed || !Array.isArray(parsed.requests)) return emptyStore();
            return { version: 1, requests: parsed.requests };
        } catch {
            return emptyStore();
        }
    }

    private write(store: StoreFile): void {
        const dir = path.dirname(this.filePath);
        fs.mkdirSync(dir, { recursive: true });
        const tmp = `${this.filePath}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(store, null, 2), "utf8");
        fs.renameSync(tmp, this.filePath);
    }

    listPending(): AlbumRequestRecord[] {
        return this.read().requests.filter((r) => r.status === "queued" || r.status === "available");
    }

    listOpenPublic(): AlbumRequestPublicRow[] {
        return this.listPending().map((r) => ({
            id: r.id,
            title: r.title,
            artist: r.artist,
            year: r.year,
            status: r.status,
        }));
    }

    findOpen(foreignAlbumId: string, discordUserId: string): AlbumRequestRecord | undefined {
        return this.read().requests.find(
            (r) =>
                r.foreignAlbumId === foreignAlbumId &&
                r.discordUserId === discordUserId &&
                (r.status === "queued" || r.status === "available"),
        );
    }

    getById(id: string): AlbumRequestRecord | undefined {
        return this.read().requests.find((r) => r.id === id);
    }

    add(input: {
        foreignAlbumId: string;
        title: string;
        artist: string | null;
        year: number | null;
        discordUserId: string;
        lidarrId: number | null;
        status?: AlbumRequestStatus;
    }): AlbumRequestRecord {
        const store = this.read();
        const now = new Date().toISOString();
        const record: AlbumRequestRecord = {
            id: `ar_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
            foreignAlbumId: input.foreignAlbumId,
            title: input.title,
            artist: input.artist,
            year: input.year,
            discordUserId: input.discordUserId,
            lidarrId: input.lidarrId,
            status: input.status || "queued",
            createdAt: now,
            availableAt: input.status === "available" || input.status === "notified" ? now : null,
            notifiedAt: input.status === "notified" ? now : null,
        };
        store.requests.push(record);
        if (store.requests.length > 500) {
            store.requests = store.requests.slice(-500);
        }
        this.write(store);
        return record;
    }

    markAvailable(id: string): AlbumRequestRecord | null {
        const store = this.read();
        const row = store.requests.find((r) => r.id === id);
        if (!row) return null;
        if (row.status === "notified") return row;
        row.status = "available";
        row.availableAt = row.availableAt || new Date().toISOString();
        this.write(store);
        return row;
    }

    markNotified(id: string): AlbumRequestRecord | null {
        const store = this.read();
        const row = store.requests.find((r) => r.id === id);
        if (!row) return null;
        row.status = "notified";
        row.availableAt = row.availableAt || new Date().toISOString();
        row.notifiedAt = new Date().toISOString();
        this.write(store);
        return row;
    }
}

export function defaultAlbumRequestStorePath(env: NodeJS.ProcessEnv = process.env): string {
    return (
        (env.ALBUM_REQUEST_STORE_PATH || "").trim() ||
        path.join(path.dirname(env.PROXY_STORE_PATH || "./data/proxies.json"), "album-requests.json")
    );
}
