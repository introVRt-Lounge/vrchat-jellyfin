/**
 * Map fan-out job status (+ whether mediaUrl is bound) into a pie-chart friendly
 * prepare progress for the Watch Together player / mint UI.
 *
 * Sequence (progressive fan-out):
 *   queued → baking → playable (EVENT HLS, guests may join) → ready (VOD + ENDLIST)
 */
export type PrepareStage =
    | "queued"
    | "baking"
    | "playable"
    | "ready"
    | "failed"
    | "idle";

export type WatchPrepareProgress = {
    stage: PrepareStage;
    /** 0–100 for the pie fill. */
    percent: number;
    label: string;
    /** True once guests can open the join URL and play. */
    joinReady: boolean;
    error?: string;
};

const STAGE_META: Record<
    Exclude<PrepareStage, "failed" | "idle">,
    { percent: number; label: string; joinReady: boolean }
> = {
    queued: { percent: 8, label: "Queued for bake…", joinReady: false },
    baking: { percent: 40, label: "Encoding seekable HLS…", joinReady: false },
    playable: {
        percent: 78,
        label: "Playable — finishing encode…",
        joinReady: true,
    },
    ready: { percent: 100, label: "Ready", joinReady: true },
};

export function prepareProgressFromFanout(input: {
    fanoutStatus?: string | null;
    mediaUrl?: string | null;
    error?: string | null;
}): WatchPrepareProgress {
    const status = String(input.fanoutStatus || "").toLowerCase();
    const hasMedia = Boolean(input.mediaUrl);
    const err =
        typeof input.error === "string" && input.error.trim()
            ? input.error.trim()
            : undefined;

    if (status === "failed") {
        return {
            stage: "failed",
            percent: 0,
            label: err || "Bake failed",
            joinReady: false,
            error: err || "Bake failed",
        };
    }

    if (status === "ready" || (hasMedia && status === "")) {
        return { stage: "ready", ...STAGE_META.ready };
    }

    if (status === "playable" || (hasMedia && (status === "baking" || status === "publishing"))) {
        // Bound media while encode continues — guests may join.
        return {
            stage: "playable",
            percent: hasMedia ? STAGE_META.playable.percent : STAGE_META.baking.percent,
            label: hasMedia
                ? STAGE_META.playable.label
                : STAGE_META.baking.label,
            joinReady: hasMedia,
        };
    }

    if (status === "publishing") {
        return {
            stage: "baking",
            percent: 60,
            label: "Publishing segments…",
            joinReady: hasMedia,
        };
    }

    if (status === "baking") {
        return { stage: "baking", ...STAGE_META.baking, joinReady: hasMedia };
    }

    if (status === "queued") {
        return { stage: "queued", ...STAGE_META.queued };
    }

    if (hasMedia) {
        return { stage: "ready", ...STAGE_META.ready };
    }

    return {
        stage: "idle",
        percent: 4,
        label: "Starting…",
        joinReady: false,
    };
}
