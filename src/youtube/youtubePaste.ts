const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

export interface YoutubeHitInput {
    videoId: string;
    title: string;
    channel: string | null;
    durationSec: number | null;
}

export interface YoutubePublicHit {
    videoId: string;
    title: string;
    channel: string | null;
    durationSec: number | null;
    watchUrl: string;
}

export function youtubePasteEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
    const raw = (env.YOUTUBE_PASTE || "1").trim().toLowerCase();
    return raw !== "0" && raw !== "false" && raw !== "off";
}

export function youtubeAcquireEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
    const dest = (env.YOUTUBE_ACQUIRE_DIR || "").trim();
    const raw = (env.YOUTUBE_ACQUIRE || "").trim().toLowerCase();
    if (raw === "0" || raw === "false" || raw === "off") return false;
    return Boolean(dest);
}

export function canonicalWatchUrl(videoId: string): string | null {
    if (!VIDEO_ID.test(videoId)) return null;
    return `https://www.youtube.com/watch?v=${videoId}`;
}

export function parseYoutubeWatchUrl(raw: string): string | null {
    const text = (raw || "").trim();
    if (!text) return null;
    if (VIDEO_ID.test(text)) return canonicalWatchUrl(text);

    let url: URL;
    try {
        url = new URL(text);
    } catch {
        return null;
    }
    const host = url.hostname.replace(/^www\./, "").toLowerCase();
    if (host === "youtu.be") {
        const id = url.pathname.split("/").filter(Boolean)[0] || "";
        return canonicalWatchUrl(id);
    }
    if (host === "youtube.com" || host === "m.youtube.com" || host === "music.youtube.com") {
        const v = url.searchParams.get("v") || "";
        if (VIDEO_ID.test(v)) return canonicalWatchUrl(v);
        const parts = url.pathname.split("/").filter(Boolean);
        if ((parts[0] === "shorts" || parts[0] === "embed" || parts[0] === "live") && parts[1]) {
            return canonicalWatchUrl(parts[1]);
        }
    }
    return null;
}

export function publicYoutubeHit(input: YoutubeHitInput): YoutubePublicHit {
    const watchUrl = canonicalWatchUrl(input.videoId) || "";
    return {
        videoId: input.videoId,
        title: input.title,
        channel: input.channel,
        durationSec: input.durationSec,
        watchUrl,
    };
}
