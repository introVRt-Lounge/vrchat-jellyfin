/**
 * Bake ordered album tracks + a still cover into one H.264/AAC MP4.
 * VRChat Unity players accept that container; they do not play MP3 URLs.
 */

import { execFile, spawn } from "child_process";
import { mkdir, writeFile } from "fs/promises";
import path from "path";
import { promisify } from "util";
import ffmpegPath from "ffmpeg-static";
import ffprobe from "ffprobe-static";
import { encodePercent, parseFfmpegProgressLine, trackAtTime } from "./ffmpegProgress";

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
        "-progress",
        "pipe:1",
        "-nostats",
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

export async function probeTrackDurationMs(filePath: string): Promise<number> {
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
        const sec = Number(String(probed.stdout || "").trim());
        if (Number.isFinite(sec) && sec > 0) return Math.round(sec * 1000);
    } catch {
        return 0;
    }
    return 0;
}

export async function bakeAlbumMp4(opts: {
    imagePath: string;
    trackPaths: string[];
    outputPath: string;
    audioBitrate: number;
    workDir?: string;
    durationsMs?: number[];
    onProgress?: (info: {
        percent: number;
        outTimeMs: number;
        durationMs: number;
        trackIndex: number;
        trackPercent: number;
        label: string;
    }) => void;
}): Promise<void> {
    if (!opts.trackPaths.length) {
        throw new Error("Album has no tracks to bake");
    }
    const workDir = opts.workDir || path.dirname(opts.outputPath);
    await mkdir(workDir, { recursive: true });
    const concatListPath = path.join(workDir, "tracks.txt");
    await writeFile(concatListPath, buildConcatList(opts.trackPaths), "utf8");
    const durationsMs = opts.durationsMs && opts.durationsMs.length === opts.trackPaths.length
        ? opts.durationsMs
        : await Promise.all(opts.trackPaths.map((p) => probeTrackDurationMs(p)));
    const durationMs = durationsMs.reduce((sum, n) => sum + (n > 0 ? n : 0), 0);
    const args = buildAlbumBakeArgs({
        imagePath: opts.imagePath,
        concatListPath,
        outputPath: opts.outputPath,
        audioBitrate: opts.audioBitrate,
    });
    await new Promise<void>((resolve, reject) => {
        const child = spawn(ffmpegBinary(), args, { stdio: ["ignore", "pipe", "pipe"] });
        let stderr = "";
        let buf = "";
        child.stdout?.on("data", (chunk: Buffer) => {
            buf += chunk.toString("utf8");
            const lines = buf.split(/\r?\n/);
            buf = lines.pop() || "";
            for (const line of lines) {
                const tick = parseFfmpegProgressLine(line);
                if (!tick || tick.outTimeMs == null) continue;
                const percent = encodePercent(tick.outTimeMs, durationMs);
                const at = trackAtTime(durationsMs, tick.outTimeMs);
                opts.onProgress?.({
                    percent,
                    outTimeMs: tick.outTimeMs,
                    durationMs,
                    trackIndex: at.index,
                    trackPercent: at.trackPercent,
                    label: `Joining track ${at.index + 1} of ${opts.trackPaths.length}`,
                });
            }
        });
        child.stderr?.on("data", (chunk: Buffer) => {
            stderr += chunk.toString("utf8");
            if (stderr.length > 8000) stderr = stderr.slice(-8000);
        });
        child.on("error", (err) => {
            reject(new Error(`Album bake failed: ${err.message}`));
        });
        child.on("close", (code) => {
            if (code === 0) {
                opts.onProgress?.({
                    percent: 99,
                    outTimeMs: durationMs,
                    durationMs,
                    trackIndex: Math.max(0, opts.trackPaths.length - 1),
                    trackPercent: 100,
                    label: "Finishing MP4",
                });
                resolve();
                return;
            }
            reject(new Error(`Album bake failed: ffmpeg exited ${code}${stderr ? `: ${stderr.trim()}` : ""}`));
        });
    });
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
