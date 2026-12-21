/**
 * Download album, track, or Instant Mix audio + a still cover, bake one MP4,
 * mint a file-backed capability.
 */

import { createWriteStream } from "fs";
import { mkdir, rm, unlink, writeFile } from "fs/promises";
import path from "path";
import { pipeline } from "stream/promises";
import fetch from "node-fetch";
import { client } from "../jellyfin";
import { withJellyfinAuthRetry } from "../jellyfin/authRetry";
import ProxyManager from "../jellyfin/proxy/proxyManager";
import {
    bakeAlbumMp4,
    normalizeTrackAudio,
    probeTrackDurationMs,
    probeTrackSilence,
    writeFallbackCover,
} from "./albumBake";
import {
    setAudioJobTracks,
    updateAudioJobProgress,
    type AudioJobRecord,
    type AudioJobResult,
    type AudioJobTrack,
} from "./audioJobs";
import { joinProgressTracks, preparePercent } from "./ffmpegProgress";
import {
    isMostlySilent,
    isPerTrackCoverBakeKey,
    mixCoverCandidateIds,
    parseGenreMixBakeKey,
    parseMixBakeKey,
    type MixTrack,
} from "./listenMix";
import { parseCartBakeKey } from "./listenCart";
import { buildAlbumListenMix, buildGenreListenMix } from "./listenMixBuild";
import {
    bakeVisualMp4,
    buildLumibakePlaylist,
    concatTrackWavs,
    stripVisualBakeKey,
    visualBakerConfigured,
} from "./visualBake";
import type { AlbumTrack } from "../jellyfin/albumCatalog";

export function audioBakeDir(): string {
    const store = process.env.PROXY_STORE_PATH || "./data/proxies.json";
    return path.join(path.dirname(store), "audio-bakes");
}

export function audioBitrate(): number {
    const n = parseInt(process.env.AUDIO_BITRATE || "192000", 10);
    return Number.isFinite(n) && n > 0 ? n : 192000;
}

async function downloadToFile(urlFor: () => string, dest: string): Promise<void> {
    await withJellyfinAuthRetry(async () => {
        const response = await fetch(urlFor(), {
            headers: { "User-Agent": "Jellyfin VRChat Proxy (jellyfin-vrchat)" },
        });
        if (response.status === 401) {
            throw Object.assign(new Error("Jellyfin audio unauthorized"), { status: 401 });
        }
        if (!response.ok || !response.body) {
            throw new Error(`Download failed (${response.status}) for ${dest}`);
        }
        await pipeline(response.body, createWriteStream(dest));
    }, () => client.authenticate());
}

function asMixTrack(track: AlbumTrack, artist: string | null, albumId: string | null = null): MixTrack {
    return {
        itemId: track.itemId,
        name: track.name,
        artist,
        albumId,
        runtimeTicks: track.runtimeTicks,
    };
}

async function resolveBakeSource(bakeKey: string): Promise<{
    coverItemId: string;
    tracks: MixTrack[];
}> {
    const mix = parseMixBakeKey(bakeKey);
    if (mix) {
        const built = await buildAlbumListenMix(mix.albumId, { seed: mix.seed, count: mix.count });
        return { coverItemId: mix.albumId, tracks: built.tracks };
    }
    const cart = parseCartBakeKey(bakeKey);
    if (cart) {
        const tracks = await client.getAudioTracksByIds(cart);
        if (!tracks.length) throw new Error("Mix cart tracks are no longer in the library");
        return { coverItemId: tracks[0].albumId || tracks[0].itemId, tracks };
    }
    const genreMix = parseGenreMixBakeKey(bakeKey);
    if (genreMix) {
        // bake key encodes libraryId in the genre field as libraryId|genre
        const sep = genreMix.genre.indexOf("|");
        if (sep < 1) throw new Error("Invalid genre mix bake key");
        const libraryId = genreMix.genre.slice(0, sep);
        const genre = genreMix.genre.slice(sep + 1);
        const built = await buildGenreListenMix(libraryId, genre, {
            seed: genreMix.seed,
            count: genreMix.count,
        });
        return { coverItemId: built.coverItemId, tracks: built.tracks };
    }
    if (/^mix[2-4]:/.test(bakeKey) || bakeKey.startsWith("genre1:")) {
        throw new Error("This mix bake expired. Open Instant Mix again.");
    }

    const album = await client.getAlbumDetails(bakeKey);
    if (album) {
        if (!album.tracks.length) throw new Error("Album has no tracks");
        return {
            coverItemId: bakeKey,
            tracks: album.tracks.map((track) => asMixTrack(track, album.album.artist, bakeKey)),
        };
    }

    const audio = await client.getAudioTrack(bakeKey);
    if (!audio) throw new Error("Track not found");
    return {
        coverItemId: audio.albumId || bakeKey,
        tracks: [asMixTrack(audio.track, audio.artist, audio.albumId)],
    };
}

function trackRows(tracks: MixTrack[], stages: Array<Pick<AudioJobTrack, "stage" | "percent">>): AudioJobTrack[] {
    return tracks.map((track, i) => ({
        itemId: track.itemId,
        name: track.name,
        artist: track.artist,
        stage: stages[i]?.stage || "waiting",
        percent: stages[i]?.percent ?? 0,
    }));
}

export async function runAlbumBakeJob(job: AudioJobRecord): Promise<AudioJobResult> {
    const visual = stripVisualBakeKey(job.albumId);
    if (visual.visualize && !visualBakerConfigured()) {
        throw new Error("Visualization baker is not configured");
    }
    const source = await resolveBakeSource(visual.bakeKey);
    const stages: Array<Pick<AudioJobTrack, "stage" | "percent">> = source.tracks.map(() => ({
        stage: "waiting",
        percent: 0,
    }));
    await setAudioJobTracks(job.jobId, trackRows(source.tracks, stages));
    await updateAudioJobProgress(job.jobId, {
        phase: "prepare",
        percent: 1,
        label: visual.visualize ? "Preparing tracks" : "Fetching cover art",
        current: 0,
        total: source.tracks.length,
    });

    const bakeRoot = audioBakeDir();
    const workDir = path.join(bakeRoot, job.jobId);
    await mkdir(workDir, { recursive: true });

    try {
        const coverPath = path.join(workDir, "cover.jpg");
        const perTrackCovers = !visual.visualize && isPerTrackCoverBakeKey(visual.bakeKey);
        const tryFetchCover = async (itemId: string, dest: string): Promise<boolean> => {
            const image = await client.getItemImage(itemId, "Primary", {
                maxWidth: 720,
                maxHeight: 720,
            });
            if (image.ok && image.body) {
                await pipeline(image.body, createWriteStream(dest));
                return true;
            }
            return false;
        };
        const fetchCover = async (itemIds: string[], dest: string): Promise<void> => {
            for (const itemId of itemIds) {
                if (await tryFetchCover(itemId, dest)) return;
            }
            await writeFallbackCover(dest);
        };
        if (visual.visualize) {
            await writeFallbackCover(coverPath);
        } else if (!perTrackCovers) {
            await fetchCover([source.coverItemId], coverPath);
        } else {
            await writeFallbackCover(coverPath);
        }

        const kept: MixTrack[] = [];
        const keptSourceIndexes: number[] = [];
        const trackPaths: string[] = [];
        const imagePaths: string[] = [];
        const coverCache = new Map<string, string>();
        const durationsMs: number[] = [];
        const total = source.tracks.length;
        for (let i = 0; i < total; i++) {
            const track = source.tracks[i];
            const raw = path.join(workDir, `raw-${String(i + 1).padStart(3, "0")}`);
            const dest = path.join(workDir, `track-${String(i + 1).padStart(3, "0")}.wav`);
            stages[i] = { stage: "downloading", percent: 10 };
            await updateAudioJobProgress(
                job.jobId,
                {
                    phase: "prepare",
                    percent: preparePercent(i, total),
                    label: `Downloading track ${i + 1} of ${total}: ${track.name || "Untitled"}`,
                    current: i + 1,
                    total,
                },
                trackRows(source.tracks, stages),
            );
            await downloadToFile(() => client.buildStaticAudioUrl(track.itemId), raw);
            stages[i] = { stage: "checking", percent: 40 };
            await updateAudioJobProgress(
                job.jobId,
                {
                    phase: "prepare",
                    percent: preparePercent(i + 0.4, total),
                    label: `Checking track ${i + 1} of ${total}: ${track.name || "Untitled"}`,
                    current: i + 1,
                    total,
                },
                trackRows(source.tracks, stages),
            );
            const silence = await probeTrackSilence(raw);
            if (isMostlySilent(silence)) {
                stages[i] = { stage: "skipped", percent: 100 };
                await updateAudioJobProgress(
                    job.jobId,
                    {
                        phase: "prepare",
                        percent: preparePercent(i + 1, total),
                        label: `Skipped silent track ${i + 1} of ${total}`,
                        current: i + 1,
                        total,
                    },
                    trackRows(source.tracks, stages),
                );
                continue;
            }
            stages[i] = { stage: "normalizing", percent: 70 };
            await updateAudioJobProgress(
                job.jobId,
                {
                    phase: "prepare",
                    percent: preparePercent(i + 0.7, total),
                    label: `Normalizing track ${i + 1} of ${total}: ${track.name || "Untitled"}`,
                    current: i + 1,
                    total,
                },
                trackRows(source.tracks, stages),
            );
            await normalizeTrackAudio(raw, dest);
            const durationMs = (await probeTrackDurationMs(dest)) || Math.round((silence.durationSec || 1) * 1000);
            if (perTrackCovers || visual.visualize) {
                const candidates = mixCoverCandidateIds(track);
                const cacheKey = candidates.join("|") || track.itemId;
                let trackCover = coverCache.get(cacheKey);
                if (!trackCover) {
                    trackCover = path.join(workDir, `cover-${track.itemId}.jpg`);
                    await fetchCover(candidates, trackCover);
                    coverCache.set(cacheKey, trackCover);
                }
                imagePaths.push(trackCover);
            }
            stages[i] = { stage: "ready", percent: 100 };
            kept.push(track);
            keptSourceIndexes.push(i);
            trackPaths.push(dest);
            durationsMs.push(durationMs);
            await updateAudioJobProgress(
                job.jobId,
                {
                    phase: "prepare",
                    percent: preparePercent(i + 1, total),
                    label: `Prepared track ${i + 1} of ${total}: ${track.name || "Untitled"}`,
                    current: i + 1,
                    total,
                },
                trackRows(source.tracks, stages),
            );
        }
        if (!trackPaths.length) throw new Error("Every mix track was silent or unreadable");
        await setAudioJobTracks(
            job.jobId,
            joinProgressTracks(source.tracks, keptSourceIndexes, { trackIndex: 0, trackPercent: 0 }),
        );

        const outputPath = path.join(bakeRoot, `${job.jobId}.mp4`);
        if (visual.visualize) {
            await updateAudioJobProgress(job.jobId, {
                phase: "join",
                percent: 70,
                label: "Joining audio for MilkDrop visuals",
                current: kept.length,
                total: source.tracks.length,
            });
            const joinedWav = path.join(workDir, "visual-mix.wav");
            const playlistPath = path.join(workDir, "visual-playlist.txt");
            await concatTrackWavs(trackPaths, joinedWav, workDir);
            await writeFile(
                playlistPath,
                buildLumibakePlaylist(
                    kept.map((track, i) => ({
                        artist: track.artist,
                        name: track.name,
                        album: null,
                        art: imagePaths[i] ? path.basename(imagePaths[i]) : null,
                    })),
                    durationsMs,
                ),
                "utf8",
            );
            await updateAudioJobProgress(job.jobId, {
                phase: "join",
                percent: 80,
                label: "Painting MilkDrop visuals",
                current: kept.length,
                total: source.tracks.length,
            });
            await bakeVisualMp4({
                audioPath: joinedWav,
                playlistPath,
                outputPath,
            });
            const proxy = ProxyManager.createProxy(
                job.albumId,
                { bakedFilePath: outputPath },
                job.ttlMs,
            );
            return {
                proxyId: proxy.id,
                filePath: outputPath,
                expiresAt: proxy.expiresAt(ProxyManager.PROXY_TIMEOUT).toISOString(),
            };
        }
        let lastJoinUpdate = 0;
        let joinWrite = Promise.resolve();
        await bakeAlbumMp4({
            imagePath: coverPath,
            imagePaths: perTrackCovers ? imagePaths : undefined,
            trackPaths,
            outputPath,
            audioBitrate: audioBitrate(),
            workDir,
            durationsMs,
            onProgress: (info) => {
                const now = Date.now();
                if (now - lastJoinUpdate < 400 && info.percent < 99) return;
                lastJoinUpdate = now;
                const current = kept[info.trackIndex];
                const sourceIndex = keptSourceIndexes[info.trackIndex] ?? info.trackIndex;
                joinWrite = joinWrite.then(() =>
                    updateAudioJobProgress(
                        job.jobId,
                        {
                            phase: "join",
                            percent: info.percent,
                            label: `Joining track ${sourceIndex + 1} of ${source.tracks.length}: ${current?.name || "Untitled"} · ${info.trackPercent}%`,
                            current: sourceIndex + 1,
                            total: source.tracks.length,
                        },
                        joinProgressTracks(source.tracks, keptSourceIndexes, info),
                    ),
                ).then(() => undefined);
            },
        });
        await joinWrite;

        const proxy = ProxyManager.createProxy(
            job.albumId,
            { bakedFilePath: outputPath },
            job.ttlMs,
        );
        return {
            proxyId: proxy.id,
            filePath: outputPath,
            expiresAt: proxy.expiresAt(ProxyManager.PROXY_TIMEOUT).toISOString(),
        };
    } finally {
        await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    }
}

export async function deleteBakedFile(filePath: string): Promise<void> {
    await unlink(filePath).catch(() => undefined);
}
