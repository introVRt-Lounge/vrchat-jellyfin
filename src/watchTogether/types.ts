import type { WatchPlayState } from "./playState";
import type { WatchPrepareProgress } from "./prepareProgress";

export type WatchMediaKind = "proxy" | "fanout";

export type WatchSessionStatus = "preparing" | "ready" | "revoked" | "expired";

export type WatchSession = {
    id: string;
    hostSecretHash: string;
    itemId: string;
    streamId: string | null;
    mediaKind: WatchMediaKind;
    mediaUrl: string | null;
    /** OCI object prefix for fan-out media; deleted on revoke when present. */
    ociPrefix?: string;
    fanoutJobId?: string;
    title: string;
    createdAt: string;
    ttlMs: number;
    revokedAt?: string;
    playState: WatchPlayState;
    createdByDiscordId?: string;
};

export type PersistedWatchSession = WatchSession;

export type WatchSessionPublicView = {
    id: string;
    title: string;
    status: WatchSessionStatus;
    mediaKind: WatchMediaKind;
    mediaUrl: string | null;
    expiresAt: string;
    playState: WatchPlayState;
    participantCount: number;
    /** Guests may join once media is bound (playable or ready). */
    joinReady: boolean;
    /** Present when joinReady; omitted/null while baking so mint UI cannot share early. */
    joinPath: string | null;
    prepare: WatchPrepareProgress;
};

export type WatchSessionHostView = WatchSessionPublicView & {
    hostPath: string;
    /** Raw host secret — returned once at create only. */
    hostSecret: string;
};
