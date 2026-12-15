import { existsSync } from "fs";

export const PRODUCTION_JELLYFIN_DEVICE_ID = "jellyfin-vrchat";

/**
 * Jellyfin logs out existing sessions for the same user+DeviceId on login.
 * Prod and dev must not share a DeviceId or they invalidate each other.
 */
export function resolveJellyfinDeviceId(env: NodeJS.ProcessEnv = process.env): string {
    const raw = (env.JELLYFIN_DEVICE_ID || "").trim();
    return raw || PRODUCTION_JELLYFIN_DEVICE_ID;
}

export function isJellyfinContainerRuntime(
    env: NodeJS.ProcessEnv = process.env,
    dockerEnvPresent: boolean = existsSync("/.dockerenv"),
): boolean {
    return dockerEnvPresent || env.JELLYFIN_IN_CONTAINER === "1";
}

export function assertSafeJellyfinDeviceId(
    deviceId: string,
    env: NodeJS.ProcessEnv = process.env,
    inContainer: boolean = isJellyfinContainerRuntime(env),
): void {
    if (inContainer) return;
    if ((env.JELLYFIN_ALLOW_PROD_DEVICE || "").trim() === "1") return;
    if (deviceId === PRODUCTION_JELLYFIN_DEVICE_ID) {
        throw new Error(
            "Host processes cannot use JELLYFIN_DEVICE_ID=jellyfin-vrchat because that login logs production out. Set a distinct device id, for example jellyfin-vrchat-dev.",
        );
    }
}
