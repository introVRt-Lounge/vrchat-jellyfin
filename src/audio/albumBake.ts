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
import { encodePercent, parseFfmpegProgressLine, stagePercent, trackAtTime } from "./ffmpegProgress";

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

const STILL_VIDEO_ARGS = [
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
] as const;

/** Fixed square still so per-track mix segments can concat with `-c copy`. */
const MIX_STILL_VIDEO_ARGS = [
    "-vf",
    "scale=720:720:force_original_aspect_ratio=decrease,pad=720:720:(ow-iw)/2:(oh-ih)/2,format=yuv420p",
    "-r",
    "15",
    "-c:v",
    "libx264",
    "-tune",
    "stillimage",
    "-pix_fmt",
    "yuv420p",
] as const;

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
        ...STILL_VIDEO_ARGS,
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

/** One still + one wav into a short MP4 segment (mix per-track covers). */
export function buildTrackSegmentArgs(opts: {
    imagePath: string;
    audioPath: string;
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
        "-i",
        opts.audioPath,
        ...MIX_STILL_VIDEO_ARGS,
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

export function usesPerTrackCovers(imagePaths: string[] | undefined, trackCount: number): boolean {
    return Array.isArray(imagePaths) && imagePaths.length === trackCount && trackCount > 0;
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

export type TrackSilence = {
    durationSec: number;
    silenceSec: number;
    /** Dead air before the first audible sample - the DJ cue-in point. */
    headSilenceSec: number;
    /** Dead air after the last audible sample - the DJ cue-out point. */
    tailSilenceSec: number;
};

export type TrackLoudness = {
    /** EBU R128 integrated loudness, or null when ffmpeg could not measure it. */
    integratedLufs: number | null;
    truePeakDb: number | null;
};

/** silencedetect reports gaps at or above this length; short enough to find cue points. */
const SILENCE_WINDOW_SEC = 0.3;
/** A gap this close to either edge counts as head or tail dead air. */
const EDGE_TOLERANCE_SEC = 0.05;

/** Pull integrated loudness and true peak out of an `ebur128` summary block. */
export function parseEbur128Summary(log: string): TrackLoudness {
    const read = (pattern: RegExp): number | null => {
        const matches = [...log.matchAll(pattern)];
        const last = matches[matches.length - 1];
        if (!last) return null;
        const value = Number(last[1]);
        return Number.isFinite(value) ? value : null;
    };
    return {
        integratedLufs: read(/^\s*I:\s*(-?[0-9.]+)\s*LUFS/gm),
        truePeakDb: read(/^\s*Peak:\s*(-?[0-9.]+)\s*dBFS/gm),
    };
}

export function parseSilenceLog(
    log: string,
    durationSec: number,
): Pick<TrackSilence, "silenceSec" | "headSilenceSec" | "tailSilenceSec"> {
    let silenceSec = 0;
    let headSilenceSec = 0;
    let tailSilenceSec = 0;
    let openStart: number | null = null;
    for (const match of log.matchAll(/silence_(start|end):\s*(-?[0-9.]+)/g)) {
        const value = Number(match[2]);
        if (!Number.isFinite(value)) continue;
        if (match[1] === "start") {
            openStart = value;
            continue;
        }
        if (openStart == null) continue;
        if (openStart <= EDGE_TOLERANCE_SEC) headSilenceSec = Math.max(0, value);
        if (durationSec > 0 && value >= durationSec - EDGE_TOLERANCE_SEC) {
            tailSilenceSec = Math.max(0, durationSec - openStart);
        }
        openStart = null;
    }
    // A file that fades out into silence leaves the last region unterminated.
    if (openStart != null && durationSec > 0) {
        tailSilenceSec = Math.max(tailSilenceSec, durationSec - openStart);
    }
    for (const match of log.matchAll(/silence_duration:\s*([0-9.]+)/g)) {
        silenceSec += Number(match[1]);
    }
    if (openStart != null && durationSec > 0) {
        silenceSec += Math.max(0, durationSec - openStart);
    }
    // Head and tail cannot overlap; a track that is all silence is caught upstream.
    if (durationSec > 0 && headSilenceSec + tailSilenceSec > durationSec) {
        tailSilenceSec = Math.max(0, durationSec - headSilenceSec);
    }
    return { silenceSec, headSilenceSec, tailSilenceSec };
}

export async function probeTrackSilence(filePath: string): Promise<TrackSilence> {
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
    if (!Number.isFinite(durationSec)) durationSec = 0;
    let log = "";
    try {
        const detected = await execFileAsync(
            ffmpegBinary(),
            [
                "-hide_banner",
                "-i",
                filePath,
                "-af",
                `silencedetect=noise=-60dB:d=${SILENCE_WINDOW_SEC}`,
                "-f",
                "null",
                "-",
            ],
            { maxBuffer: 8 * 1024 * 1024 },
        );
        log = `${detected.stderr || ""}${detected.stdout || ""}`;
    } catch (err) {
        const detail = err && typeof err === "object" && "stderr" in err ? String((err as { stderr?: string }).stderr || "") : "";
        if (!detail) throw err;
        log = detail;
    }
    return {
        durationSec,
        ...parseSilenceLog(log, durationSec),
    };
}

/**
 * R128 loudness for DJ auto gain. `ebur128` is roughly five times faster than a
 * `loudnorm` analysis pass; a failed measurement leaves the track at unity gain
 * rather than failing the bake.
 */
export async function probeTrackLoudness(filePath: string): Promise<TrackLoudness> {
    try {
        const probed = await execFileAsync(
            ffmpegBinary(),
            [
                "-hide_banner",
                "-nostats",
                "-i",
                filePath,
                "-af",
                "ebur128=peak=true:framelog=quiet",
                "-f",
                "null",
                "-",
            ],
            { maxBuffer: 8 * 1024 * 1024 },
        );
        return parseEbur128Summary(`${probed.stderr || ""}${probed.stdout || ""}`);
    } catch (err) {
        const detail = err && typeof err === "object" && "stderr" in err ? String((err as { stderr?: string }).stderr || "") : "";
        return parseEbur128Summary(detail);
    }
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

type BakeProgressFn = (info: {
    percent: number;
    outTimeMs: number;
    durationMs: number;
    trackIndex: number;
    trackPercent: number;
    label: string;
}) => void;

function runFfmpegWithProgress(
    args: string[],
    opts: {
        durationMs: number;
        durationsMs: number[];
        trackOffsetMs?: number;
        trackCount: number;
        onProgress?: BakeProgressFn;
        failLabel: string;
        /** Clamp this pass to one slice of the job bar (multi-pass bakes). */
        percentFrom?: number;
        percentTo?: number;
    },
): Promise<void> {
    const trackOffsetMs = opts.trackOffsetMs || 0;
    return new Promise<void>((resolve, reject) => {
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
                const absoluteOut = trackOffsetMs + tick.outTimeMs;
                const percent =
                    opts.percentFrom != null && opts.percentTo != null
                        ? stagePercent(absoluteOut, opts.durationMs, opts.percentFrom, opts.percentTo)
                        : encodePercent(absoluteOut, opts.durationMs);
                const at = trackAtTime(opts.durationsMs, absoluteOut);
                opts.onProgress?.({
                    percent,
                    outTimeMs: absoluteOut,
                    durationMs: opts.durationMs,
                    trackIndex: at.index,
                    trackPercent: at.trackPercent,
                    label: `Joining track ${at.index + 1} of ${opts.trackCount}`,
                });
            }
        });
        child.stderr?.on("data", (chunk: Buffer) => {
            stderr += chunk.toString("utf8");
            if (stderr.length > 8000) stderr = stderr.slice(-8000);
        });
        child.on("error", (err) => {
            reject(new Error(`${opts.failLabel}: ${err.message}`));
        });
        child.on("close", (code) => {
            if (code === 0) {
                resolve();
                return;
            }
            reject(
                new Error(
                    `${opts.failLabel}: ffmpeg exited ${code}${stderr ? `: ${stderr.trim()}` : ""}`,
                ),
            );
        });
    });
}

export async function bakeAlbumMp4(opts: {
    imagePath: string;
    /** When set (same length as trackPaths), each track keeps its own still. */
    imagePaths?: string[];
    trackPaths: string[];
    outputPath: string;
    audioBitrate: number;
    workDir?: string;
    durationsMs?: number[];
    onProgress?: BakeProgressFn;
}): Promise<void> {
    if (!opts.trackPaths.length) {
        throw new Error("Album has no tracks to bake");
    }
    const workDir = opts.workDir || path.dirname(opts.outputPath);
    await mkdir(workDir, { recursive: true });
    const durationsMs =
        opts.durationsMs && opts.durationsMs.length === opts.trackPaths.length
            ? opts.durationsMs
            : await Promise.all(opts.trackPaths.map((p) => probeTrackDurationMs(p)));
    const durationMs = durationsMs.reduce((sum, n) => sum + (n > 0 ? n : 0), 0);

    if (usesPerTrackCovers(opts.imagePaths, opts.trackPaths.length)) {
        const imagePaths = opts.imagePaths!;
        const segmentPaths: string[] = [];
        let elapsed = 0;
        for (let i = 0; i < opts.trackPaths.length; i += 1) {
            const segmentPath = path.join(workDir, `seg-${String(i + 1).padStart(3, "0")}.mp4`);
            const args = buildTrackSegmentArgs({
                imagePath: imagePaths[i],
                audioPath: opts.trackPaths[i],
                outputPath: segmentPath,
                audioBitrate: opts.audioBitrate,
            });
            await runFfmpegWithProgress(args, {
                durationMs,
                durationsMs,
                trackOffsetMs: elapsed,
                trackCount: opts.trackPaths.length,
                onProgress: opts.onProgress,
                failLabel: `Mix segment ${i + 1} bake failed`,
            });
            segmentPaths.push(segmentPath);
            elapsed += durationsMs[i] > 0 ? durationsMs[i] : 0;
        }
        const concatListPath = path.join(workDir, "segments.txt");
        await writeFile(concatListPath, buildConcatList(segmentPaths), "utf8");
        await execFileAsync(ffmpegBinary(), [
            "-y",
            "-f",
            "concat",
            "-safe",
            "0",
            "-i",
            concatListPath,
            "-c",
            "copy",
            "-movflags",
            "+faststart",
            opts.outputPath,
        ]);
        opts.onProgress?.({
            percent: 99,
            outTimeMs: durationMs,
            durationMs,
            trackIndex: Math.max(0, opts.trackPaths.length - 1),
            trackPercent: 100,
            label: "Finishing MP4",
        });
        return;
    }

    const concatListPath = path.join(workDir, "tracks.txt");
    await writeFile(concatListPath, buildConcatList(opts.trackPaths), "utf8");
    const args = buildAlbumBakeArgs({
        imagePath: opts.imagePath,
        concatListPath,
        outputPath: opts.outputPath,
        audioBitrate: opts.audioBitrate,
    });
    await runFfmpegWithProgress(args, {
        durationMs,
        durationsMs,
        trackCount: opts.trackPaths.length,
        onProgress: opts.onProgress,
        failLabel: "Album bake failed",
    });
    opts.onProgress?.({
        percent: 99,
        outTimeMs: durationMs,
        durationMs,
        trackIndex: Math.max(0, opts.trackPaths.length - 1),
        trackPercent: 100,
        label: "Finishing MP4",
    });
}

/** One still over a pre-mixed audio file (crossfaded sets keep one cover). */
export function buildStillAudioBakeArgs(opts: {
    imagePath: string;
    audioPath: string;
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
        "-i",
        opts.audioPath,
        ...STILL_VIDEO_ARGS,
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

/** Silent fixed-size still clip; segments concat with `-c copy` before the mux. */
export function buildStillSegmentArgs(opts: {
    imagePath: string;
    durationMs: number;
    outputPath: string;
}): string[] {
    return [
        "-y",
        "-loop",
        "1",
        "-framerate",
        "15",
        "-i",
        opts.imagePath,
        "-t",
        String(Math.max(1, Math.round(opts.durationMs)) / 1000),
        ...MIX_STILL_VIDEO_ARGS,
        "-an",
        "-movflags",
        "+faststart",
        "-progress",
        "pipe:1",
        "-nostats",
        opts.outputPath,
    ];
}

export function buildStillMuxArgs(opts: {
    videoPath: string;
    audioPath: string;
    outputPath: string;
    audioBitrate: number;
}): string[] {
    return [
        "-y",
        "-i",
        opts.videoPath,
        "-i",
        opts.audioPath,
        "-c:v",
        "copy",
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

/** The last still runs long so `-shortest` trims video, never the mixed audio. */
const STILL_TAIL_PAD_MS = 500;

/**
 * Lay stills over an already-mixed audio file. One cover gets the loop-image
 * path; per-track covers get one silent segment each, concat-copied and muxed,
 * so differing cover sizes never reach a concat demuxer.
 */
export async function bakeStillsOverAudioMp4(opts: {
    imagePath: string;
    imagePaths?: string[];
    audioPath: string;
    /** Screen time per cover on the mixed timeline. */
    stillDurationsMs?: number[];
    outputPath: string;
    audioBitrate: number;
    workDir: string;
    onProgress?: BakeProgressFn;
    percentFrom?: number;
    percentTo?: number;
}): Promise<void> {
    await mkdir(opts.workDir, { recursive: true });
    const stills = opts.stillDurationsMs || [];
    const perTrack =
        usesPerTrackCovers(opts.imagePaths, stills.length) && stills.some((ms) => ms > 0);
    const durationMs = stills.reduce((sum, n) => sum + (n > 0 ? n : 0), 0);
    const percentFrom = opts.percentFrom ?? 50;
    const percentTo = opts.percentTo ?? 99;

    if (!perTrack) {
        await runFfmpegWithProgress(
            buildStillAudioBakeArgs({
                imagePath: opts.imagePath,
                audioPath: opts.audioPath,
                outputPath: opts.outputPath,
                audioBitrate: opts.audioBitrate,
            }),
            {
                durationMs,
                durationsMs: stills.length ? stills : [durationMs],
                trackCount: Math.max(1, stills.length),
                onProgress: opts.onProgress,
                failLabel: "Crossfade bake failed",
                percentFrom,
                percentTo,
            },
        );
        return;
    }

    const imagePaths = opts.imagePaths!;
    const segmentPaths: string[] = [];
    let elapsed = 0;
    const lastShown = stills.reduce((last, ms, i) => (ms > 0 ? i : last), 0);
    for (let i = 0; i < stills.length; i += 1) {
        if (!(stills[i] > 0)) continue;
        const segmentPath = path.join(opts.workDir, `still-${String(i + 1).padStart(3, "0")}.mp4`);
        await runFfmpegWithProgress(
            buildStillSegmentArgs({
                imagePath: imagePaths[i],
                durationMs: stills[i] + (i === lastShown ? STILL_TAIL_PAD_MS : 0),
                outputPath: segmentPath,
            }),
            {
                durationMs,
                durationsMs: stills,
                trackOffsetMs: elapsed,
                trackCount: stills.length,
                onProgress: opts.onProgress,
                failLabel: `Still ${i + 1} bake failed`,
                percentFrom,
                percentTo: percentTo - 2,
            },
        );
        segmentPaths.push(segmentPath);
        elapsed += stills[i];
    }
    const concatListPath = path.join(opts.workDir, "stills.txt");
    await writeFile(concatListPath, buildConcatList(segmentPaths), "utf8");
    const silentVideoPath = path.join(opts.workDir, "stills.mp4");
    await execFileAsync(ffmpegBinary(), [
        "-y",
        "-f",
        "concat",
        "-safe",
        "0",
        "-i",
        concatListPath,
        "-c",
        "copy",
        silentVideoPath,
    ]);
    await runFfmpegWithProgress(
        buildStillMuxArgs({
            videoPath: silentVideoPath,
            audioPath: opts.audioPath,
            outputPath: opts.outputPath,
            audioBitrate: opts.audioBitrate,
        }),
        {
            durationMs,
            durationsMs: stills,
            trackCount: stills.length,
            onProgress: opts.onProgress,
            failLabel: "Crossfade mux failed",
            percentFrom: percentTo - 2,
            percentTo,
        },
    );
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
