import { AlbumRequestStore } from "./albumRequestStore";
import { postAlbumRequestReady } from "./discordNotify";
import { LidarrClient } from "./lidarrClient";

export function startAlbumRequestPoller(opts: {
    store: AlbumRequestStore;
    lidarr: LidarrClient;
    webhookUrl: string;
    pollMs: number;
}): { stop: () => void } {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const tick = async () => {
        if (stopped) return;
        try {
            for (const row of opts.store.listPending()) {
                let current = row;
                if (current.status === "queued") {
                    const album = current.lidarrId
                        ? await opts.lidarr.getById(current.lidarrId)
                        : await opts.lidarr.getByForeignAlbumId(current.foreignAlbumId);
                    if (album?.ready) {
                        const updated = opts.store.markAvailable(current.id);
                        if (updated) current = updated;
                    }
                }
                if (current.status === "available") {
                    await postAlbumRequestReady({
                        webhookUrl: opts.webhookUrl,
                        discordUserId: current.discordUserId,
                        title: current.title,
                        artist: current.artist,
                        year: current.year,
                    });
                    opts.store.markNotified(current.id);
                }
            }
        } catch (err) {
            console.error("album request poller error");
        } finally {
            if (!stopped) {
                timer = setTimeout(() => void tick(), opts.pollMs);
            }
        }
    };

    timer = setTimeout(() => void tick(), Math.min(5_000, opts.pollMs));

    return {
        stop: () => {
            stopped = true;
            if (timer) clearTimeout(timer);
        },
    };
}
