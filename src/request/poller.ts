import { RadarrClient } from "./radarrClient";
import { postMovieRequestReady } from "./discordNotify";
import { MovieRequestStore } from "./requestStore";
import {
    availablePastGrace,
    DEFAULT_MOVIE_READY_GRACE_MS,
} from "./movieReadyNotify";

export type MoviePollRadarr = Pick<RadarrClient, "getByTmdbId">;

export type MovieReadyDiscordPost = (opts: {
    webhookUrl: string;
    discordUserId: string;
    title: string;
    year: number | null;
}) => Promise<void>;

/**
 * One poll pass: mark available when Radarr has the file, Discord-ping once,
 * keep available for in-app toast until ack or grace.
 */
export async function advanceMovieRequestPoll(opts: {
    store: MovieRequestStore;
    radarr: MoviePollRadarr;
    webhookUrl: string;
    postReady?: MovieReadyDiscordPost;
    nowMs?: number;
    graceMs?: number;
}): Promise<void> {
    const nowMs = opts.nowMs ?? Date.now();
    const graceMs = opts.graceMs ?? DEFAULT_MOVIE_READY_GRACE_MS;
    const postReady = opts.postReady ?? postMovieRequestReady;

    for (const row of opts.store.listPending()) {
        let current = row;
        if (current.status === "queued") {
            const movie = await opts.radarr.getByTmdbId(current.tmdbId);
            if (movie?.hasFile) {
                const updated = opts.store.markAvailable(current.id);
                if (updated) current = updated;
            }
        }
        if (current.status === "available") {
            if (!current.discordReadyPostedAt) {
                await postReady({
                    webhookUrl: opts.webhookUrl,
                    discordUserId: current.discordUserId,
                    title: current.title,
                    year: current.year,
                });
                const posted = opts.store.markDiscordReadyPosted(current.id);
                if (posted) current = posted;
            }
            if (availablePastGrace(current.availableAt, nowMs, graceMs)) {
                opts.store.markNotified(current.id);
            }
        }
    }
}

export function startMovieRequestPoller(opts: {
    store: MovieRequestStore;
    radarr: RadarrClient;
    webhookUrl: string;
    pollMs: number;
    graceMs?: number;
}): { stop: () => void } {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const graceMs = opts.graceMs ?? DEFAULT_MOVIE_READY_GRACE_MS;

    const tick = async () => {
        if (stopped) return;
        try {
            await advanceMovieRequestPoll({
                store: opts.store,
                radarr: opts.radarr,
                webhookUrl: opts.webhookUrl,
                nowMs: Date.now(),
                graceMs,
            });
        } catch (err) {
            console.error("movie request poller error:", err);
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
