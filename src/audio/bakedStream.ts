import path from "path";

export type BakedProxyLike = {
    itemId?: string;
    options?: {
        bakedFilePath?: string;
    } | null;
} | null | undefined;

export function bakedAudioFilePath(proxy: BakedProxyLike): string | null {
    const filePath = proxy?.options?.bakedFilePath;
    if (typeof filePath !== "string") return null;
    const trimmed = filePath.trim();
    return trimmed ? trimmed : null;
}

export function isBakedAudioProxy(proxy: BakedProxyLike): boolean {
    return bakedAudioFilePath(proxy) != null;
}

/**
 * True when the baked file resolves inside one of the allowed roots.
 *
 * The point of the check is to refuse a persisted record that names something
 * that is not a bake at all - `/etc/shadow`, say - so it has to be containment
 * and not a string compare. It is not a lock on one directory: a capability
 * keeps the absolute path it was minted with, so checking only the *currently
 * configured* bake dir 404'd every outstanding URL the moment AUDIO_BAKE_DIR
 * moved, for files still sitting on disk where the record said (#221).
 *
 * Pass every root a bake may legitimately live in; see `allowedBakeRoots()`.
 * An empty set allows nothing.
 */
export function isSafeBakedPath(
    filePath: string,
    allowedRoots: string | readonly string[],
): boolean {
    const roots = typeof allowedRoots === "string" ? [allowedRoots] : allowedRoots;
    const resolvedFile = path.resolve(filePath);
    for (const root of roots ?? []) {
        if (typeof root !== "string") continue;
        const trimmed = root.trim();
        if (!trimmed) continue;
        const resolvedDir = path.resolve(trimmed);
        const prefix = resolvedDir.endsWith(path.sep) ? resolvedDir : resolvedDir + path.sep;
        if (resolvedFile === resolvedDir || resolvedFile.startsWith(prefix)) return true;
    }
    return false;
}
