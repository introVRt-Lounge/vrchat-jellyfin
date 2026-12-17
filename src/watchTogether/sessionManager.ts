import { createHash, randomBytes, timingSafeEqual } from "crypto";
import WatchTogetherStore from "./sessionStore";
import { applyHostCommand, initialPlayState, type HostCommand, type WatchPlayState } from "./playState";
import {
    prepareProgressFromFanout,
    type WatchPrepareProgress,
} from "./prepareProgress";
import type {
    WatchMediaKind,
    WatchSession,
    WatchSessionHostView,
    WatchSessionPublicView,
    WatchSessionStatus,
} from "./types";

/** 24 bytes = 192 bits (match /v capability ids). */
const ID_BYTES = 24;
const HOST_SECRET_BYTES = 24;

export const WATCH_TOGETHER_ROOM_CAP = 8;

function hashSecret(secret: string): string {
    return createHash("sha256").update(secret, "utf8").digest("hex");
}

function safeEqualHex(a: string, b: string): boolean {
    try {
        const ba = Buffer.from(a, "hex");
        const bb = Buffer.from(b, "hex");
        if (ba.length !== bb.length || ba.length === 0) return false;
        return timingSafeEqual(ba, bb);
    } catch {
        return false;
    }
}

export type CreateWatchSessionInput = {
    itemId: string;
    title: string;
    ttlMs: number;
    mediaKind: WatchMediaKind;
    mediaUrl?: string | null;
    streamId?: string | null;
    ociPrefix?: string;
    fanoutJobId?: string;
    createdByDiscordId?: string;
    nowMs?: number;
};

type SessionEndListener = (sessionId: string, reason: "revoked" | "expired") => void;
type MediaReadyListener = (sessionId: string, mediaUrl: string) => void;
type PrepareLookup = (fanoutJobId: string | undefined) => {
    status?: string | null;
    error?: string | null;
} | null;

export default class WatchTogetherManager {
    public static sessions: Map<string, WatchSession> = new Map();
    private static store: WatchTogetherStore | null = null;
    private static participantCounts: Map<string, number> = new Map();
    private static endListeners: SessionEndListener[] = [];
    private static mediaReadyListeners: MediaReadyListener[] = [];
    private static prepareLookup: PrepareLookup | null = null;
    private static expiryTimer: NodeJS.Timeout | null = null;

    static init(store?: WatchTogetherStore) {
        WatchTogetherManager.store = store ?? WatchTogetherStore.fromEnv();
        WatchTogetherManager.sessions = new Map();
        WatchTogetherManager.participantCounts = new Map();

        for (const entry of WatchTogetherManager.store.load()) {
            if (!entry?.id || !entry?.itemId) continue;
            WatchTogetherManager.sessions.set(entry.id, entry);
        }
        WatchTogetherManager.persist();
        if (WatchTogetherManager.expiryTimer) {
            clearInterval(WatchTogetherManager.expiryTimer);
        }
        WatchTogetherManager.expiryTimer = setInterval(() => {
            WatchTogetherManager.sweepExpired();
        }, 15_000);
        WatchTogetherManager.expiryTimer.unref?.();
        console.log(
            `WatchTogetherManager loaded ${WatchTogetherManager.sessions.size} session(s)`,
        );
    }

    static onSessionEnded(listener: SessionEndListener) {
        WatchTogetherManager.endListeners.push(listener);
    }

    static onMediaReady(listener: MediaReadyListener) {
        WatchTogetherManager.mediaReadyListeners.push(listener);
    }

    /** Optional fan-out job lookup so public views can drive the prepare pie. */
    static setPrepareLookup(lookup: PrepareLookup | null) {
        WatchTogetherManager.prepareLookup = lookup;
    }

    private static emitEnded(sessionId: string, reason: "revoked" | "expired") {
        for (const listener of WatchTogetherManager.endListeners) {
            try {
                listener(sessionId, reason);
            } catch (err) {
                console.error("Watch Together end listener failed:", err);
            }
        }
    }

    private static emitMediaReady(sessionId: string, mediaUrl: string) {
        for (const listener of WatchTogetherManager.mediaReadyListeners) {
            try {
                listener(sessionId, mediaUrl);
            } catch (err) {
                console.error("Watch Together mediaReady listener failed:", err);
            }
        }
    }

    static prepareFor(session: WatchSession): WatchPrepareProgress {
        const job = WatchTogetherManager.prepareLookup?.(session.fanoutJobId) || null;
        return prepareProgressFromFanout({
            fanoutStatus: job?.status,
            mediaUrl: session.mediaUrl,
            error: job?.error,
        });
    }

    static sweepExpired(nowMs: number = Date.now()) {
        for (const session of WatchTogetherManager.sessions.values()) {
            if (session.revokedAt) continue;
            if (WatchTogetherManager.isExpired(session, nowMs)) {
                WatchTogetherManager.emitEnded(session.id, "expired");
            }
        }
    }

    static createSession(input: CreateWatchSessionInput): {
        session: WatchSession;
        hostSecret: string;
    } {
        const nowMs = input.nowMs ?? Date.now();
        const id = randomBytes(ID_BYTES).toString("base64url");
        const hostSecret = randomBytes(HOST_SECRET_BYTES).toString("base64url");
        const session: WatchSession = {
            id,
            hostSecretHash: hashSecret(hostSecret),
            itemId: input.itemId,
            streamId: input.streamId ?? null,
            mediaKind: input.mediaKind,
            mediaUrl: input.mediaUrl ?? null,
            ociPrefix: input.ociPrefix,
            fanoutJobId: input.fanoutJobId,
            title: input.title,
            createdAt: new Date(nowMs).toISOString(),
            ttlMs: input.ttlMs,
            playState: initialPlayState(nowMs),
            createdByDiscordId: input.createdByDiscordId,
        };
        WatchTogetherManager.sessions.set(id, session);
        WatchTogetherManager.persist();
        return { session, hostSecret };
    }

    static getSession(id: string, nowMs: number = Date.now()): WatchSession | undefined {
        const session = WatchTogetherManager.sessions.get(id);
        if (!session) return undefined;
        if (session.revokedAt) return session;
        if (WatchTogetherManager.isExpired(session, nowMs)) {
            return session;
        }
        return session;
    }

    static isExpired(session: WatchSession, nowMs: number = Date.now()): boolean {
        const created = Date.parse(session.createdAt);
        if (!Number.isFinite(created)) return true;
        return nowMs - created > session.ttlMs;
    }

    static statusOf(session: WatchSession, nowMs: number = Date.now()): WatchSessionStatus {
        if (session.revokedAt) return "revoked";
        if (WatchTogetherManager.isExpired(session, nowMs)) return "expired";
        if (!session.mediaUrl) return "preparing";
        return "ready";
    }

    static verifyHostSecret(session: WatchSession, hostSecret: string | undefined | null): boolean {
        if (!hostSecret || typeof hostSecret !== "string") return false;
        return safeEqualHex(session.hostSecretHash, hashSecret(hostSecret));
    }

    static revoke(id: string, nowMs: number = Date.now()): WatchSession | undefined {
        const session = WatchTogetherManager.sessions.get(id);
        if (!session) return undefined;
        if (session.revokedAt) return session;
        session.revokedAt = new Date(nowMs).toISOString();
        session.mediaUrl = null;
        WatchTogetherManager.sessions.set(id, session);
        WatchTogetherManager.persist();
        WatchTogetherManager.emitEnded(id, "revoked");
        return session;
    }

    static setMediaUrl(
        id: string,
        mediaUrl: string,
        mediaKind?: WatchMediaKind,
        ociPrefix?: string,
    ): WatchSession | undefined {
        const session = WatchTogetherManager.sessions.get(id);
        if (!session || session.revokedAt) return undefined;
        const wasEmpty = !session.mediaUrl;
        session.mediaUrl = mediaUrl;
        if (mediaKind) session.mediaKind = mediaKind;
        if (ociPrefix) session.ociPrefix = ociPrefix;
        WatchTogetherManager.sessions.set(id, session);
        WatchTogetherManager.persist();
        if (wasEmpty && mediaUrl) {
            WatchTogetherManager.emitMediaReady(id, mediaUrl);
        }
        return session;
    }

    static applyHostCommand(
        id: string,
        hostSecret: string,
        cmd: HostCommand,
        nowMs: number = Date.now(),
    ): { ok: true; playState: WatchPlayState } | { ok: false; error: string } {
        const session = WatchTogetherManager.getSession(id, nowMs);
        if (!session) return { ok: false, error: "NOT_FOUND" };
        const status = WatchTogetherManager.statusOf(session, nowMs);
        if (status === "revoked") return { ok: false, error: "REVOKED" };
        if (status === "expired") return { ok: false, error: "EXPIRED" };
        if (!WatchTogetherManager.verifyHostSecret(session, hostSecret)) {
            return { ok: false, error: "NOT_HOST" };
        }
        const next = applyHostCommand(session.playState, cmd, nowMs);
        if (!next) return { ok: false, error: "BAD_COMMAND" };
        session.playState = next;
        WatchTogetherManager.sessions.set(id, session);
        WatchTogetherManager.persist();
        return { ok: true, playState: next };
    }

    static setParticipantCount(id: string, count: number) {
        WatchTogetherManager.participantCounts.set(id, Math.max(0, count));
    }

    static participantCount(id: string): number {
        return WatchTogetherManager.participantCounts.get(id) ?? 0;
    }

    static publicView(session: WatchSession, nowMs: number = Date.now()): WatchSessionPublicView {
        const status = WatchTogetherManager.statusOf(session, nowMs);
        const created = Date.parse(session.createdAt);
        const expiresAt = new Date(created + session.ttlMs).toISOString();
        const mediaUrl =
            status === "ready" || status === "preparing" ? session.mediaUrl : null;
        const prepare = WatchTogetherManager.prepareFor({
            ...session,
            mediaUrl,
        });
        const joinReady = Boolean(mediaUrl) && prepare.joinReady !== false;
        return {
            id: session.id,
            title: session.title,
            status,
            mediaKind: session.mediaKind,
            mediaUrl,
            expiresAt,
            playState: session.playState,
            participantCount: WatchTogetherManager.participantCount(session.id),
            joinReady,
            joinPath: joinReady ? `/w/${session.id}` : null,
            prepare,
        };
    }

    static hostCreateView(
        session: WatchSession,
        hostSecret: string,
        nowMs: number = Date.now(),
    ): WatchSessionHostView {
        const pub = WatchTogetherManager.publicView(session, nowMs);
        return {
            ...pub,
            hostPath: `/w/${session.id}/host?host=${encodeURIComponent(hostSecret)}`,
            hostSecret,
        };
    }

    /** Identical empty response for unknown / revoked / expired (no oracle). */
    static gonePayload() {
        return { error: "Session not found or expired." };
    }

    private static persist() {
        if (!WatchTogetherManager.store) return;
        try {
            WatchTogetherManager.store.save(Array.from(WatchTogetherManager.sessions.values()));
        } catch (err) {
            console.error("Failed to persist Watch Together store:", err);
        }
    }
}
