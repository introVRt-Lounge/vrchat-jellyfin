/**
 * Choose the running order of a DJ set (#203).
 *
 * The analysis already knows each track's tempo, key and energy, so it can tell
 * which pairs mix; this arranges the selection accordingly instead of playing
 * the order it was handed and flagging the clash afterwards.
 *
 * The transition score follows the shape used by dj-set-builder (MIT): key
 * compatibility by match quality, tempo closeness including half and double
 * time, energy direction, and penalties for the same artist or the same song
 * twice in a row. Choosing the order is then a maximum-weight Hamiltonian path,
 * solved exactly by Held-Karp for a short set and by nearest-neighbour plus
 * 2-opt above that.
 *
 * It only arranges what it is given; the cart and the mix still choose which
 * tracks are in the set.
 */

import { camelotOf } from "./djAnalyze";

/** Above this many tracks the exact solve is replaced by a heuristic. */
export const EXACT_ORDER_LIMIT = 12;

export const KEY_POINTS = 40;
export const TEMPO_POINTS = 30;
export const ENERGY_POINTS = 30;
export const SAME_ARTIST_PENALTY = 20;
export const SAME_SONG_PENALTY = 40;

/** Tempo difference, as a share, beyond which two tracks do not mix at all. */
const TEMPO_LIMIT = 0.08;

export type OrderableTrack = {
    /** Tempo as played, or null when the analyser could not read it. */
    bpm: number | null;
    key: string | null;
    /**
     * R128 integrated loudness in LUFS. It has to be an absolute measure: the
     * analyser's per-beat loudness is normalised within each track, so it says
     * nothing about how one track compares to the next.
     */
    loudnessLufs: number | null;
    artist: string | null;
    name: string | null;
};

/** Camelot distance, counting the relative major/minor as the same position. */
export function keyScore(a: string | null, b: string | null): number {
    const left = camelotOf(a);
    const right = camelotOf(b);
    // An unknown key is neutral rather than a clash: it may well fit.
    if (left == null || right == null) return KEY_POINTS * 0.375;
    const distance = Math.min((left - right + 12) % 12, (right - left + 12) % 12);
    if (distance === 0) return KEY_POINTS;
    if (distance === 1) return KEY_POINTS * 0.875;
    // Two steps is the "energy boost" move: usable, not smooth.
    if (distance === 2) return KEY_POINTS * 0.5;
    return 0;
}

/** Closeness in tempo, treating half and double time as the same grid. */
export function tempoScore(a: number | null, b: number | null): number {
    if (!(a && a > 0) || !(b && b > 0)) return TEMPO_POINTS * 0.5;
    const relative = Math.min(
        Math.abs(a / b - 1),
        Math.abs(a / (b * 2) - 1),
        Math.abs((a * 2) / b - 1),
    );
    if (relative > TEMPO_LIMIT) return 0;
    return TEMPO_POINTS * (1 - relative / TEMPO_LIMIT);
}

/** A step this far down in loudness reads as the set losing its grip. */
const ENERGY_DROP_DB = 4;

/**
 * A set should build. Rewards a step that holds or lifts the level and docks
 * one that drops it, in dB so the two tracks are actually comparable.
 */
export function energyScore(aLufs: number | null, bLufs: number | null): number {
    if (aLufs == null || bLufs == null) return ENERGY_POINTS * 0.6;
    const changeDb = bLufs - aLufs;
    if (changeDb >= 0) return ENERGY_POINTS * Math.min(1, 0.6 + changeDb / ENERGY_DROP_DB);
    return ENERGY_POINTS * Math.max(0, 0.6 + changeDb / ENERGY_DROP_DB);
}

function normalizeTitle(name: string | null): string {
    return (name || "")
        .toLowerCase()
        // Strip remix and edit markers so two versions of one track still match.
        .replace(/[([][^)\]]*(remix|mix|edit|version|dub|rework|bootleg)[^)\]]*[)\]]/g, "")
        .replace(/[^a-z0-9]+/g, " ")
        .trim();
}

export function sameSong(a: OrderableTrack, b: OrderableTrack): boolean {
    const left = normalizeTitle(a.name);
    const right = normalizeTitle(b.name);
    return Boolean(left) && left === right;
}

export function sameArtist(a: OrderableTrack, b: OrderableTrack): boolean {
    const left = (a.artist || "").trim().toLowerCase();
    const right = (b.artist || "").trim().toLowerCase();
    return Boolean(left) && left === right;
}

/** Quality of playing `b` straight after `a`, out of 100. */
export function transitionScore(a: OrderableTrack, b: OrderableTrack): number {
    let score =
        keyScore(a.key, b.key) + tempoScore(a.bpm, b.bpm) + energyScore(a.loudnessLufs, b.loudnessLufs);
    if (sameSong(a, b)) score -= SAME_SONG_PENALTY;
    if (sameArtist(a, b)) score -= SAME_ARTIST_PENALTY;
    return Math.round(score * 100) / 100;
}

function scoreMatrix(tracks: OrderableTrack[]): number[][] {
    return tracks.map((from) => tracks.map((to) => (from === to ? -Infinity : transitionScore(from, to))));
}

export function orderScore(tracks: OrderableTrack[], order: number[]): number {
    let total = 0;
    for (let i = 0; i + 1 < order.length; i += 1) {
        total += transitionScore(tracks[order[i]], tracks[order[i + 1]]);
    }
    return Math.round(total * 100) / 100;
}

/** Exact maximum-weight Hamiltonian path by Held-Karp over subsets. */
function exactOrder(scores: number[][]): number[] {
    const n = scores.length;
    const size = 1 << n;
    const best = new Float64Array(size * n).fill(-Infinity);
    const from = new Int16Array(size * n).fill(-1);
    for (let i = 0; i < n; i += 1) best[(1 << i) * n + i] = 0;

    for (let mask = 1; mask < size; mask += 1) {
        for (let last = 0; last < n; last += 1) {
            if (!(mask & (1 << last))) continue;
            const current = best[mask * n + last];
            if (current === -Infinity) continue;
            for (let next = 0; next < n; next += 1) {
                if (mask & (1 << next)) continue;
                const candidate = current + scores[last][next];
                const nextMask = mask | (1 << next);
                if (candidate > best[nextMask * n + next]) {
                    best[nextMask * n + next] = candidate;
                    from[nextMask * n + next] = last;
                }
            }
        }
    }
    const full = size - 1;
    let end = 0;
    for (let i = 1; i < n; i += 1) {
        if (best[full * n + i] > best[full * n + end]) end = i;
    }
    const order: number[] = [];
    let mask = full;
    let at = end;
    while (at >= 0) {
        order.push(at);
        const previous = from[mask * n + at];
        mask ^= 1 << at;
        at = previous;
    }
    return order.reverse();
}

/** Nearest neighbour from the best start, then 2-opt until it stops improving. */
function heuristicOrder(scores: number[][]): number[] {
    const n = scores.length;
    let bestOrder: number[] = [];
    let bestTotal = -Infinity;
    for (let start = 0; start < n; start += 1) {
        const used = new Array(n).fill(false);
        const order = [start];
        used[start] = true;
        for (let step = 1; step < n; step += 1) {
            const last = order[order.length - 1];
            let pick = -1;
            for (let candidate = 0; candidate < n; candidate += 1) {
                if (used[candidate]) continue;
                if (pick < 0 || scores[last][candidate] > scores[last][pick]) pick = candidate;
            }
            order.push(pick);
            used[pick] = true;
        }
        const total = order.slice(0, -1).reduce((sum, at, i) => sum + scores[at][order[i + 1]], 0);
        if (total > bestTotal) {
            bestTotal = total;
            bestOrder = order;
        }
    }
    const total = (order: number[]) =>
        order.slice(0, -1).reduce((sum, at, i) => sum + scores[at][order[i + 1]], 0);
    let improved = true;
    let guard = 0;
    while (improved && guard < 200) {
        improved = false;
        guard += 1;
        for (let i = 0; i < n - 1; i += 1) {
            for (let j = i + 1; j < n; j += 1) {
                const candidate = [
                    ...bestOrder.slice(0, i),
                    ...bestOrder.slice(i, j + 1).reverse(),
                    ...bestOrder.slice(j + 1),
                ];
                const score = total(candidate);
                if (score > bestTotal + 1e-9) {
                    bestOrder = candidate;
                    bestTotal = score;
                    improved = true;
                }
            }
        }
    }
    return bestOrder;
}

export type SetOrder = {
    /** Indexes into the original track list, in play order. */
    order: number[];
    /** Total transition score before and after arranging. */
    scoreBefore: number;
    scoreAfter: number;
    /** True when the order actually changed. */
    changed: boolean;
    exact: boolean;
};

/**
 * Arrange a selection so adjacent tracks mix. Returns the original order when
 * arranging cannot improve on it, so a set already in a good order is left be.
 */
export function chooseSetOrder(tracks: OrderableTrack[]): SetOrder {
    const identity = tracks.map((_, i) => i);
    const scoreBefore = orderScore(tracks, identity);
    if (tracks.length < 3) {
        return { order: identity, scoreBefore, scoreAfter: scoreBefore, changed: false, exact: true };
    }
    const scores = scoreMatrix(tracks);
    const exact = tracks.length <= EXACT_ORDER_LIMIT;
    const chosen = exact ? exactOrder(scores) : heuristicOrder(scores);
    const scoreAfter = orderScore(tracks, chosen);
    if (!(scoreAfter > scoreBefore)) {
        return { order: identity, scoreBefore, scoreAfter: scoreBefore, changed: false, exact };
    }
    return {
        order: chosen,
        scoreBefore,
        scoreAfter,
        changed: chosen.some((at, i) => at !== i),
        exact,
    };
}

/** One line for the bake log: what moved and what it bought. */
export function describeSetOrder(tracks: OrderableTrack[], chosen: SetOrder): string {
    if (!chosen.changed) return `order kept (score ${chosen.scoreBefore})`;
    const names = chosen.order
        .map((at) => `${at + 1}:${(tracks[at].key || "?").replace(" ", "")}@${tracks[at].bpm ?? "?"}`)
        .join(" ");
    return `order ${chosen.scoreBefore}->${chosen.scoreAfter}${chosen.exact ? "" : " (heuristic)"} ${names}`;
}

const KEEP_ORDER_SUFFIX = ":ro0";

/** `reorder: false` means play the operator's order, clashes and all. */
export function wantKeepOrder(value: unknown): boolean {
    return value === false || value === "false";
}

export function withSetOrderBakeKey(bakeKey: string, keepOrder: boolean): string {
    const stripped = stripSetOrderBakeKey(bakeKey).bakeKey;
    return keepOrder ? `${stripped}${KEEP_ORDER_SUFFIX}` : stripped;
}

export function stripSetOrderBakeKey(bakeKey: string): { bakeKey: string; keepOrder: boolean } {
    if (bakeKey.endsWith(KEEP_ORDER_SUFFIX)) {
        return { bakeKey: bakeKey.slice(0, -KEEP_ORDER_SUFFIX.length), keepOrder: true };
    }
    return { bakeKey, keepOrder: false };
}
