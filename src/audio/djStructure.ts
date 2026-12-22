/**
 * The `:cm1` bake-key modifier: mix the set continuously, cutting intros and
 * outros and switching on a phrase boundary.
 *
 * Structure and cue points now come from the analyser (`djAnalyze.ts`) and the
 * set planner (`djSetPlan.ts`). This file used to carry an Ellis beat tracker, a
 * Foote novelty curve over a hand-built self-similarity matrix and a folded
 * chroma; madmom's downbeat tracker replaces all of it, with bar positions the
 * in-house code could only guess at (#201).
 */

const CONTINUOUS_SUFFIX = ":cm2";
/** Pre bass-swap continuous mixes; still read, never written. */
const LEGACY_CONTINUOUS_SUFFIX = ":cm1";

export function wantContinuousMix(value: unknown): boolean {
    return value === true || value === "true";
}

export function withContinuousBakeKey(bakeKey: string, continuous: boolean): string {
    const stripped = stripContinuousBakeKey(bakeKey).bakeKey;
    return continuous ? `${stripped}${CONTINUOUS_SUFFIX}` : stripped;
}

export function stripContinuousBakeKey(bakeKey: string): { bakeKey: string; continuous: boolean } {
    for (const suffix of [CONTINUOUS_SUFFIX, LEGACY_CONTINUOUS_SUFFIX]) {
        if (bakeKey.endsWith(suffix)) {
            return { bakeKey: bakeKey.slice(0, -suffix.length), continuous: true };
        }
    }
    return { bakeKey, continuous: false };
}
