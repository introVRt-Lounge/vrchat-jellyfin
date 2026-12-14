/**
 * Bake ordered album tracks + a still cover into one H.264/AAC MP4.
 * VRChat Unity players accept that container; they do not play MP3 URLs.
 */

import { execFile } from "child_process";
import { mkdir, writeFile } from "fs/promises";
import path from "path";
import { promisify } from "util";
import ffmpegPath from "ffmpeg-static";
import ffprobe from "ffprobe-static";

const execFileAsync = promisify(execFile);

export function ffmpegBinary(): string {
    return ffmpegPath || "ffmpeg";
}

export function ffprobeBinary(): string {
    return ffprobe.path || "ffprobe";
}

/** Escape a path for an ffmpeg concat demuxer `file '...'` line. */
export function escapeConcatPath(filePath: string): string {
    return filePath.replace(/'/g, "'\\''");
}

export function buildConcatList(trackPaths: string[]): string {
    return trackPaths.map((p) => `file '${escapeConcatPath(p)}'`).join("\n") + (trackPaths.length ? "\n" : "");
}

export function audioBitrateKbps(audioBitrate: number): string {
    const n = Number.isFinite(audioBitrate) && audioBitrate > 0 ? audioBitrate : 192000;
    return `${Math.round(n / 1000)}k`;
}

export function buildAlbumBakeArgs(opts: {
    imagePath: string;
    concatListPath: string;
    outputPath: string;
    audioBitrate: number;
}): string[] {
    return [
        "-y",
        "-loop",
        "1",
        "-framerate",
        "1",
        "-i",
        opts.imagePath,
        "-f",
        "concat",
        "-safe",
        "0",
        "-i",
        opts.concatListPath,
        "-vf",
        "scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p",
        "-r",
        "15",
        "-c:v",
        "libx264",
        "-tune",
        "stillimage",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        audioBitrateKbps(opts.audioBitrate),
        "-ac",
        "2",
        "-ar",
        "44100",
        "-shortest",
        "-movflags",
        "+faststart",
        opts.outputPath,
    ];
}

export async function normalizeTrackAudio(inputPath: string, outputPath: string): Promise<void> {
    await execFileAsync(ffmpegBinary(), [
        "-y",
        "-i",
        inputPath,
        "-vn",
        "-ac",
        "2",
        "-ar",
        "44100",
        "-c:a",
        "pcm_s16le",
        outputPath,
    ]);
}

export async function probeTrackSilence(filePath: string): Promise<{
    durationSec: number;
    silenceSec: number;
}> {
    let durationSec = 0;
    try {
        const probed = await execFileAsync(ffprobeBinary(), [
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
            filePath,
        ]);
        durationSec = Number(String(probed.stdout || "").trim());
    } catch {
        durationSec = 0;
    }
    let silenceSec = 0;
    try {
        const detected = await execFileAsync(
            ffmpegBinary(),
            ["-hide_banner", "-i", filePath, "-af", "silencedetect=noise=-60dB:d=2", "-f", "null", "-"],
            { maxBuffer: 4 * 1024 * 1024 },
        );
        const log = `${detected.stderr || ""}${detected.stdout || ""}`;
        for (const match of log.matchAll(/silence_duration:\s*([0-9.]+)/g)) {
            silenceSec += Number(match[1]);
        }
    } catch (err) {
        const detail = err && typeof err === "object" && "stderr" in err ? String((err as { stderr?: string }).stderr || "") : "";
        for (const match of detail.matchAll(/silence_duration:\s*([0-9.]+)/g)) {
            silenceSec += Number(match[1]);
        }
        if (!detail) throw err;
    }
    return {
        durationSec: Number.isFinite(durationSec) ? durationSec : 0,
        silenceSec,
    };
}

export async function bakeAlbumMp4(opts: {
    imagePath: string;
    trackPaths: string[];
    outputPath: string;
    audioBitrate: number;
    workDir?: string;
}): Promise<void> {
    if (!opts.trackPaths.length) {
        throw new Error("Album has no tracks to bake");
    }
    const workDir = opts.workDir || path.dirname(opts.outputPath);
    await mkdir(workDir, { recursive: true });
    const concatListPath = path.join(workDir, "tracks.txt");
    await writeFile(concatListPath, buildConcatList(opts.trackPaths), "utf8");
    const args = buildAlbumBakeArgs({
        imagePath: opts.imagePath,
        concatListPath,
        outputPath: opts.outputPath,
        audioBitrate: opts.audioBitrate,
    });
    try {
        await execFileAsync(ffmpegBinary(), args, { maxBuffer: 20 * 1024 * 1024 });
    } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        throw new Error(`Album bake failed: ${detail}`);
    }
}

/** Solid fallback cover when the album has no Primary image. */
export async function writeFallbackCover(outputPath: string): Promise<void> {
    await mkdir(path.dirname(outputPath), { recursive: true });
    await execFileAsync(ffmpegBinary(), [
        "-y",
        "-f",
        "lavfi",
        "-i",
        "color=c=0x1f2937:s=720x720:d=1",
        "-frames:v",
        "1",
        outputPath,
    ]);
}
