import { readLidarrConfig } from "./lidarrClient";

export interface AlbumRequestFeatureConfig {
    enabled: boolean;
    pollMs: number;
}

export function buildAlbumRequestFeatureConfig(
    env: NodeJS.ProcessEnv = process.env,
): AlbumRequestFeatureConfig {
    const lidarr = readLidarrConfig(env);
    const enabled = Boolean(lidarr);
    const pollMs = Math.max(15_000, parseInt(env.ALBUM_REQUEST_POLL_MS || "60000", 10) || 60_000);
    return { enabled, pollMs };
}
