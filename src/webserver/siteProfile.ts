/**
 * Hostname → site profile (brand, feature flags, Discord gate guild).
 * Lounge keeps full VRChat + Listen; friendplay is Play Together only.
 */

export type SiteId = "lounge" | "friendplay";

export interface SiteFeatures {
    /** Mint VRChat paste / Stream links. */
    vrchatMint: boolean;
    /** Listen libraries, album bake, YouTube Listen. */
    listen: boolean;
    /** Browser sync rooms (/w/...). */
    playTogether: boolean;
    /** Discord Widgetbot / channel embed on home. */
    discordEmbed: boolean;
    /** Movie / album request CTAs. */
    mediaRequests: boolean;
}

export interface SiteProfile {
    id: SiteId;
    /** Match Host / X-Forwarded-Host (lowercase, no port). */
    hosts: string[];
    brandName: string;
    productName: string;
    /** Short tagline under the product name. */
    tagline: string;
    /** UI label for browser sync rooms. */
    playTogetherLabel: string;
    theme: "default" | "lounge";
    /** Public absolute origin for OG tags (no trailing slash). */
    publicOrigin: string;
    /** Discord guild used for Access / role claims on this host (informational in /config). */
    discordGuildId: string;
    features: SiteFeatures;
}

const LOUNGE_GUILD = "1103814778616557638";
const FRIEND_GUILD = "1287753541661757550";

export const SITE_PROFILES: SiteProfile[] = [
    {
        id: "lounge",
        hosts: ["vrchat.introvrtlounge.com", "vrchat-dev.introvrtlounge.com", "localhost", "127.0.0.1"],
        brandName: "IntroVRt Lounge",
        productName: "VRChat Jellyfin",
        tagline: "Pick a library, mint a stream URL, paste it into VRChat.",
        playTogetherLabel: "Watch Together",
        theme: "lounge",
        publicOrigin: "https://vrchat.introvrtlounge.com",
        discordGuildId: LOUNGE_GUILD,
        features: {
            vrchatMint: true,
            listen: true,
            playTogether: true,
            discordEmbed: true,
            mediaRequests: true,
        },
    },
    {
        id: "friendplay",
        hosts: ["friendplay.heavygee.dev"],
        brandName: "FriendPlay",
        productName: "Play Together",
        tagline: "Pick a title and start a synced browser room.",
        playTogetherLabel: "Play Together",
        theme: "default",
        publicOrigin: "https://friendplay.heavygee.dev",
        discordGuildId: FRIEND_GUILD,
        features: {
            vrchatMint: false,
            listen: false,
            playTogether: true,
            discordEmbed: false,
            mediaRequests: false,
        },
    },
];

function stripPort(host: string): string {
    const h = host.trim().toLowerCase();
    if (h.startsWith("[")) {
        const end = h.indexOf("]");
        return end >= 0 ? h.slice(0, end + 1) : h;
    }
    const idx = h.indexOf(":");
    return idx >= 0 ? h.slice(0, idx) : h;
}

/** Prefer X-Forwarded-Host (first hop) then Host. */
export function requestHostname(headers: {
    get?(name: string): string | undefined;
    [key: string]: unknown;
}): string {
    const xf =
        typeof headers.get === "function"
            ? headers.get("x-forwarded-host") || headers.get("X-Forwarded-Host")
            : (headers["x-forwarded-host"] as string | undefined) ||
              (headers["X-Forwarded-Host"] as string | undefined);
    const host =
        typeof headers.get === "function"
            ? headers.get("host") || headers.get("Host")
            : (headers["host"] as string | undefined) || (headers["Host"] as string | undefined);
    const raw = (xf || host || "").split(",")[0]?.trim() || "";
    return stripPort(raw);
}

export function resolveSiteProfile(hostname: string): SiteProfile {
    const host = stripPort(hostname);
    const hit = SITE_PROFILES.find((p) => p.hosts.includes(host));
    return hit || SITE_PROFILES[0]!;
}

export function resolveSiteProfileFromHeaders(headers: {
    get?(name: string): string | undefined;
    [key: string]: unknown;
}): SiteProfile {
    return resolveSiteProfile(requestHostname(headers));
}
