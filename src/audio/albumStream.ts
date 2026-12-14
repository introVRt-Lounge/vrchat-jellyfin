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
import ProxyManager from "../jellyfin/proxy/proxyManager";
import { bakeAlbumMp4, writeFallbackCover } from "./albumBake";
import type { AudioJobRecord, AudioJobResult } from "./audioJobs";
import type { AlbumTrack } from "../jellyfin/albumCatalog";

export function audioBakeDir(): string {
    const store = process.env.PROXY_STORE_PATH || "./data/proxies.json";
    return path.join(path.dirname(store), "audio-bakes");
}

export function audioBitrate(): number {
    const n = parseInt(process.env.AUDIO_BITRATE || "192000", 10);
    return Number.isFinite(n) && n > 0 ? n : 192000;
}

async function downloadToFile(url: string, dest: string): Promise<void> {
    const response = await fetch(url, {
        headers: { "User-Agent": "Jellyfin VRChat Proxy (jellyfin-vrchat)" },
    });
    if (!response.ok || !response.body) {
        throw new Error(`Download failed (${response.status}) for ${dest}`);
    }
    await pipeline(response.body, createWriteStream(dest));
}

async function resolveBakeSource(bakeKey: string): Promise<{
    coverItemId: string;
    tracks: AlbumTrack[];
}> {
    if (bakeKey.startsWith("mix:")) {
        const albumId = bakeKey.slice(4);
        const album = await client.getAlbumDetails(albumId);
        if (!album) throw new Error("Album not found");
        const tracks = await client.getInstantMixTracks(albumId, 20);
        if (!tracks.length) throw new Error("Instant Mix returned no tracks");
        return { coverItemId: albumId, tracks };
    }

    const album = await client.getAlbumDetails(bakeKey);
    if (album) {
        if (!album.tracks.length) throw new Error("Album has no tracks");
        return { coverItemId: bakeKey, tracks: album.tracks };
    }

    const audio = await client.getAudioTrack(bakeKey);
    if (!audio) throw new Error("Track not found");
    return {
        coverItemId: audio.albumId || bakeKey,
        tracks: [audio.track],
    };
}

export async function runAlbumBakeJob(job: AudioJobRecord): Promise<AudioJobResult> {
    const source = await resolveBakeSource(job.albumId);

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

        const trackPaths: string[] = [];
        for (let i = 0; i < source.tracks.length; i++) {
            const track = source.tracks[i];
            const dest = path.join(workDir, `track-${String(i + 1).padStart(3, "0")}`);
            await downloadToFile(client.buildStaticAudioUrl(track.itemId), dest);
            trackPaths.push(dest);
        }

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
