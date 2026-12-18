/** Client-side mirror of public /config (types + fetch). */

export type UiTheme = 'default' | 'lounge';

export type SiteId = 'lounge' | 'friendplay';

export interface SiteFeatures {
  vrchatMint: boolean;
  listen: boolean;
  playTogether: boolean;
  discordEmbed: boolean;
  mediaRequests: boolean;
}

export interface StreamDurationOption {
  id: string;
  label: string;
  hours: number;
  extended: boolean;
}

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
  movieRequestsEnabled: boolean;
  albumRequestsEnabled: boolean;
  youtubePasteEnabled: boolean;
  youtubeAcquireEnabled: boolean;
  streamUrlDurations: StreamDurationOption[];
  streamUrlDefaultHours: number;
  streamUrlExtendedRoleGated: boolean;
  ociHlsFanoutEnabled: boolean;
  ociHlsMaxSeconds: number;
}

const DEFAULT_FEATURES: SiteFeatures = {
  vrchatMint: true,
  listen: true,
  playTogether: true,
  discordEmbed: true,
  mediaRequests: true,
};

export const DEFAULT_UI_CONFIG: UiConfig = {
  siteId: 'lounge',
  brandName: 'IntroVRt Lounge',
  productName: 'VRChat Jellyfin',
  tagline: 'Pick a library, mint a stream URL, paste it into VRChat.',
  playTogetherLabel: 'Watch Together',
  publicOrigin: 'https://vrchat.introvrtlounge.com',
  features: DEFAULT_FEATURES,
  theme: 'default',
  discord: null,
  movieRequestsEnabled: false,
  albumRequestsEnabled: false,
  youtubePasteEnabled: true,
  youtubeAcquireEnabled: false,
  streamUrlDurations: [{ id: '24h', label: '24 hours', hours: 24, extended: false }],
  streamUrlDefaultHours: 24,
  streamUrlExtendedRoleGated: false,
  ociHlsFanoutEnabled: false,
  ociHlsMaxSeconds: 120,
};

export function discordChannelUrl(guildId: string, channelId: string): string {
  return `https://discord.com/channels/${guildId}/${channelId}`;
}

export function widgetbotEmbedUrl(guildId: string, channelId: string): string {
  return `https://e.widgetbot.io/channels/${guildId}/${channelId}`;
}

function parseFeatures(raw: unknown): SiteFeatures {
  const f = raw && typeof raw === 'object' ? (raw as Partial<SiteFeatures>) : {};
  return {
    vrchatMint: f.vrchatMint !== false,
    listen: f.listen !== false,
    playTogether: f.playTogether !== false,
    discordEmbed: f.discordEmbed !== false,
    mediaRequests: f.mediaRequests !== false,
  };
}

export async function fetchUiConfig(): Promise<UiConfig> {
  try {
    const res = await fetch('/config');
    if (!res.ok) return DEFAULT_UI_CONFIG;
    const data = (await res.json()) as Partial<UiConfig>;
    const theme: UiTheme = data.theme === 'lounge' ? 'lounge' : 'default';
    const guildId = data.discord?.guildId?.trim() || '';
    const channelId = data.discord?.channelId?.trim() || '';
    const discord = guildId && channelId ? { guildId, channelId } : null;
    const streamUrlDurations = Array.isArray(data.streamUrlDurations)
      ? data.streamUrlDurations.filter(
          (d): d is StreamDurationOption =>
            !!d &&
            typeof d.id === 'string' &&
            typeof d.label === 'string' &&
            typeof d.hours === 'number',
        )
      : DEFAULT_UI_CONFIG.streamUrlDurations;
    const streamUrlDefaultHours =
      typeof data.streamUrlDefaultHours === 'number'
        ? data.streamUrlDefaultHours
        : DEFAULT_UI_CONFIG.streamUrlDefaultHours;
    const ociHlsMaxSeconds =
      typeof data.ociHlsMaxSeconds === 'number'
        ? data.ociHlsMaxSeconds
        : DEFAULT_UI_CONFIG.ociHlsMaxSeconds;
    const siteId: SiteId = data.siteId === 'friendplay' ? 'friendplay' : 'lounge';
    return {
      siteId,
      brandName:
        typeof data.brandName === 'string' && data.brandName.trim()
          ? data.brandName
          : DEFAULT_UI_CONFIG.brandName,
      productName:
        typeof data.productName === 'string' && data.productName.trim()
          ? data.productName
          : DEFAULT_UI_CONFIG.productName,
      tagline:
        typeof data.tagline === 'string' && data.tagline.trim()
          ? data.tagline
          : DEFAULT_UI_CONFIG.tagline,
      playTogetherLabel:
        typeof data.playTogetherLabel === 'string' && data.playTogetherLabel.trim()
          ? data.playTogetherLabel
          : DEFAULT_UI_CONFIG.playTogetherLabel,
      publicOrigin:
        typeof data.publicOrigin === 'string' && data.publicOrigin.trim()
          ? data.publicOrigin.replace(/\/+$/, '')
          : DEFAULT_UI_CONFIG.publicOrigin,
      features: parseFeatures(data.features),
      theme,
      discord,
      movieRequestsEnabled: Boolean(data.movieRequestsEnabled),
      albumRequestsEnabled: Boolean(data.albumRequestsEnabled),
      youtubePasteEnabled: data.youtubePasteEnabled !== false,
      youtubeAcquireEnabled: Boolean(data.youtubeAcquireEnabled),
      streamUrlDurations:
        streamUrlDurations.length > 0
          ? streamUrlDurations
          : DEFAULT_UI_CONFIG.streamUrlDurations,
      streamUrlDefaultHours,
      streamUrlExtendedRoleGated: Boolean(data.streamUrlExtendedRoleGated),
      ociHlsFanoutEnabled: Boolean(data.ociHlsFanoutEnabled),
      ociHlsMaxSeconds,
    };
  } catch {
    return DEFAULT_UI_CONFIG;
  }
}

export function applyUiTheme(theme: UiTheme): void {
  const root = document.documentElement;
  root.classList.add('dark');
  if (theme === 'lounge') {
    root.classList.add('theme-lounge');
    root.dataset.theme = 'lounge';
  } else {
    root.classList.remove('theme-lounge');
    root.dataset.theme = 'default';
  }
}
