/**
 * The `:bm1` bake-key modifier: tempo-match adjacent tracks before the overlap.
 *
 * The analysis itself lives in `djAnalyze.ts`, behind madmom and librosa. This
 * file used to carry an FFT, a spectral-flux onset envelope and an
 * autocorrelation tempo search; that read two tracks 2.1 BPM apart as
 * identical, which flams a transition from end to end (#201).
 */

const BEATMATCH_SUFFIX = ":bm1";

export function wantBeatmatch(value: unknown): boolean {
    return value === true || value === "true";
}

export function withBeatmatchBakeKey(bakeKey: string, beatmatch: boolean): string {
    const stripped = stripBeatmatchBakeKey(bakeKey).bakeKey;
    return beatmatch ? `${stripped}${BEATMATCH_SUFFIX}` : stripped;
}

export function stripBeatmatchBakeKey(bakeKey: string): { bakeKey: string; beatmatch: boolean } {
    if (bakeKey.endsWith(BEATMATCH_SUFFIX)) {
        return { bakeKey: bakeKey.slice(0, -BEATMATCH_SUFFIX.length), beatmatch: true };
    }
    return { bakeKey, beatmatch: false };
}
