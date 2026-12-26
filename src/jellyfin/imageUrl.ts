// Public (browser-safe) and upstream Jellyfin image URL helpers.

export const ALLOWED_IMAGE_TYPES = new Set([
    "Primary",
    "Art",
    "Backdrop",
    "Banner",
    "Logo",
    "Thumb",
    "Disc",
    "Box",
    "Screenshot",
    "Menu",
    "Chapter",
    "BoxRear",
    "Profile",
]);

export const DEFAULT_MAX_WIDTH = 300;
export const DEFAULT_MAX_HEIGHT = 450;
const MAX_DIMENSION = 2048;

export function isAllowedImageType(imageType: string): boolean {
    return ALLOWED_IMAGE_TYPES.has(imageType);
}

export interface ImageUrlOptions {
    tag?: string;
    maxWidth?: number;
    maxHeight?: number;
}

export interface SanitizedImageQuery {
    imageType: string;
    tag?: string;
    maxWidth?: number;
    maxHeight?: number;
}

/** Browser-facing path: never includes Jellyfin host or api_key. */
export function buildPublicImageUrl(
    itemId: string,
    imageType: string,
    options: ImageUrlOptions = {},
): string | null {
    if (!itemId || !isAllowedImageType(imageType)) {
        return null;
    }

    const params = new URLSearchParams();
    params.set("type", imageType);
    if (options.tag) {
        params.set("tag", options.tag);
    }
    const maxWidth = options.maxWidth ?? DEFAULT_MAX_WIDTH;
    const maxHeight = options.maxHeight ?? DEFAULT_MAX_HEIGHT;
    params.set("maxWidth", String(maxWidth));
    params.set("maxHeight", String(maxHeight));

    return `/img/${encodeURIComponent(itemId)}?${params.toString()}`;
}

/** Server-only upstream URL; api_key stays off the wire to browsers. */
export function buildUpstreamImageUrl(
    serverUrl: string,
    itemId: string,
    imageType: string,
    apiKey: string,
    options: ImageUrlOptions = {},
): string {
    const base = serverUrl.replace(/\/+$/, "");
    const url = new URL(`${base}/Items/${encodeURIComponent(itemId)}/Images/${encodeURIComponent(imageType)}`);
    url.searchParams.set("api_key", apiKey);
    if (options.tag) {
        url.searchParams.set("tag", options.tag);
    }
    if (options.maxWidth != null) {
        url.searchParams.set("maxWidth", String(options.maxWidth));
    }
    if (options.maxHeight != null) {
        url.searchParams.set("maxHeight", String(options.maxHeight));
    }
    return url.toString();
}

/**
 * How long the browser may keep a piece of artwork.
 *
 * Jellyfin answers image requests with a bare `Cache-Control: public` - no
 * max-age, no ETag, no Last-Modified. Passing that through gave the browser a
 * header with no freshness lifetime in it, so it re-fetched album art on every
 * visit, and each of those is a spinning-disk read behind Jellyfin. Our own
 * 86400 default never applied, because `public` is a truthy string.
 *
 * So: only defer to upstream when it actually states a lifetime. A request
 * carrying a `tag` is content-addressed - Jellyfin changes the tag when the art
 * changes - so that one can be cached hard and immutably.
 */
export const IMAGE_MAX_AGE_SECONDS = 86_400;
export const IMAGE_IMMUTABLE_MAX_AGE_SECONDS = 31_536_000;

export function imageCacheControl(
    upstream: string | null | undefined,
    options: { tagged: boolean },
): string {
    // A stated lifetime, or an explicit refusal to cache, are both real
    // instructions. Only a header that says neither gets replaced.
    if (upstream && /(^|[\s,])(max-age|s-maxage)=/i.test(upstream)) {
        return upstream;
    }
    if (upstream && /(^|[\s,])(no-store|no-cache|private)([\s,]|$)/i.test(upstream)) {
        return upstream;
    }
    return options.tagged
        ? `public, max-age=${IMAGE_IMMUTABLE_MAX_AGE_SECONDS}, immutable`
        : `public, max-age=${IMAGE_MAX_AGE_SECONDS}`;
}

/**
 * A revalidation token for art Jellyfin gave us none for.
 *
 * Only meaningful for a request carrying a `tag`. The token is derived from the
 * URL, so for an untagged request it would claim bytes are unchanged whenever
 * the URL is unchanged - which is wrong the moment the artwork is replaced.
 */
export function imageEtag(
    itemId: string,
    q: Pick<SanitizedImageQuery, "imageType" | "tag" | "maxWidth" | "maxHeight">,
): string {
    return `W/"${[itemId, q.imageType, q.tag ?? "-", q.maxWidth ?? "-", q.maxHeight ?? "-"].join(".")}"`;
}

function parseClampedInt(value: unknown, max: number = MAX_DIMENSION): number | undefined {
    if (value === undefined || value === null || value === "") {
        return undefined;
    }
    const n = typeof value === "number" ? value : Number.parseInt(String(value), 10);
    if (!Number.isFinite(n) || n < 1) {
        return undefined;
    }
    return Math.min(Math.floor(n), max);
}

/** Parse and clamp query params for GET /img/:itemId */
export function sanitizeImageQuery(query: Record<string, unknown>): SanitizedImageQuery | null {
    // `type` is what buildPublicImageUrl emits; `imageType` is what the React
    // components hand-roll. Accepting only `type` meant imageType=Backdrop fell
    // through to the Primary default and silently served the wrong art.
    const rawType = typeof query.type === "string"
        ? query.type
        : typeof query.imageType === "string"
            ? query.imageType
            : "Primary";
    if (!isAllowedImageType(rawType)) {
        return null;
    }

    const tag = typeof query.tag === "string" && query.tag.length > 0
        ? query.tag.slice(0, 128)
        : undefined;

    return {
        imageType: rawType,
        tag,
        maxWidth: parseClampedInt(query.maxWidth) ?? DEFAULT_MAX_WIDTH,
        maxHeight: parseClampedInt(query.maxHeight) ?? DEFAULT_MAX_HEIGHT,
    };
}
