import { spawn } from "child_process";
import fetch from "node-fetch";
import { parseYoutubeWatchUrl, publicYoutubeHit, type YoutubePublicHit } from "./youtubePaste";

function ytdlpBin(env: NodeJS.ProcessEnv = process.env): string {
    return (env.YTDLP_PATH || "yt-dlp").trim() || "yt-dlp";
}

/** Prod image has Node, not Deno. Node is off unless named explicitly. */
export function ytdlpJsRuntimeArgs(): string[] {
    return ["--js-runtimes", "node"];
}

function runJson(bin: string, args: string[], timeoutMs = 20000): Promise<unknown> {
    return new Promise((resolve, reject) => {
        const child = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"] });
        let stdout = "";
        let stderr = "";
        const timer = setTimeout(() => {
            child.kill("SIGKILL");
            reject(new Error("youtube search timed out"));
        }, timeoutMs);
        child.stdout.on("data", (chunk) => {
            stdout += String(chunk);
        });
        child.stderr.on("data", (chunk) => {
            stderr += String(chunk);
        });
        child.on("error", (err) => {
            clearTimeout(timer);
            reject(err);
        });
        child.on("close", (code) => {
            clearTimeout(timer);
            if (code !== 0) {
                reject(new Error("youtube search failed"));
                return;
            }
            try {
                resolve(JSON.parse(stdout));
            } catch {
                reject(new Error("youtube search returned invalid json"));
            }
        });
        void stderr;
    });
}

async function searchWithApi(query: string, key: string, limit: number): Promise<YoutubePublicHit[]> {
    const url =
        "https://www.googleapis.com/youtube/v3/search?" +
        new URLSearchParams({
            part: "snippet",
            type: "video",
            maxResults: String(limit),
            q: query,
            key,
        }).toString();
    const res = await fetch(url);
    if (!res.ok) throw new Error("youtube search failed");
    const data = (await res.json()) as { items?: Array<Record<string, unknown>> };
    const items = Array.isArray(data.items) ? data.items : [];
    const hits: YoutubePublicHit[] = [];
    for (const item of items) {
        const idObj = item.id && typeof item.id === "object" ? (item.id as Record<string, unknown>) : null;
        const videoId = idObj && typeof idObj.videoId === "string" ? idObj.videoId : "";
        const snippet =
            item.snippet && typeof item.snippet === "object"
                ? (item.snippet as Record<string, unknown>)
                : {};
        if (!videoId) continue;
        hits.push(
            publicYoutubeHit({
                videoId,
                title: typeof snippet.title === "string" ? snippet.title : "YouTube video",
                channel: typeof snippet.channelTitle === "string" ? snippet.channelTitle : null,
                durationSec: null,
            }),
        );
    }
    return hits;
}

async function searchWithYtdlp(query: string, limit: number): Promise<YoutubePublicHit[]> {
    const data = (await runJson(ytdlpBin(), [
        ...ytdlpJsRuntimeArgs(),
        "--flat-playlist",
        "--dump-single-json",
        "--no-warnings",
        `ytsearch${limit}:${query}`,
    ])) as { entries?: Array<Record<string, unknown>> };
    const entries = Array.isArray(data.entries) ? data.entries : [];
    const hits: YoutubePublicHit[] = [];
    for (const entry of entries) {
        const videoId = typeof entry.id === "string" ? entry.id : "";
        if (!videoId) continue;
        hits.push(
            publicYoutubeHit({
                videoId,
                title: typeof entry.title === "string" ? entry.title : "YouTube video",
                channel:
                    (typeof entry.channel === "string" && entry.channel) ||
                    (typeof entry.uploader === "string" && entry.uploader) ||
                    null,
                durationSec: typeof entry.duration === "number" ? entry.duration : null,
            }),
        );
    }
    return hits;
}

export async function searchYoutube(query: string, limit = 5): Promise<YoutubePublicHit[]> {
    const q = query.trim();
    if (!q) return [];
    const pasted = parseYoutubeWatchUrl(q);
    if (pasted) {
        const videoId = pasted.split("v=")[1];
        return [
            publicYoutubeHit({
                videoId,
                title: "YouTube video",
                channel: null,
                durationSec: null,
            }),
        ];
    }
    const apiKey = (process.env.YOUTUBE_API_KEY || "").trim();
    if (apiKey) return searchWithApi(q, apiKey, limit);
    return searchWithYtdlp(q, limit);
}
