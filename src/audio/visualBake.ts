/**
 * Optional MilkDrop picture for an existing Listen bake.
 * lumibake wants one WAV plus a playlist of artist|title|album|duration and an
 * optional fifth art column; the GPU baker may be local (LUMIBAKE_BIN) or a LAN
 * studio service (LUMIBAKE_BAKE_URL) or a ring (LUMIBAKE_BAKE_URLS).
 */

import { spawn } from "child_process";
import { readFile, writeFile } from "fs/promises";
import path from "path";
import { buildConcatList, ffmpegBinary } from "./albumBake";

const VISUAL_SUFFIX = ":viz2";
const LEGACY_VISUAL_SUFFIX = ":viz";

export type PlaylistTrack = {
    artist?: string | null;
    name?: string | null;
    album?: string | null;
    art?: string | null;
};

export function wantVisualBake(value: unknown): boolean {
    return value === true || value === "true";
}

export function withVisualBakeKey(bakeKey: string, visualize: boolean): string {
    const stripped = stripVisualBakeKey(bakeKey).bakeKey;
    return visualize ? `${stripped}${VISUAL_SUFFIX}` : stripped;
}

export function stripVisualBakeKey(bakeKey: string): { bakeKey: string; visualize: boolean } {
    if (bakeKey.endsWith(VISUAL_SUFFIX)) {
        return { bakeKey: bakeKey.slice(0, -VISUAL_SUFFIX.length), visualize: true };
    }
    if (bakeKey.endsWith(LEGACY_VISUAL_SUFFIX)) {
        return { bakeKey: bakeKey.slice(0, -LEGACY_VISUAL_SUFFIX.length), visualize: true };
    }
    return { bakeKey, visualize: false };
}

export function sanitizePlaylistField(value: string | null | undefined): string {
    if (typeof value !== "string") return "";
    return value.replace(/\|/g, "/").replace(/\r?\n/g, " ").trim();
}

function formatDurationSec(durationMs: number): string {
    const sec = Math.max(0, durationMs) / 1000;
    const rounded = Math.round(sec * 100) / 100;
    return Number.isInteger(rounded) ? String(rounded) : String(rounded);
}

export function buildLumibakePlaylist(tracks: PlaylistTrack[], durationsMs: number[]): string {
    return (
        tracks
            .map((track, i) => {
                const durationMs = durationsMs[i] > 0 ? durationsMs[i] : 0;
                const fields = [
                    sanitizePlaylistField(track.artist),
                    sanitizePlaylistField(track.name) || "Untitled",
                    sanitizePlaylistField(track.album),
                    formatDurationSec(durationMs),
                ];
                const art = sanitizePlaylistField(track.art);
                if (art) fields.push(art);
                return fields.join("|");
            })
            .join("\n") + (tracks.length ? "\n" : "")
    );
}

export function bakerUrls(): string[] {
    const ring = (process.env.LUMIBAKE_BAKE_URLS || "")
        .split(",")
        .map((item) => item.trim().replace(/\/$/, ""))
        .filter(Boolean);
    if (ring.length) return ring;
    const single = (process.env.LUMIBAKE_BAKE_URL || "").trim().replace(/\/$/, "");
    return single ? [single] : [];
}

export function visualBakerConfigured(): boolean {
    const bin = (process.env.LUMIBAKE_BIN || "").trim();
    return Boolean(bin || bakerUrls().length);
}

function runProcess(bin: string, args: string[], failLabel: string): Promise<void> {
    return new Promise((resolve, reject) => {
        const child = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"] });
        let stderr = "";
        child.stderr?.on("data", (chunk: Buffer) => {
            stderr += chunk.toString("utf8");
            if (stderr.length > 8000) stderr = stderr.slice(-8000);
        });
        child.on("error", (err) => {
            reject(new Error(`${failLabel}: ${err.message}`));
        });
        child.on("close", (code) => {
            if (code === 0) {
                resolve();
                return;
            }
            reject(new Error(`${failLabel}: exited ${code}${stderr ? `: ${stderr.trim()}` : ""}`));
        });
    });
}

export async function concatTrackWavs(
    trackPaths: string[],
    outputPath: string,
    workDir: string,
): Promise<void> {
    if (!trackPaths.length) throw new Error("No tracks to join for visualization");
    if (trackPaths.length === 1) {
        const { copyFile } = await import("fs/promises");
        await copyFile(trackPaths[0], outputPath);
        return;
    }
    const concatListPath = path.join(workDir, "visual-tracks.txt");
    await writeFile(concatListPath, buildConcatList(trackPaths), "utf8");
    await runProcess(
        ffmpegBinary(),
        [
            "-y",
            "-f",
            "concat",
            "-safe",
            "0",
            "-i",
            concatListPath,
            "-ac",
            "2",
            "-ar",
            "44100",
            "-c:a",
            "pcm_s16le",
            outputPath,
        ],
        "Visualization audio join failed",
    );
}

async function bakeVisualMp4Local(opts: {
    audioPath: string;
    playlistPath: string;
    outputPath: string;
}): Promise<void> {
    const bin = (process.env.LUMIBAKE_BIN || "").trim();
    await runProcess(
        bin,
        [opts.audioPath, opts.outputPath, "1280", "720", opts.playlistPath],
        "lumibake failed",
    );
}

async function bakerHealthy(base: string): Promise<boolean> {
    try {
        const response = await fetch(`${base}/healthz`, { signal: AbortSignal.timeout(1500) });
        return response.ok;
    } catch {
        return false;
    }
}

async function bakeVisualMp4Remote(opts: {
    audioPath: string;
    playlistPath: string;
    outputPath: string;
    base: string;
}): Promise<void> {
    const base = opts.base;
    const token = (process.env.LUMIBAKE_BAKE_TOKEN || "").trim();
    const audio = await readFile(opts.audioPath);
    const playlist = await readFile(opts.playlistPath);
    const form = new FormData();
    form.append("audio", new Blob([audio]), "mix.wav");
    form.append("playlist", new Blob([playlist]), "playlist.txt");
    const playlistDir = path.dirname(opts.playlistPath);
    const seen = new Set<string>();
    for (const line of playlist.toString("utf8").split(/\r?\n/)) {
        const art = line.split("|")[4]?.trim();
        if (!art) continue;
        const artName = path.basename(art);
        if (!artName || artName === "." || artName === ".." || seen.has(artName)) continue;
        seen.add(artName);
        try {
            const bytes = await readFile(path.join(playlistDir, artName));
            form.append("art", new Blob([bytes]), artName);
        } catch {
            // Missing art leaves the baker on titles alone.
        }
    }
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    const response = await fetch(`${base}/bake`, {
        method: "POST",
        headers,
        body: form,
    });
    if (!response.ok) {
        const detail = await response.text().catch(() => "");
        throw new Error(
            `Visualization baker failed (${response.status})${detail ? `: ${detail.slice(0, 300)}` : ""}`,
        );
    }
    const buf = Buffer.from(await response.arrayBuffer());
    if (buf.length < 32) throw new Error("Visualization baker returned an empty MP4");
    await writeFile(opts.outputPath, buf);
}

export async function bakeVisualMp4(opts: {
    audioPath: string;
    playlistPath: string;
    outputPath: string;
}): Promise<void> {
    if ((process.env.LUMIBAKE_BIN || "").trim()) {
        await bakeVisualMp4Local(opts);
        return;
    }
    const urls = bakerUrls();
    if (urls.length) {
        const errors: string[] = [];
        for (const base of urls) {
            if (!(await bakerHealthy(base))) {
                errors.push(`${base}: unhealthy`);
                continue;
            }
            try {
                await bakeVisualMp4Remote({ ...opts, base });
                return;
            } catch (err) {
                const detail = err instanceof Error ? err.message : String(err);
                errors.push(`${base}: ${detail}`);
            }
        }
        throw new Error(`Visualization baker ring failed: ${errors.join("; ")}`);
    }
    throw new Error("Visualization baker is not configured");
}
