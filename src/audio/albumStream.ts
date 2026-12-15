/**
 * Download album, track, or Instant Mix audio + a still cover, bake one MP4,
 * mint a file-backed capability.
 */

import { createWriteStream } from "fs";
import { mkdir, rm, unlink } from "fs/promises";
import path from "path";
import { pipeline } from "stream/promises";
import fetch from "node-fetch";
import { client } from "../jellyfin";
import { withJellyfinAuthRetry } from "../jellyfin/authRetry";
import ProxyManager from "../jellyfin/proxy/proxyManager";
import { bakeAlbumMp4, normalizeTrackAudio, probeTrackSilence, writeFallbackCover } from "./albumBake";
import { setAudioJobTracks, type AudioJobRecord, type AudioJobResult } from "./audioJobs";
import { isMostlySilent, parseMixBakeKey, type MixTrack } from "./listenMix";
import { buildAlbumListenMix } from "./listenMixBuild";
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

function asMixTrack(track: AlbumTrack, artist: string | null): MixTrack {
    return {
        itemId: track.itemId,
        name: track.name,
        artist,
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
    if (bakeKey.startsWith("mix2:")) {
        throw new Error("This mix bake expired. Open Instant Mix again.");
    }

    const album = await client.getAlbumDetails(bakeKey);
    if (album) {
        if (!album.tracks.length) throw new Error("Album has no tracks");
        return {
            coverItemId: bakeKey,
            tracks: album.tracks.map((track) => asMixTrack(track, album.album.artist)),
        };
    }

    const audio = await client.getAudioTrack(bakeKey);
    if (!audio) throw new Error("Track not found");
    return {
        coverItemId: audio.albumId || bakeKey,
        tracks: [asMixTrack(audio.track, audio.artist)],
    };
}

export async function runAlbumBakeJob(job: AudioJobRecord): Promise<AudioJobResult> {
    const source = await resolveBakeSource(job.albumId);
    await setAudioJobTracks(job.jobId, source.tracks);

    const bakeRoot = audioBakeDir();
    const workDir = path.join(bakeRoot, job.jobId);
    await mkdir(workDir, { recursive: true });

    try {
        const coverPath = path.join(workDir, "cover.jpg");
        const image = await client.getItemImage(source.coverItemId, "Primary", {
            maxWidth: 720,
            maxHeight: 720,
        });
        if (image.ok && image.body) {
            await pipeline(image.body, createWriteStream(coverPath));
        } else {
            await writeFallbackCover(coverPath);
        }

        const kept: MixTrack[] = [];
        const trackPaths: string[] = [];
        for (let i = 0; i < source.tracks.length; i++) {
            const track = source.tracks[i];
            const raw = path.join(workDir, `raw-${String(i + 1).padStart(3, "0")}`);
            const dest = path.join(workDir, `track-${String(i + 1).padStart(3, "0")}.wav`);
            await downloadToFile(() => client.buildStaticAudioUrl(track.itemId), raw);
            const silence = await probeTrackSilence(raw);
            if (isMostlySilent(silence)) continue;
            await normalizeTrackAudio(raw, dest);
            kept.push(track);
            trackPaths.push(dest);
        }
        if (!trackPaths.length) throw new Error("Every mix track was silent or unreadable");
        await setAudioJobTracks(job.jobId, kept);

        const outputPath = path.join(bakeRoot, `${job.jobId}.mp4`);
        await bakeAlbumMp4({
            imagePath: coverPath,
            trackPaths,
            outputPath,
            audioBitrate: audioBitrate(),
            workDir,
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
    } finally {
        await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    }
}

export async function deleteBakedFile(filePath: string): Promise<void> {
    await unlink(filePath).catch(() => undefined);
}
