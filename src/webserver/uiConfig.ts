/** Public UI config (no secrets). Served at GET /config for the Vite SPA. */

import { buildAlbumRequestFeatureConfig } from "../request/albumFeatureConfig";
import { buildMovieRequestFeatureConfig } from "../request/featureConfig";
import {
    defaultTtlMs,
    extendedRoleIds,
    streamDurationOptions,
    type StreamDurationOption,
} from "../jellyfin/proxy/streamTtl";
import { buildOciHlsPublishConfig } from "../oci/config";
import { youtubeAcquireEnabled, youtubePasteEnabled } from "../youtube/youtubePaste";
import {
    resolveSiteProfile,
    resolveSiteProfileFromHeaders,
    type SiteFeatures,
    type SiteId,
    type SiteProfile,
} from "./siteProfile";

export type UiTheme = "default" | "lounge";

export interface UiConfig {
    siteId: SiteId;
    brandName: string;
    productName: string;
    tagline: string;
    playTogetherLabel: string;
    publicOrigin: string;
    features: SiteFeatures;
    theme: UiTheme;
    discord: {
        guildId: string;
        channelId: string;
    } | null;
    /** Empty-search movie request CTA (Radarr + Discord notify). */
    movieRequestsEnabled: boolean;
    /** Empty-search album request CTA. */
    albumRequestsEnabled: boolean;
    youtubePasteEnabled: boolean;
    youtubeAcquireEnabled: boolean;
    /** Capability stream URL duration presets for the mint UI. */
    streamUrlDurations: StreamDurationOption[];
    streamUrlDefaultHours: number;
    /** When true, longer-than-default options need a Discord role (server enforces). */
    streamUrlExtendedRoleGated: boolean;
    /** Dev/spike: mint can publish HLS to OCI Object Storage for multi-viewer fan-out. */
    ociHlsFanoutEnabled: boolean;
    /** Bake cap advertised in the mint UI (0 = full title). */
    ociHlsMaxSeconds: number;
}

function cleanId(value: string | undefined): string {
    return (value || "").trim();
}

export function parseUiTheme(raw: string | undefined): UiTheme {
    const v = (raw || "").trim().toLowerCase();
    if (v === "lounge") return "lounge";
    return "default";
}

export type BuildUiConfigOpts = {
    env?: NodeJS.ProcessEnv;
    /** Already-resolved profile; wins over hostname. */
    site?: SiteProfile;
    /** Host / X-Forwarded-Host value when site is omitted. */
    hostname?: string;
};

/**
 * Discord embed is shown only when both guild and channel IDs are set.
 * Defaults are intentionally empty so a generic deploy does not leak Lounge IDs.
 * Feature flags / brand come from the hostname site profile.
 */
export function buildUiConfig(
    opts: BuildUiConfigOpts | NodeJS.ProcessEnv = process.env,
): UiConfig {
    // Back-compat: tests call buildUiConfig({ DISCORD_GUILD_ID: ... }) as an env bag.
    let env: NodeJS.ProcessEnv;
    let siteArg: SiteProfile | undefined;
    let hostname: string | undefined;
    if (
        opts &&
        typeof opts === "object" &&
        ("env" in opts || "site" in opts || "hostname" in opts)
    ) {
        const normalized = opts as BuildUiConfigOpts;
        env = normalized.env || process.env;
        siteArg = normalized.site;
        hostname = normalized.hostname;
    } else {
        env = (opts as NodeJS.ProcessEnv) || process.env;
    }

    const site =
        siteArg ||
        (hostname
            ? resolveSiteProfile(hostname)
            : resolveSiteProfile("vrchat.introvrtlounge.com"));

    const guildId = cleanId(env.DISCORD_GUILD_ID);
    const channelId = cleanId(env.DISCORD_CHANNEL_ID);
    const discord =
        site.features.discordEmbed && guildId && channelId
            ? { guildId, channelId }
            : null;

    const streamUrlDurations = streamDurationOptions(env);
    const streamUrlDefaultHours = Math.round(defaultTtlMs(env) / (60 * 60 * 1000));
    const oci = buildOciHlsPublishConfig(env);

    const movieOn = site.features.mediaRequests && buildMovieRequestFeatureConfig(env).enabled;
    const albumOn = site.features.mediaRequests && buildAlbumRequestFeatureConfig(env).enabled;
    const ytPaste = site.features.listen && youtubePasteEnabled(env);
    const ytAcquire = site.features.listen && youtubeAcquireEnabled(env);

    return {
        siteId: site.id,
        brandName: site.brandName,
        productName: site.productName,
        tagline: site.tagline,
        playTogetherLabel: site.playTogetherLabel,
        publicOrigin: site.publicOrigin,
        features: { ...site.features },
        theme: site.theme,
        discord,
        movieRequestsEnabled: movieOn,
        albumRequestsEnabled: albumOn,
        youtubePasteEnabled: ytPaste,
        youtubeAcquireEnabled: ytAcquire,
        streamUrlDurations,
        streamUrlDefaultHours,
        streamUrlExtendedRoleGated: extendedRoleIds(env).length > 0,
        ociHlsFanoutEnabled: oci.enabled && site.features.playTogether,
        ociHlsMaxSeconds: oci.maxSeconds,
    };
}

export function buildUiConfigForRequest(
    req: { headers: { get?(name: string): string | undefined; [key: string]: unknown } },
    env: NodeJS.ProcessEnv = process.env,
): UiConfig {
    const site = resolveSiteProfileFromHeaders(req.headers);
    return buildUiConfig({ env, site });
}

export function discordChannelUrl(guildId: string, channelId: string): string {
    return `https://discord.com/channels/${guildId}/${channelId}`;
}

export function widgetbotEmbedUrl(guildId: string, channelId: string): string {
    return `https://e.widgetbot.io/channels/${guildId}/${channelId}`;
}
