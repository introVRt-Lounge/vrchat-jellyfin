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

/** True when the baked file sits under the configured bake directory. */
export function isSafeBakedPath(filePath: string, bakeDir: string): boolean {
    const resolvedFile = path.resolve(filePath);
    const resolvedDir = path.resolve(bakeDir);
    const prefix = resolvedDir.endsWith(path.sep) ? resolvedDir : resolvedDir + path.sep;
    return resolvedFile === resolvedDir || resolvedFile.startsWith(prefix);
}
