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
    const store = process.env.PROXY_STORE_PATH || "./data/proxies.json";
    return path.join(path.dirname(store), "audio-bakes");
}
