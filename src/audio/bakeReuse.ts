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
