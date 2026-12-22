import { defaultCrossfadeSeconds, withCrossfadeBakeKey } from "./crossfade";
import { withBeatmatchBakeKey } from "./beatmatch";
import { withContinuousBakeKey } from "./djStructure";
import { withSetOrderBakeKey } from "./djSetOrder";
import { withVisualBakeKey } from "./visualBake";

export type RenderProfile = {
    visualize?: boolean;
    crossfadeSeconds?: number;
    beatmatch?: boolean;
    /** Cut intros and outros, switch on a phrase boundary (#191). */
    continuous?: boolean;
    /** Play the operator's running order instead of an arranged one (#203). */
    keepOrder?: boolean;
};

/**
 * The render profile is part of a bake's identity, so the same running order
 * with visuals, crossfades, or beatmatching is a different artefact. One helper
 * keeps the bake route and the "already pressed?" check from drifting apart -
 * a check that ignored one modifier would offer the wrong existing link.
 */
export function composeBakeKey(bakeKey: string, opts: RenderProfile = {}): string {
    // A continuous mix needs the beat grid, which needs the tempo pass, which
    // needs an overlap to land in: each modifier implies the one below it.
    const crossfadeSeconds = opts.crossfadeSeconds || 0;
    const wantsMatch = Boolean(opts.beatmatch) || Boolean(opts.continuous);
    const overlapSeconds = wantsMatch && !crossfadeSeconds ? defaultCrossfadeSeconds() : crossfadeSeconds;
    const matched = wantsMatch && overlapSeconds > 0;
    const continuous = Boolean(opts.continuous) && matched;
    return withVisualBakeKey(
        withSetOrderBakeKey(
            withContinuousBakeKey(
                withBeatmatchBakeKey(withCrossfadeBakeKey(bakeKey, overlapSeconds), matched),
                continuous,
            ),
            // Only a continuous mix arranges the order, so only it can keep one.
            continuous && Boolean(opts.keepOrder),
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
