/**
 * The Discord Activity's own listener (#399).
 *
 * It is a second Express app on a second port, not routes on the main one, so
 * that what Discord's proxy can reach is exactly what is declared in this file.
 * The main app sits behind Cloudflare Access, which cannot run inside the
 * Activity iframe; this listener authenticates with Discord instead.
 *
 * Public without a session: the page, its script and style, and the client id.
 * Everything else needs a session, which needs a guild member who Discord says
 * is in the instance.
 *
 * Token lifetime: the Discord access token is used once, to check membership,
 * and is not stored. Our session token lives in memory for SESSION_TTL_MS; when
 * it lapses, or the process restarts, the client is told so and signs in again.
 */
import { FILE_MISSING } from "../audio/trackFile";
import { addContributor, type TapeContributor } from "../audio/tapeContributors";
import { randomBytes } from "crypto";
import express from "express";
import http from "http";
import path from "path";
import { Readable } from "stream";
import { pipeline } from "stream/promises";
import { WebSocket, WebSocketServer } from "ws";
import {
    applyHostCommand,
    initialPlayState,
    projectPositionSec,
    type HostCommand,
    type WatchPlayState,
} from "../watchTogether/playState";
import type { DiscordApi } from "./discordApi";
import { PREVIEW_SECONDS, type MixLibrary, type MixPlanView, type RecordedTape, type Recording } from "./mixLibrary";
import {
    addTrack,
    emptyMix,
    mayReplace,
    moveTrack,
    removeTrack,
    replaceWithSongMix,
    settleHost,
    tally,
    undoReplace,
    voteJoin,
    type Mix,
    type Person,
} from "./mixRoom";
import { createSignInLimits, type ProxyVerifier } from "./signInLimits";

export const SESSION_TTL_MS = 6 * 60 * 60 * 1000;
const SOCKETS_PER_USER = 3;
const MESSAGES_PER_10_SEC = 40;
const MAX_BUFFERED_BYTES = 1024 * 1024;
const TAPE_CACHE_MS = 2000;
/** How long an empty room keeps its place, so a dropped connection loses nothing. */
export const EMPTY_ROOM_MS = 10 * 60 * 1000;
export const HEARTBEAT_MS = 30_000;
/** Close code telling the client to sign in again. */
export const CLOSE_SIGN_IN_AGAIN = 4001;

/** Between one recording starting and the next, over every room. */
export const RECORD_GAP_MS = 5 * 60 * 1000;
const RECORD_POLL_MS = 1000;
const SEARCHES_PER_10_SEC = 20;
const PREVIEWS_PER_MINUTE = 6;
const PREVIEWS_AT_ONCE = 3;
const SONG_MIXES_PER_MINUTE = 4;
/** How long a missing file is remembered before it is offered again. */
const MISSING_TTL_MS = 10 * 60 * 1000;
/** A clip of this length at the preview's bitrate. */
const PREVIEW_BYTES = (PREVIEW_SECONDS * 96_000) / 8;

/** Stop a stream after `max` bytes. */
async function* firstBytes(body: ReadableStream<Uint8Array>, max: number) {
    let left = max;
    for await (const chunk of Readable.fromWeb(body as import("stream/web").ReadableStream)) {
        yield (chunk as Buffer).subarray(0, left);
        left -= (chunk as Buffer).length;
        if (left <= 0) return;
    }
}

export type ActivityTape = {
    id: string;
    title: string;
    filePath: string;
    /** `by` is who added it, on a tape recorded from the shared mix. */
    tracks: Array<{ name: string | null; artist: string | null; startMs: number; by?: string }>;
    totalMs: number | null;
    /** What the cassette's label is written from. */
    name?: string | null;
    label?: string;
    crossfaded?: boolean;
    contributors?: TapeContributor[];
    recordedAt?: string;
    expiresAt?: string | null;
};

export type ActivityServerOptions = {
    clientId: string;
    api: DiscordApi;
    /** Recognises requests signed by Discord's proxy. */
    verifyProxy?: ProxyVerifier;
    /** The tapes anyone here may play, newest first. */
    shelf: () => ActivityTape[];
    /** Turns on the shared mix (#422). */
    library?: MixLibrary;
    recordPollMs?: number;
    staticDir: string;
    /** Lets the host app count tape downloads as "busy" before it restarts. */
    track?: express.RequestHandler;
    now?: () => number;
    heartbeatMs?: number;
};

export type ActivityServer = http.Server & {
    /** Listeners in rooms that are playing: a restart now would stop them. */
    playingListeners(): number;
};

type Session = Person & { instanceId: string; expiresAt: number };
type Room = {
    tapeId: string;
    state: WatchPlayState;
    sockets: Map<WebSocket, string>;
    emptySince: number | null;
    /** In the order people arrived. */
    people: Map<string, Person>;
    mix: Mix;
    /** The tape taken off the shelf. */
    picked: string | null;
    recording: { poll: () => Recording; percent: number; label: string; timer: NodeJS.Timeout } | null;
    plan: MixPlanView & { rev: number };
    /** The joins being worked out, if they are. */
    replanning: Promise<void> | null;
    /** A mix is being made from a song. */
    making?: boolean;
    /** The join being rendered, if one is. */
    rendering: string | null;
    /** The mix's files are being looked at, ahead of a recording. */
    checking?: boolean;
};

export function createActivityServer(opts: ActivityServerOptions): ActivityServer {
    const now = opts.now ?? Date.now;
    const sessions = new Map<string, Session>();
    const rooms = new Map<string, Room>();
    const admit = createSignInLimits(now);
    let cached: { at: number; tapes: ActivityTape[] } | null = null;
    /** Moves when the shelf gains or loses a tape, so pages know to read it again. */
    let shelfRev = 0;

    // Looking tapes up reads the disk; listeners must not be able to drive that.
    const shelf = (): ActivityTape[] => {
        const at = now();
        if (!cached || at - cached.at >= TAPE_CACHE_MS) {
            const tapes = opts.shelf();
            const ids = (list: ActivityTape[]) => list.map((t) => t.id).join();
            if (cached && ids(cached.tapes) !== ids(tapes)) shelfRev += 1;
            cached = { at, tapes };
        }
        return cached.tapes;
    };

    const sessionFor = (token: string): Session | null => {
        const session = sessions.get(token);
        if (!session) return null;
        if (session.expiresAt > now()) return session;
        sessions.delete(token);
        return null;
    };

    let lastRecordAt = -Infinity;
    const searches = new Map<string, number[]>();
    const previews = new Map<string, number[]>();
    const songMixes = new Map<string, number[]>();
    const previewing = new Set<string>();
    /** Tracks whose file was gone when last looked at, and when that was. */
    const gone = new Map<string, number>();
    const isGone = (itemId: string) => {
        const at = gone.get(itemId);
        if (at !== undefined && now() - at >= MISSING_TTL_MS) gone.delete(itemId);
        return gone.has(itemId);
    };
    const goneText = (itemId: string) =>
        `${opts.library?.track(itemId)?.name ?? "That track"} is not available: ${FILE_MISSING}.`;

    /** False when this person has had `max` of these inside `windowMs`. */
    const allow = (log: Map<string, number[]>, userId: string, max: number, windowMs: number) => {
        const recent = (log.get(userId) ?? []).filter((at) => now() - at < windowMs);
        if (recent.length >= max) return false;
        log.set(userId, [...recent, now()]);
        return true;
    };

    const roomTape = (room: Room): ActivityTape | null => shelf().find((t) => t.id === room.picked) ?? null;

    /** Sound is coming out: a tape is picked, running, and not yet at its end. */
    const isPlaying = (room: Room): boolean => {
        const tape = roomTape(room);
        if (!tape || room.state.paused) return false;
        return tape.totalMs === null || projectPositionSec(room.state, now()) * 1000 < tape.totalMs;
    };

    /** While a tape plays, only the host takes it off; with no host, anyone. */
    const mayChange = (room: Room, userId: string) =>
        !isPlaying(room) || !room.mix.hostId || room.mix.hostId === userId;

    const app = express();
    app.disable("x-powered-by");
    app.use(express.static(opts.staticDir, { index: "index.html" }));

    app.get("/api/config", (_req, res) => {
        res.json({ clientId: opts.clientId });
    });

    app.post("/api/session", express.json({ limit: "4kb" }), async (req, res) => {
        const at = now();
        const { code, instanceId } = req.body ?? {};
        if (typeof code !== "string" || typeof instanceId !== "string" || !code || !instanceId) {
            res.status(400).json({ error: "Missing sign-in code or instance." });
            return;
        }
        const user = opts.verifyProxy?.((name) => req.get(name)) ?? null;
        const attempt = admit(user, req.get("cf-connecting-ip") || req.socket.remoteAddress || "unknown");
        if (!attempt) {
            res.set("Retry-After", "10");
            res.status(429).json({ error: "Busy signing people in; trying again shortly." });
            return;
        }
        try {
            const accessToken = await opts.api.exchangeCode(code);
            const userId = accessToken ? await opts.api.userId(accessToken) : null;
            if (!accessToken || !userId) {
                attempt.failed();
                res.status(401).json({ error: "Discord did not accept the sign-in." });
                return;
            }
            const member = await opts.api.member(accessToken);
            if (!member) {
                attempt.failed();
                res.status(403).json({ error: "Listening is for IntroVRt Lounge members." });
                return;
            }
            if (!(await opts.api.isInInstance(instanceId, userId))) {
                attempt.failed();
                res.status(403).json({ error: "Discord does not list you in this Activity." });
                return;
            }
            for (const [token, session] of sessions) {
                if (session.expiresAt <= at) sessions.delete(token);
            }
            const session = randomBytes(24).toString("base64url");
            sessions.set(session, { userId, instanceId, expiresAt: at + SESSION_TTL_MS, ...member });
            // Says whether proxy authentication is reaching us, and nothing about who.
            console.log(`Activity sign-in admitted (proxy signature: ${user ? "yes" : "no"})`);
            res.json({ session, accessToken });
        } catch (error) {
            console.error("Activity sign-in failed:", error instanceof Error ? error.message : error);
            res.status(502).json({ error: "Could not reach Discord; try again." });
        } finally {
            attempt.release();
        }
    });

    app.get("/api/tapes/:session", (req, res) => {
        if (!sessionFor(req.params.session)) {
            res.status(401).end();
            return;
        }
        res.set("Cache-Control", "no-store");
        res.json({ tapes: shelf().map(publicTape) });
    });

    // A media element cannot send headers, so the session travels in the path.
    // The tape id keeps a player from reading a replacement file half way through.
    const countAsBusy: express.RequestHandler = opts.track ?? ((_req, _res, next) => next());
    app.get("/media/:session/:tapeId", countAsBusy, (req, res) => {
        const session = sessionFor(req.params.session);
        if (!session) {
            res.status(401).end();
            return;
        }
        const tape = shelf().find((t) => t.id === req.params.tapeId);
        if (!tape) {
            res.status(404).end();
            return;
        }
        res.type("video/mp4");
        res.set("Cache-Control", "private, no-store");
        res.sendFile(path.resolve(tape.filePath), (error) => {
            if (error && !res.headersSent) res.status(404).end();
        });
    });

    const library = opts.library;
    if (library) {
        app.get("/api/mix/:session/search", (req, res) => {
            const session = sessionFor(req.params.session);
            if (!session) {
                res.status(401).end();
                return;
            }
            if (!allow(searches, session.userId, SEARCHES_PER_10_SEC, 10_000)) {
                res.status(429).json({ error: "That is a lot of searching; give it a few seconds." });
                return;
            }
            const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 100) : "";
            res.set("Cache-Control", "no-store");
            res.json({ tracks: q ? library.search(q).map(({ song: _song, ...track }) => track) : [] });
        });

        app.get("/media/:session/preview/:itemId", countAsBusy, async (req, res) => {
            const session = sessionFor(req.params.session);
            if (!session) {
                res.status(401).end();
                return;
            }
            if (!library.track(req.params.itemId)) {
                res.status(404).end();
                return;
            }
            const { userId } = session;
            if (
                previewing.has(userId) ||
                previewing.size >= PREVIEWS_AT_ONCE ||
                !allow(previews, userId, PREVIEWS_PER_MINUTE, 60_000)
            ) {
                res.status(429).end();
                return;
            }
            previewing.add(userId);
            const hangUp = new AbortController();
            res.on("close", () => hangUp.abort());
            try {
                const body = await library.preview(req.params.itemId, hangUp.signal);
                if (!body) {
                    const missing = await lookFor(req.params.itemId);
                    if (missing) tell(userId, goneText(req.params.itemId));
                    res.status(missing ? 404 : 502).end();
                    return;
                }
                res.type("audio/mpeg").set("Cache-Control", "private, no-store");
                await pipeline(Readable.from(firstBytes(body, PREVIEW_BYTES)), res);
            } catch {
                // The upstream URL carries the media server's key, so nothing is logged from it.
                if (!res.headersSent) res.status(502).end();
                else res.destroy();
            } finally {
                hangUp.abort();
                previewing.delete(userId);
            }
        });

        app.get("/media/:session/join/:index", countAsBusy, async (req, res) => {
            const session = sessionFor(req.params.session);
            const room = session && rooms.get(session.instanceId);
            if (!room) {
                res.status(401).end();
                return;
            }
            // The join is heard with whatever was done to make it work.
            await replan(room);
            const index = Number(req.params.index);
            const ids = room.mix.tracks.map((t) => t.itemId);
            if (Number(req.query.rev) !== room.mix.rev || !Number.isInteger(index) || index < 0 || index >= ids.length - 1) {
                res.status(409).end();
                return;
            }
            const wanted = `${room.mix.rev}:${index}`;
            if (room.rendering && room.rendering !== wanted) {
                res.status(429).end();
                return;
            }
            room.rendering = wanted;
            try {
                const file = await library.join(ids, index, room.plan.shifts);
                if (!file) {
                    res.status(404).end();
                    return;
                }
                res.type("audio/wav").set("Cache-Control", "private, no-store");
                res.sendFile(path.resolve(file), (error) => {
                    if (error && !res.headersSent) res.status(404).end();
                });
            } catch (error) {
                console.error("Activity join audition failed:", error instanceof Error ? error.message : error);
                const pair = [ids[index], ids[index + 1]];
                const found = await Promise.all(pair.map(lookFor));
                const missing = pair.find((_, i) => found[i]);
                if (missing) tell(session!.userId, goneText(missing));
                res.status(missing ? 404 : 500).end();
            } finally {
                room.rendering = null;
            }
        });
    }

    app.use((_req, res) => {
        res.status(404).end();
    });
    // Express's own handler answers with a stack trace; this port is public.
    app.use(((error, _req, res, _next) => {
        res.status(typeof error?.status === "number" ? error.status : 500).end();
    }) as express.ErrorRequestHandler);

    const server = http.createServer(app) as ActivityServer;
    const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 });
    const alive = new WeakSet<WebSocket>();
    const tokens = new WeakMap<WebSocket, string>();

    server.on("upgrade", (req, socket, head) => {
        socket.on("error", () => socket.destroy());
        const match = /^\/ws\/([A-Za-z0-9_-]+)$/.exec((req.url ?? "").split("?")[0]);
        if (!match) {
            socket.destroy();
            return;
        }
        wss.handleUpgrade(req, socket, head, (ws) => join(ws, match[1]));
    });

    const send = (ws: WebSocket, message: unknown) => {
        if (ws.readyState !== WebSocket.OPEN) return;
        // A client that stops reading must not fill the process's memory.
        if (ws.bufferedAmount > MAX_BUFFERED_BYTES) ws.terminate();
        else ws.send(JSON.stringify(message));
    };

    const publicTape = (tape: ActivityTape | null) =>
        tape && {
            id: tape.id,
            title: tape.title,
            name: tape.name,
            label: tape.label,
            crossfaded: tape.crossfaded,
            contributors: tape.contributors,
            tracks: tape.tracks,
            totalMs: tape.totalMs,
            recordedAt: tape.recordedAt,
            expiresAt: tape.expiresAt,
        };

    /** A room starts over, paused at the top, when the tape changes. */
    const onTape = (room: Room, tape: ActivityTape | null): boolean => {
        const id = tape?.id ?? "";
        if (room.tapeId === id) return false;
        room.tapeId = id;
        room.state = { ...initialPlayState(now()), rev: room.state.rev + 1 };
        return true;
    };

    const present = (room: Room): Person[] => {
        const here = new Set(room.sockets.values());
        return [...room.people.values()].filter((p) => here.has(p.userId));
    };

    /** The mix as one person sees it: names, never ids of people. */
    const publicMix = (room: Room, userId: string) => {
        const { mix, plan } = room;
        const host = mix.hostId ? room.people.get(mix.hostId) : undefined;
        return {
            rev: mix.rev,
            totalMs: plan.totalMs,
            host: host?.name ?? null,
            youHost: mix.hostId === userId,
            tracks: mix.tracks.map(({ itemId, name, artist, bpm, runtimeMs, byName, byId }) => ({
                itemId,
                name,
                artist,
                bpm,
                runtimeMs,
                by: byName,
                mine: byId === userId,
            })),
            joins: mix.tracks.slice(1).map((to, i) => {
                const from = mix.tracks[i];
                const planned = plan.joins.find((j) => j.fromId === from.itemId && j.toId === to.itemId);
                return {
                    // Planned and still missing: the planner could not use one of the two.
                    label: planned?.label ?? (plan.rev === mix.rev ? "No join for these two" : ""),
                    weak: planned?.weak ?? false,
                    ...tally(mix, from.itemId, to.itemId, userId),
                };
            }),
            recording: room.recording && { percent: room.recording.percent, label: room.recording.label },
            making: Boolean(room.making),
            canUndo: Boolean(mix.before) && mix.hostId === userId,
            missing: [...gone.keys()].filter(isGone),
        };
    };

    const broadcast = (room: Room) => {
        const tape = roomTape(room);
        onTape(room, tape);
        if (library) settleHost(room.mix, present(room), now());
        const message = {
            type: "room",
            tape: publicTape(tape),
            state: room.state,
            serverNowMs: now(),
            listeners: room.sockets.size,
            shelfRev,
        };
        for (const [ws, userId] of room.sockets) {
            const own = { ...message, canChange: mayChange(room, userId) };
            send(ws, library ? { ...own, mix: publicMix(room, userId) } : own);
        }
    };

    /** Look at a track's file, and tell every room if what is known has changed. */
    const lookFor = async (itemId: string): Promise<boolean> => {
        const missing = await opts.library!.missing(itemId).catch(() => false);
        const known = gone.has(itemId);
        if (missing) gone.set(itemId, now());
        else gone.delete(itemId);
        if (known !== missing) for (const room of rooms.values()) broadcast(room);
        return missing;
    };

    /** Work out the joins of the current order; one at a time, latest order last. */
    const replan = (room: Room): Promise<void> => {
        if (!library || room.plan.rev === room.mix.rev) return Promise.resolve();
        return (room.replanning ??= (async () => {
            // So the promise is stored before it can finish.
            await null;
            try {
                while (room.plan.rev !== room.mix.rev) await planOnce(room);
            } finally {
                room.replanning = null;
            }
        })());
    };

    const planOnce = async (room: Room) => {
        const { mix } = room;
        const rev = mix.rev;
        const ids = mix.tracks.map((t) => t.itemId);
        const planned: MixPlanView = ids.length
            ? await library!.plan(ids, ids.filter((id) => mix.pinned.has(id))).catch((error) => {
                  console.error("Activity mix plan failed:", error instanceof Error ? error.name : "error");
                  return { totalMs: 0, joins: [] };
              })
            : { totalMs: 0, joins: [] };
        // The mix changed meanwhile: this answer is for an order nobody has now.
        if (mix.rev === rev && planned.order) {
            const at = new Map(planned.order.map((id, i) => [id, i]));
            const moved = mix.tracks.filter((t, i) => at.get(t.itemId) !== i);
            mix.tracks = [...mix.tracks].sort((a, b) => at.get(a.itemId)! - at.get(b.itemId)!);
            if (moved.length) {
                mix.rev += 1;
                room.plan = { ...planned, rev: mix.rev };
                for (const ws of room.sockets.keys()) notice(ws, "Moved tracks so the joins work.");
                broadcast(room);
                return;
            }
        }
        room.plan = { ...planned, rev };
        broadcast(room);
    };

    /** Replace the mix with one built from a track. */
    const makeSongMix = async (room: Room, ws: WebSocket, who: Person, itemId: string) => {
        if (!library) return;
        const track = library.track(itemId);
        if (!track) return notice(ws, "That track is not in the library.");
        if (!mayReplace(room.mix, who.userId)) return notice(ws, "Only the host can replace the mix.");
        if (room.making) return notice(ws, "A mix is already being made.");
        if (!allow(songMixes, who.userId, SONG_MIXES_PER_MINUTE, 60_000)) {
            return notice(ws, "That is a lot of mixes; give it a minute.");
        }
        room.making = true;
        broadcast(room);
        try {
            if (await lookFor(itemId)) return notice(ws, goneText(itemId));
            const made = await library.songMix(itemId);
            if (!made) return notice(ws, "Could not make a mix from that song.");
            const found = await Promise.all(made.tracks.map((t) => lookFor(t.itemId)));
            const tracks = made.tracks.filter((_, i) => !found[i]);
            if (tracks.length < 2) return notice(ws, "There are no related songs to mix with that one.");
            if (room.recording) return notice(ws, "The mix is locked while it records.");
            const replaced = room.mix.tracks.length;
            const refused = replaceWithSongMix(room.mix, who, tracks);
            if (refused) return notice(ws, refused);
            const short = made.reachedTarget ? "" : " The library ran out of related songs before 30 minutes.";
            const took = replaced ? " The host can undo it." : "";
            for (const socket of room.sockets.keys()) {
                notice(socket, `${who.name} made a mix from ${track.name ?? "a song"}.${took}${short}`);
            }
        } finally {
            room.making = false;
            broadcast(room);
            void replan(room);
        }
    };

    /** Take a tape off the shelf and play it from the top. */
    const pick = (room: Room, tape: ActivityTape) => {
        room.picked = room.tapeId = tape.id;
        room.state = { ...initialPlayState(now()), paused: false, rev: room.state.rev + 1 };
    };

    /** The new tape goes on the shelf, and into the player if nothing is playing. */
    const finishRecording = async (room: Room, tape: RecordedTape, names: Map<string, string>) => {
        await opts.library!.share(tape.id, Object.fromEntries(names));
        cached = null;
        shelfRev += 1;
        const made = shelf().find((t) => t.id === tape.id);
        if (made && !isPlaying(room)) pick(room, made);
        else for (const socket of room.sockets.keys()) notice(socket, "The new tape is on the shelf.");
        broadcast(room);
    };

    const notice = (ws: WebSocket, text: string) => send(ws, { type: "notice", text });

    /** To one person, on whichever of their screens are open. */
    const tell = (userId: string, text: string) => {
        for (const room of rooms.values()) {
            for (const [ws, who] of room.sockets) if (who === userId) notice(ws, text);
        }
    };

    const record = async (room: Room, ws: WebSocket, userId: string) => {
        if (!library) return;
        if (room.mix.hostId !== userId) return notice(ws, "Only the host can record.");
        if (room.recording) return;
        if (room.mix.tracks.length < 2) return notice(ws, "Add at least two tracks first.");
        if (room.checking) return;
        // A tape recorded without one of them would not be the tape that was built.
        room.checking = true;
        const ids = room.mix.tracks.map((t) => t.itemId);
        const found = await Promise.all(ids.map(lookFor)).finally(() => (room.checking = false));
        const missing = ids.find((_, i) => found[i]);
        if (missing) return notice(ws, `${goneText(missing)} Remove it to record.`);
        // The mix or the host may have changed while we looked.
        // The tape is cut with the order and key shifts the joins were planned with.
        await replan(room);
        if (room.mix.hostId !== userId || room.recording || room.mix.tracks.length < 2) return;
        const busy = [...rooms.values()].some((other) => other.recording);
        const wait = lastRecordAt + RECORD_GAP_MS - now();
        if (busy) return notice(ws, "Another mix is being recorded; try again when it is done.");
        const names = new Map(room.mix.tracks.map((t) => [t.itemId, t.byId]));
        // The host who records comes first, then everyone whose track is on it.
        let credit: TapeContributor[] | undefined;
        for (const id of new Set([userId, ...names.values()])) {
            const person = room.people.get(id);
            if (!person) continue;
            const { name, picture } = person;
            credit = addContributor(credit, { name, picture, discordUserId: id }, false);
        }
        // Too soon for a new encode still allows a tape that already exists.
        const started = library.record(
            room.mix.tracks.map((t) => t.itemId),
            wait <= 0,
            credit,
            room.plan.shifts,
        );
        if ("error" in started) return notice(ws, "This mix cannot be recorded here yet.");
        if ("resting" in started) {
            return notice(ws, `Recording is resting; try again in ${Math.ceil(wait / 60_000)} min.`);
        }
        room.mix.before = null;
        const first = started.poll();
        if (first.state === "ready") return finishRecording(room, first.tape, names);
        if (wait <= 0) lastRecordAt = now();
        const timer = setInterval(() => {
            const at = started.poll();
            if (at.state === "working") {
                if (room.recording) Object.assign(room.recording, { percent: at.percent, label: at.label });
            } else {
                clearInterval(timer);
                room.recording = null;
                if (at.state === "ready") {
                    void finishRecording(room, at.tape, names).catch((error) =>
                        console.error("Activity tape not shelved:", error instanceof Error ? error.name : "error"));
                } else for (const socket of room.sockets.keys()) notice(socket, "The recording did not finish. Try again.");
            }
            broadcast(room);
        }, opts.recordPollMs ?? RECORD_POLL_MS);
        timer.unref();
        room.recording = { poll: started.poll, percent: 0, label: "Starting", timer };
        broadcast(room);
    };

    /** A message about the shared mix. */
    const onMix = (room: Room, ws: WebSocket, who: Person, message: Record<string, unknown>) => {
        if (!library) return;
        const { type } = message;
        const id = typeof message.itemId === "string" ? message.itemId : "";
        if (type === "record") {
            void record(room, ws, who.userId).catch((error) =>
                console.error("Activity recording failed:", error instanceof Error ? error.name : "error"));
            return;
        }
        if (type === "vote") {
            const refused = voteJoin(room.mix, who, String(message.fromId), String(message.toId), message.vote);
            return refused ? notice(ws, refused) : broadcast(room);
        }
        if (room.recording) return notice(ws, "The mix is locked while it records.");
        if (type === "songmix") {
            void makeSongMix(room, ws, who, id).catch((error) => {
                console.error("Activity mix from a song failed:", error instanceof Error ? error.name : "error");
                notice(ws, "Could not make a mix from that song.");
            });
            return;
        }
        let refused: string | null;
        if (type === "undo") refused = undoReplace(room.mix, who);
        else if (type === "add") {
            const track = library.track(id);
            if (track && isGone(id)) refused = goneText(id);
            else refused = track ? addTrack(room.mix, who, track) : "That track is not in the library.";
            // Looked at afterwards, so tracks land in the order they were asked for.
            if (!refused) void lookFor(id);
        } else if (type === "remove") refused = removeTrack(room.mix, who, id);
        else refused = moveTrack(room.mix, id, message.by);
        if (refused) return notice(ws, refused);
        broadcast(room);
        void replan(room);
    };

    const leave = (instanceId: string, room: Room, ws: WebSocket) => {
        if (!room.sockets.delete(ws)) return;
        if (room.sockets.size) {
            broadcast(room);
            return;
        }
        // Nobody left: hold the place rather than play to an empty room.
        room.state = applyHostCommand(room.state, { type: "pause" }, now()) ?? room.state;
        room.emptySince = now();
    };

    function join(ws: WebSocket, token: string) {
        // First, before anything can close the socket: an unhandled "error" from a
        // bad frame would take down the whole process, web app included.
        ws.on("error", () => ws.terminate());
        const session = sessionFor(token);
        if (!session) {
            ws.close(CLOSE_SIGN_IN_AGAIN, "sign in again");
            return;
        }
        const { instanceId, userId } = session;
        let room = rooms.get(instanceId);
        if (!room) {
            room = {
                tapeId: "",
                state: initialPlayState(now()),
                sockets: new Map(),
                emptySince: null,
                people: new Map(),
                mix: emptyMix(),
                picked: null,
                recording: null,
                plan: { rev: 0, totalMs: 0, joins: [] },
                replanning: null,
                rendering: null,
            };
            rooms.set(instanceId, room);
        }
        const joined = room;
        // The newest connection wins: the older ones are usually already dead.
        const mine = [...joined.sockets].filter(([, id]) => id === userId).map(([socket]) => socket);
        for (const old of mine.slice(0, Math.max(0, mine.length - SOCKETS_PER_USER + 1))) {
            joined.sockets.delete(old);
            old.terminate();
        }
        joined.sockets.set(ws, userId);
        joined.people.set(userId, { userId, name: session.name, canHost: session.canHost, picture: session.picture });
        joined.emptySince = null;
        alive.add(ws);
        tokens.set(ws, token);
        broadcast(joined);

        let window = { startedAt: now(), count: 0 };
        ws.on("pong", () => alive.add(ws));
        ws.on("message", (raw) => {
            const at = now();
            if (at - window.startedAt > 10_000) window = { startedAt: at, count: 0 };
            if (++window.count > MESSAGES_PER_10_SEC) return;
            if (!sessionFor(token)) {
                ws.close(CLOSE_SIGN_IN_AGAIN, "sign in again");
                return;
            }
            let message: { type?: unknown; positionSec?: unknown; t0?: unknown } & Record<string, unknown>;
            try {
                message = JSON.parse(String(raw));
            } catch {
                return;
            }
            if (message?.type === "ping") {
                send(ws, { type: "pong", t0: message.t0, serverNowMs: at });
                return;
            }
            const type = message?.type;
            if (["add", "remove", "move", "vote", "record", "songmix", "undo"].includes(type as string)) {
                onMix(joined, ws, session, message);
                return;
            }
            if (type === "tape") {
                const tape = shelf().find((t) => t.id === message.tapeId);
                if (!tape) return notice(ws, "That tape is no longer on the shelf.");
                if (!mayChange(joined, userId)) return notice(ws, "Only the host can change the tape while it plays.");
                pick(joined, tape);
                broadcast(joined);
                return;
            }
            if (type !== "play" && type !== "pause" && type !== "seek") return;
            const command = {
                type,
                ...(typeof message.positionSec === "number"
                    ? { positionSec: message.positionSec }
                    : {}),
            } as HostCommand;
            // A command aimed at a tape that has just been replaced is dropped.
            if (onTape(joined, roomTape(joined))) {
                broadcast(joined);
                return;
            }
            // Times are the server's: a listener cannot backdate the room.
            const next = applyHostCommand(joined.state, command, at);
            if (!next) return;
            joined.state = next;
            broadcast(joined);
        });
        ws.on("close", () => leave(instanceId, joined, ws));
    }

    let announced = 0;
    const heartbeat = setInterval(() => {
        shelf();
        const changed = announced !== shelfRev;
        announced = shelfRev;
        for (const [instanceId, room] of rooms) {
            if (room.emptySince !== null) {
                if (!room.recording && now() - room.emptySince > EMPTY_ROOM_MS) rooms.delete(instanceId);
                continue;
            }
            for (const ws of [...room.sockets.keys()]) {
                if (!sessionFor(tokens.get(ws) ?? "")) {
                    ws.close(CLOSE_SIGN_IN_AGAIN, "sign in again");
                    leave(instanceId, room, ws);
                } else if (!alive.has(ws)) {
                    ws.terminate();
                    leave(instanceId, room, ws);
                } else {
                    alive.delete(ws);
                    ws.ping();
                }
            }
            // A new tape is announced without waiting for someone to press something.
            // Or a host's grace has run out.
            const host = library && settleHost(room.mix, present(room), now());
            if (room.sockets.size && (onTape(room, roomTape(room)) || host || changed)) broadcast(room);
        }
    }, opts.heartbeatMs ?? HEARTBEAT_MS);
    heartbeat.unref();
    server.on("close", () => {
        clearInterval(heartbeat);
        for (const room of rooms.values()) if (room.recording) clearInterval(room.recording.timer);
    });

    server.playingListeners = () =>
        [...rooms.values()].reduce(
            (sum, room) => sum + (!room.state.paused || room.mix.tracks.length ? room.sockets.size : 0),
            0,
        );

    return server;
}
