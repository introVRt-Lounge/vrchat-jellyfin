import { spawn } from "child_process";
import fs from "fs";
import path from "path";
import { parseYoutubeWatchUrl } from "./youtubePaste";
import { ytdlpJsRuntimeArgs } from "./youtubeSearch";

export interface YoutubeAcquireJob {
    id: string;
    status: "queued" | "running" | "ready" | "failed";
    title: string | null;
    watchUrl: string;
}

const jobs = new Map<string, YoutubeAcquireJob>();

function ytdlpBin(): string {
    return (process.env.YTDLP_PATH || "yt-dlp").trim() || "yt-dlp";
}

function acquireDir(): string {
    return (process.env.YOUTUBE_ACQUIRE_DIR || "").trim();
}

export async function startYoutubeAcquire(rawUrl: string): Promise<YoutubeAcquireJob> {
    const watchUrl = parseYoutubeWatchUrl(rawUrl);
    if (!watchUrl) throw new Error("invalid watch url");
    const dest = acquireDir();
    if (!dest) throw new Error("acquire dir missing");
    fs.mkdirSync(dest, { recursive: true });

    const id = `yt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    const job: YoutubeAcquireJob = { id, status: "queued", title: null, watchUrl };
    jobs.set(id, job);

    void runAcquire(job, dest);
    return job;
}

startYoutubeAcquire.jobs = jobs;

async function runAcquire(job: YoutubeAcquireJob, dest: string): Promise<void> {
    job.status = "running";
    const outtmpl = path.join(dest, "%(uploader).80B", "%(title).120B [%(id)s].%(ext)s");
    await new Promise<void>((resolve) => {
        const child = spawn(
            ytdlpBin(),
            [
                ...ytdlpJsRuntimeArgs(),
                "--no-playlist",
                "--extract-audio",
                "--audio-format",
                "mp3",
                "--audio-quality",
                "0",
                "--restrict-filenames",
                "-o",
                outtmpl,
                job.watchUrl,
            ],
            { stdio: ["ignore", "pipe", "pipe"] },
        );
        child.on("error", () => {
            job.status = "failed";
            resolve();
        });
        child.on("close", (code) => {
            job.status = code === 0 ? "ready" : "failed";
            resolve();
        });
    });
}
