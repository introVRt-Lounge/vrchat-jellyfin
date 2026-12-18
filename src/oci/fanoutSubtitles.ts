/**
 * Optional subtitle burn-in for OCI HLS fan-out jobs.
 * null/undefined = no burn (static Jellyfin download).
 */

export function parseSubtitleStreamIndex(raw: unknown): number | undefined {
    if (raw === null || raw === undefined || raw === "") return undefined;
    const n = typeof raw === "number" ? raw : Number(raw);
    if (!Number.isFinite(n) || n < 0) return undefined;
    return Math.floor(n);
}

/** Reuse key: treat missing and undefined as the same "no burn" bucket. */
export function sameSubtitleStreamIndex(
    a: number | undefined,
    b: number | undefined,
): boolean {
    return a === b;
}

/**
 * Prefer Jellyfin Encode stream (burn-in) when an index is set; else static
 * file URL for a fast remux bake.
 */
export function fanoutBakeUsesJellyfinEncode(
    subtitleStreamIndex: number | undefined,
): boolean {
    return typeof subtitleStreamIndex === "number";
}
