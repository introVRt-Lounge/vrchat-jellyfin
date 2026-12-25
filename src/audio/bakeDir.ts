import path from "path";

/**
 * Where finished bakes live.
 *
 * A one-hour visual bake is about 1.7 GB, so this directory wants a disk with
 * room, not whichever volume happens to hold the small JSON stores. Hanging it
 * off PROXY_STORE_PATH put it inside the `/data` docker volume on the system
 * NVMe (#217); AUDIO_BAKE_DIR lets the deployment point it somewhere with
 * headroom. Unset, the old path is kept so nothing moves under an existing
 * install.
 *
 * Treat the directory as owned by this process: the startup sweep deletes
 * bakes in it that no live capability points at.
 */
export function audioBakeDir(): string {
    const configured = process.env.AUDIO_BAKE_DIR?.trim();
    if (configured) {
        return configured;
    }
    return legacyAudioBakeDir();
}

/**
 * Where bakes landed before AUDIO_BAKE_DIR existed: beside the proxy store.
 *
 * Nothing new is written here once AUDIO_BAKE_DIR is set, but files minted
 * before the move are still on that disk and their capability records still
 * name them.
 */
export function legacyAudioBakeDir(): string {
    const store = process.env.PROXY_STORE_PATH || "./data/proxies.json";
    return path.join(path.dirname(store), "audio-bakes");
}

/**
 * Every directory a bake may legitimately be *read* from, newest first.
 *
 * Setting AUDIO_BAKE_DIR on a live install must not kill URLs already handed
 * out (#221), so containment for an existing capability is checked against
 * this set rather than the configured directory alone. Writing and sweeping
 * still happen only in `audioBakeDir()` - a legacy bake is readable until its
 * capability expires, at which point ProxyManager unlinks it by its recorded
 * path.
 */
export function allowedBakeRoots(): string[] {
    const seen = new Set<string>();
    const roots: string[] = [];
    for (const root of [audioBakeDir(), legacyAudioBakeDir()]) {
        const resolved = path.resolve(root);
        if (seen.has(resolved)) continue;
        seen.add(resolved);
        roots.push(root);
    }
    return roots;
}
