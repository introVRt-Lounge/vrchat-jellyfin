/**
 * What the shared mix needs from the library, the planner and the baker (#422).
 * The server takes these as an interface so that the port's rules can be tested
 * without any of them, and so nothing here reaches a browser by accident: no
 * media server address or file path is part of what a person is sent.
 */
import { getAudioJob } from "../audio/audioJobs";
import { auditionedJoin, plannedSet, type CartTracks } from "../audio/cartPlan";
import { autoFit } from "../audio/autoFit";
import { djAnalyzerConfigured } from "../audio/djAnalyze";
import type { JoinShift } from "../audio/joinShifts";
import { redact } from "../audio/joinFailure";
import { fileMissing } from "../audio/trackFile";
import { cartBakeKey } from "../audio/listenCart";
import { findTapeByKey, shareInDiscord } from "../audio/listenLedger";
import { songMixFor } from "../audio/songMixFor";
import type { TapeContributor } from "../audio/tapeContributors";
import { NOT_NOW, startBake } from "../audio/startBake";
import { indexedLibraryIds, searchTracksPage, songTracks, type SongTrack } from "../audio/trackIndex";
import { trackFacts } from "../audio/trackFacts";
import { PREVIEW_BITRATE, previewStartSeconds, secondsToTicks } from "../audio/trackPreview";
import { defaultCrossfadeSeconds } from "../audio/crossfade";
import type JellyfinClient from "../jellyfin/client";
import ProxyManager from "../jellyfin/proxy/proxyManager";
import type { MixTrack } from "./mixRoom";

export const SEARCH_ROWS = 30;
export const PREVIEW_SECONDS = 30;

export type PlannedJoin = {
    fromId: string;
    toId: string;
    label: string;
    weak: boolean;
};

export type MixPlanView = {
    totalMs: number;
    joins: PlannedJoin[];
    /** The order that makes the joins work; absent when the one given does. */
    order?: string[];
    /** Joins to key shift. */
    shifts?: JoinShift[];
};

/** `id` is the tape's ledger entry, which is what the shelf lists. */
export type RecordedTape = { id: string };

export type Recording =
    | { state: "working"; percent: number; label: string }
    | { state: "failed" }
    | { state: "ready"; tape: RecordedTape };

export interface MixLibrary {
    search(q: string): Array<MixTrack>;
    /** Null unless the id is a track in the music index. */
    track(itemId: string): MixTrack | null;
    /** Plan the order given, fixing rough joins without moving any of `fixed`. */
    plan(trackIds: string[], fixed: string[]): Promise<MixPlanView>;
    /** A mix of about half an hour built from one track, which comes first. Null when it cannot be. */
    songMix(itemId: string): Promise<{ tracks: MixTrack[]; reachedTarget: boolean } | null>;
    /** True when the media server no longer has the track's file. */
    missing(itemId: string): Promise<boolean>;
    /** Put a tape recorded here on the shelf; `addedBy` is the user id behind each track. */
    share(tapeId: string, addedBy: Record<string, string>): Promise<void>;
    /** The WAV of join `index` of these tracks' plan. */
    join(trackIds: string[], index: number, shifts?: JoinShift[]): Promise<string | null>;
    /** An MP3 of the track from a little way in; the caller cuts it to length. */
    preview(itemId: string, signal: AbortSignal): Promise<ReadableStream<Uint8Array> | null>;
    /** Start recording, or find it already done; returns how to ask after it. */
    record(
        trackIds: string[],
        mayEncode: boolean,
        contributors?: TapeContributor[],
        shifts?: JoinShift[],
    ): { error: string } | { resting: true } | { poll: () => Recording };
}

/** The room's order is the tape's order; a DJ mix where the analyser allows one. */
function mixOptions(trackIds: string[], joins: JoinShift[] = []) {
    const dj = djAnalyzerConfigured();
    // The planner reads a shift only when the row says so, as the web app posts it.
    const shifted = joins.map((shift) => ({ ...shift, keyShift: true }));
    return { trackIds, crossfade: true, beatmatch: dj, continuous: dj, reorder: false, joins: shifted };
}

const runtimeMs = (ticks: number | null) => Math.round((ticks ?? 0) / 10_000);

export function mixLibrary(client: JellyfinClient): MixLibrary {
    const tracksByIds: CartTracks = (ids) => client.getAudioTracksByIds(ids);

    // `facts` is passed in: trackFacts() rescans the grid store, so once a request.
    const asTrack = (
        row: SongTrack | ReturnType<typeof searchTracksPage>["tracks"][number],
        facts: ReturnType<typeof trackFacts>,
    ): MixTrack => ({
        itemId: row.itemId,
        song: row.song,
        name: row.name,
        artist: row.artist,
        bpm: facts.get(row.itemId)?.bpm ?? null,
        runtimeMs: runtimeMs(row.runtimeTicks),
    });

    // The ledger is written just after the job says ready.
    const recorded = (bakeKey: string): Recording => {
        const entry = findTapeByKey(bakeKey);
        return entry
            ? { state: "ready", tape: { id: entry.id } }
            : { state: "working", percent: 100, label: "Finishing" };
    };

    return {
        search(q) {
            const found = indexedLibraryIds().flatMap(
                (libraryId) => searchTracksPage({ libraryId, q, limit: SEARCH_ROWS, sort: "relevance" }).tracks,
            );
            const facts = trackFacts();
            return found.slice(0, SEARCH_ROWS).map((row) => asTrack(row, facts));
        },
        track(itemId) {
            const row = songTracks([itemId]).get(itemId);
            return row ? asTrack(row, trackFacts()) : null;
        },
        missing: (itemId) => fileMissing(client.buildStaticAudioUrl(itemId)),
        async share(tapeId, addedBy) {
            await shareInDiscord(tapeId, true, addedBy);
        },
        async songMix(itemId) {
            const mix = await songMixFor(itemId, mixOptions([]), tracksByIds);
            if (!mix) return null;
            const rows = songTracks(mix.tracks.map((t) => t.itemId));
            const facts = trackFacts();
            return {
                tracks: mix.tracks.flatMap((t) => {
                    const row = rows.get(t.itemId);
                    return row ? [asTrack(row, facts)] : [];
                }),
                reachedTarget: mix.reachedTarget,
            };
        },
        async plan(trackIds, fixed) {
            let set = await plannedSet(mixOptions(trackIds), tracksByIds);
            if (!set) return { totalMs: 0, joins: [] };
            // The same fixing the web app's Review does, so both make the same tape.
            const fit = autoFit(set.inputs, set.options, new Set(fixed));
            const order = fit.moves.length
                ? [...fit.order, ...trackIds.filter((id) => !fit.order.includes(id))]
                : undefined;
            if (order || fit.shifts.length) {
                set = (await plannedSet(mixOptions(order ?? trackIds, fit.shifts), tracksByIds)) ?? set;
            }
            const names = { blend: "Blend", "short-blend": "Short blend", loop: "Looped bar", echo: "Echo out", cut: "Clean cut" };
            return {
                order,
                shifts: fit.shifts,
                totalMs: set.preview.totalMs,
                joins: set.preview.joins.map((join) => {
                    // Judged by ear (#404), as the review screen says.
                    const poor = join.technique === "loop" || join.technique === "echo";
                    const clash = join.verdict === "clash";
                    const how = join.technique ? names[join.technique] : join.verdict === "cut" ? "Clean cut" : "Crossfade";
                    return {
                        fromId: join.fromId,
                        toId: join.toId,
                        label: clash ? `Weak join: ${how.toLowerCase()}` : poor ? `Not recommended: ${how.toLowerCase()}` : how,
                        weak: clash || poor,
                    };
                }),
            };
        },
        async join(trackIds, index, shifts) {
            try {
                const heard = await auditionedJoin(
                    { ...mixOptions(trackIds, shifts), join: index },
                    tracksByIds,
                    (itemId) => client.buildStaticAudioUrl(itemId),
                );
                return heard?.file ?? null;
            } catch (error) {
                // ffmpeg quotes its input, and that URL carries the media server's key.
                throw new Error(redact(error instanceof Error ? error.message : String(error)));
            }
        },
        async preview(itemId, signal) {
            const row = songTracks([itemId]).get(itemId);
            if (!row) return null;
            const from = previewStartSeconds(row.runtimeTicks);
            const upstream = await fetch(
                client.buildAudioPreviewUrl(itemId, secondsToTicks(from), PREVIEW_BITRATE),
                { signal },
            );
            return upstream.ok ? (upstream.body as ReadableStream<Uint8Array> | null) : null;
        },
        record(trackIds, mayEncode, contributors, shifts = []) {
            const options = mixOptions(trackIds);
            const started = startBake(cartBakeKey(trackIds), ProxyManager.PROXY_TIMEOUT, "Activity mix", {
                crossfadeSeconds: defaultCrossfadeSeconds(),
                beatmatch: options.beatmatch,
                continuous: options.continuous,
                keepOrder: true,
                joinShifts: { trackIds, shifts },
            }, mayEncode, contributors);
            if (started.kind === "refused") {
                return started.error === NOT_NOW ? { resting: true } : { error: started.error };
            }
            const jobId = started.kind === "started" ? started.job.jobId : null;
            return {
                poll() {
                    if (started.kind === "reused") return recorded(started.bakeKey);
                    const job = getAudioJob(jobId!);
                    if (!job || job.status === "failed") return { state: "failed" };
                    if (job.status !== "ready") {
                        return {
                            state: "working",
                            percent: job.progress?.percent ?? 0,
                            // The job's own labels are not written for the Activity.
                            label: job.progress?.phase === "join" ? "Joining the tracks" : "Getting the tracks ready",
                        };
                    }
                    return recorded(started.bakeKey);
                },
            };
        },
    };
}
