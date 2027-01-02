/**
 * One Activity instance's shared mix (#422): the tracks, who added each, the
 * votes on its joins, and who the host is. Rules only; no I/O.
 */

export const MIX_MAX_TRACKS = 30;
export const MIX_MAX_PER_PERSON = 10;
/** How long a host who drops out keeps the seat. */
export const HOST_GRACE_MS = 60_000;

export type MixTrack = {
    itemId: string;
    /** Equal for every version of one song. */
    song: string;
    name: string | null;
    artist: string | null;
    bpm: number | null;
    runtimeMs: number;
};

export type Person = { userId: string; name: string; canHost: boolean; picture?: string };
/** `generated` came from a mix made from a song, which is not one person's share of the room. */
export type Added = MixTrack & { byId: string; byName: string; generated?: boolean };

export type Mix = {
    /** Changes whenever the tracks or their order do. */
    rev: number;
    tracks: Added[];
    /** "fromId>toId" to each person's vote, so they survive reordering. */
    votes: Map<string, Map<string, 1 | -1>>;
    hostId: string | null;
    /** When the host was last seen; a dropped connection keeps the seat a while. */
    hostSeenAt: number;
    /** Tracks somebody put where they are; fixing the joins does not move them. */
    pinned: Set<string>;
    /** What a mix made from a song took the place of, until undone or recorded. */
    before: Added[] | null;
};

export const emptyMix = (): Mix => ({
    rev: 0,
    tracks: [],
    votes: new Map(),
    hostId: null,
    hostSeenAt: 0,
    pinned: new Set(),
    before: null,
});

/** Null when done; otherwise what to tell the person. */
export type Refusal = string | null;

export function addTrack(mix: Mix, who: Person, track: MixTrack): Refusal {
    const same = mix.tracks.find((t) => t.song === track.song);
    if (same) return `${same.byName} already added that song.`;
    if (mix.tracks.length >= MIX_MAX_TRACKS) return `The mix is full at ${MIX_MAX_TRACKS} tracks.`;
    if (mix.tracks.filter((t) => t.byId === who.userId && !t.generated).length >= MIX_MAX_PER_PERSON) {
        return `You have ${MIX_MAX_PER_PERSON} tracks in the mix, the most one person can add.`;
    }
    mix.tracks.push({ ...track, byId: who.userId, byName: who.name });
    mix.rev += 1;
    return null;
}

export function removeTrack(mix: Mix, who: Person, itemId: string): Refusal {
    const at = mix.tracks.findIndex((t) => t.itemId === itemId);
    if (at < 0) return "That track is no longer in the mix.";
    if (mix.tracks[at].byId !== who.userId && mix.hostId !== who.userId) {
        return "You can remove your own tracks; the host can remove any.";
    }
    mix.tracks.splice(at, 1);
    mix.rev += 1;
    return null;
}

/** One place up (-1) or down (1). */
export function moveTrack(mix: Mix, itemId: string, by: unknown): Refusal {
    const at = mix.tracks.findIndex((t) => t.itemId === itemId);
    if (at < 0) return "That track is no longer in the mix.";
    const to = at + (by === -1 ? -1 : by === 1 ? 1 : 0);
    if (to === at || to < 0 || to >= mix.tracks.length) return null;
    [mix.tracks[at], mix.tracks[to]] = [mix.tracks[to], mix.tracks[at]];
    // Both, or fixing the joins could undo the move by way of the neighbour.
    mix.pinned.add(mix.tracks[at].itemId).add(mix.tracks[to].itemId);
    mix.rev += 1;
    return null;
}

/** Anyone may fill an empty mix; only the host may replace what people have added. */
export const mayReplace = (mix: Mix, userId: string) => !mix.tracks.length || mix.hostId === userId;

/** Make `tracks`, built from its first, the whole mix. */
export function replaceWithSongMix(mix: Mix, who: Person, tracks: MixTrack[]): Refusal {
    if (!mayReplace(mix, who.userId)) return "Only the host can replace the mix.";
    mix.before = mix.tracks.length ? mix.tracks : null;
    mix.tracks = tracks
        .slice(0, MIX_MAX_TRACKS)
        .map((track) => ({ ...track, byId: who.userId, byName: who.name, generated: true }));
    mix.pinned = new Set(mix.tracks.slice(0, 1).map((t) => t.itemId));
    mix.rev += 1;
    return null;
}

/** Bring back what was replaced, keeping anything a person has added since. */
export function undoReplace(mix: Mix, who: Person): Refusal {
    if (mix.hostId !== who.userId) return "Only the host can undo that.";
    if (!mix.before) return "There is nothing to undo.";
    const songs = new Set(mix.before.map((t) => t.song));
    const since = mix.tracks.filter((t) => !t.generated && !songs.has(t.song));
    mix.tracks = [...mix.before, ...since].slice(0, MIX_MAX_TRACKS);
    // As it was: nothing moves the restored order.
    mix.pinned = new Set(mix.tracks.map((t) => t.itemId));
    mix.before = null;
    mix.rev += 1;
    return null;
}

/** 1, -1, or 0 to take a vote back. Only for tracks that are next to each other. */
export function voteJoin(mix: Mix, who: Person, fromId: string, toId: string, vote: unknown): Refusal {
    if (vote !== 1 && vote !== -1 && vote !== 0) return null;
    const at = mix.tracks.findIndex((t) => t.itemId === fromId);
    if (at < 0 || mix.tracks[at + 1]?.itemId !== toId) return "Those tracks no longer follow each other.";
    const key = `${fromId}>${toId}`;
    const votes = mix.votes.get(key) ?? new Map<string, 1 | -1>();
    if (vote === 0) votes.delete(who.userId);
    else votes.set(who.userId, vote);
    mix.votes.set(key, votes);
    return null;
}

export function tally(mix: Mix, fromId: string, toId: string, userId: string) {
    const votes = [...(mix.votes.get(`${fromId}>${toId}`)?.entries() ?? [])];
    return {
        up: votes.filter(([, v]) => v === 1).length,
        down: votes.filter(([, v]) => v === -1).length,
        mine: votes.find(([id]) => id === userId)?.[1] ?? 0,
    };
}

/**
 * Settle who hosts. `present` is in the order people arrived. The host keeps the
 * seat while here, and for HOST_GRACE_MS after; then it passes to whoever has
 * been here longest among those allowed to host. True when it changed.
 */
export function settleHost(mix: Mix, present: Person[], now: number): boolean {
    const before = mix.hostId;
    if (present.some((p) => p.userId === mix.hostId && p.canHost)) {
        mix.hostSeenAt = now;
    } else if (!mix.hostId || now - mix.hostSeenAt >= HOST_GRACE_MS) {
        mix.hostId = present.find((p) => p.canHost)?.userId ?? null;
        mix.hostSeenAt = now;
    }
    return mix.hostId !== before;
}
