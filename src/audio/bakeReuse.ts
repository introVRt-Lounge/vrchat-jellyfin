import { defaultCrossfadeSeconds, withCrossfadeBakeKey } from "./crossfade";
import { withBeatmatchBakeKey } from "./beatmatch";
import { withVisualBakeKey } from "./visualBake";

export type RenderProfile = {
    visualize?: boolean;
    crossfadeSeconds?: number;
    beatmatch?: boolean;
};

/**
 * The render profile is part of a bake's identity, so the same running order
 * with visuals, crossfades, or beatmatching is a different artefact. One helper
 * keeps the bake route and the "already pressed?" check from drifting apart -
 * a check that ignored one modifier would offer the wrong existing link.
 */
export function composeBakeKey(bakeKey: string, opts: RenderProfile = {}): string {
    // Beatmatching only has somewhere to land if the tracks overlap.
    const crossfadeSeconds = opts.crossfadeSeconds || 0;
    const overlapSeconds =
        opts.beatmatch && !crossfadeSeconds ? defaultCrossfadeSeconds() : crossfadeSeconds;
    return withVisualBakeKey(
        withBeatmatchBakeKey(
            withCrossfadeBakeKey(bakeKey, overlapSeconds),
            Boolean(opts.beatmatch) && overlapSeconds > 0,
        ),
        Boolean(opts.visualize),
    );
}

export type BakeProxyLike = {
    id: string;
    itemId: string;
    createdAt: Date;
    ttlMs?: number | null;
    options?: { bakedFilePath?: string } | null;
};

function isExpired(proxy: BakeProxyLike, now: Date): boolean {
    const ttl = typeof proxy.ttlMs === "number" && proxy.ttlMs > 0 ? proxy.ttlMs : 0;
    if (!ttl) return false;
    return now.getTime() - proxy.createdAt.getTime() > ttl;
}

function bakedPath(proxy: BakeProxyLike): string | null {
    const filePath = proxy.options?.bakedFilePath;
    if (typeof filePath !== "string") return null;
    const trimmed = filePath.trim();
    return trimmed ? trimmed : null;
}

/** Newest unexpired baked capability for this item, if the file path is still recorded. */
export function findReusableBake<T extends BakeProxyLike>(
    proxies: T[],
    itemId: string,
    now: Date = new Date(),
): T | null {
    let best: T | null = null;
    for (const proxy of proxies) {
        if (!proxy || proxy.itemId !== itemId) continue;
        if (!bakedPath(proxy)) continue;
        if (isExpired(proxy, now)) continue;
        if (!best || proxy.createdAt.getTime() > best.createdAt.getTime()) {
            best = proxy;
        }
    }
    return best;
}
