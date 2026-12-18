import { randomBytes } from "crypto";
import { mkdir, readFile, writeFile } from "fs/promises";
import path from "path";
import { sameSubtitleStreamIndex } from "./fanoutSubtitles";
import type { FanoutPublishResult } from "./publish";

export type FanoutJobStatus =
    | "queued"
    | "baking"
    | "playable"
    | "publishing"
    | "ready"
    | "failed";

export interface FanoutJobRecord {
    jobId: string;
    itemId: string;
    mediaSourceId?: string;
    /** Jellyfin subtitle stream index to burn in; omit/undefined = none. */
    subtitleStreamIndex?: number;
    status: FanoutJobStatus;
    createdAt: string;
    updatedAt: string;
    error?: string;
    result?: FanoutPublishResult;
}

export interface FanoutRunnerHooks {
    /** First public playlist URL — mint UI can stop waiting here. */
    markPlayable: (result: FanoutPublishResult) => Promise<void>;
}

type FanoutRunner = (
    job: FanoutJobRecord,
    hooks: FanoutRunnerHooks,
) => Promise<FanoutPublishResult>;

const jobs = new Map<string, FanoutJobRecord>();
let storePath: string | null = null;
let runner: FanoutRunner | null = null;

function stamp(): string {
    const d = new Date();
    const pad = (n: number, w = 2) => String(n).padStart(w, "0");
    return (
        `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}` +
        `T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`
    );
}

function newJobId(): string {
    return `${stamp()}-${randomBytes(4).toString("hex")}`;
}

async function persist(): Promise<void> {
    if (!storePath) return;
    const payload = JSON.stringify([...jobs.values()], null, 0);
    await mkdir(path.dirname(storePath), { recursive: true });
    await writeFile(storePath, payload, "utf8");
}

export function configureFanoutJobs(opts: {
    storePath?: string;
    runner: FanoutRunner;
}): void {
    storePath = opts.storePath || null;
    runner = opts.runner;
}

export async function loadFanoutJobs(): Promise<void> {
    if (!storePath) return;
    try {
        const raw = await readFile(storePath, "utf8");
        const rows = JSON.parse(raw) as FanoutJobRecord[];
        if (!Array.isArray(rows)) return;
        for (const row of rows) {
            if (!row?.jobId) continue;
            if (
                row.status === "queued" ||
                row.status === "baking" ||
                row.status === "publishing"
            ) {
                // playable jobs already have a URL — leave them; in-flight bake cannot resume.
                row.status = "failed";
                row.error = row.error || "Server restarted during fan-out";
                row.updatedAt = new Date().toISOString();
            }
            jobs.set(row.jobId, row);
        }
        await persist();
        console.log(`FanoutJobs loaded ${jobs.size} job(s) from disk`);
    } catch (err: any) {
        if (err?.code !== "ENOENT") {
            console.warn("FanoutJobs load failed:", err);
        }
    }
}

export function getFanoutJob(jobId: string): FanoutJobRecord | undefined {
    return jobs.get(jobId);
}

function sameMediaSource(
    a: string | undefined,
    b: string | undefined,
): boolean {
    const left = (a || "").trim();
    const right = (b || "").trim();
    return left === right;
}

/**
 * Reuse a playable/ready fan-out for the same item (+ mediaSource + subtitle)
 * instead of kicking another dffmpeg bake. Prefer ready, then newest playable.
 */
export function findReusableFanoutJob(opts: {
    itemId: string;
    mediaSourceId?: string;
    subtitleStreamIndex?: number;
}): FanoutJobRecord | null {
    const itemId = (opts.itemId || "").trim();
    if (!itemId) return null;
    let best: FanoutJobRecord | null = null;
    const rank = (status: FanoutJobStatus): number =>
        status === "ready" ? 3 : status === "playable" ? 2 : 0;
    for (const job of jobs.values()) {
        if (job.itemId !== itemId) continue;
        if (!sameMediaSource(job.mediaSourceId, opts.mediaSourceId)) continue;
        if (
            !sameSubtitleStreamIndex(
                job.subtitleStreamIndex,
                opts.subtitleStreamIndex,
            )
        ) {
            continue;
        }
        if (!job.result?.playlistUrl) continue;
        if (rank(job.status) === 0) continue;
        if (!best) {
            best = job;
            continue;
        }
        const br = rank(best.status);
        const jr = rank(job.status);
        if (jr > br || (jr === br && job.updatedAt > best.updatedAt)) {
            best = job;
        }
    }
    return best;
}

export function createFanoutJob(opts: {
    itemId: string;
    mediaSourceId?: string;
    subtitleStreamIndex?: number;
}): FanoutJobRecord {
    const now = new Date().toISOString();
    const job: FanoutJobRecord = {
        jobId: newJobId(),
        itemId: opts.itemId,
        mediaSourceId: opts.mediaSourceId,
        subtitleStreamIndex: opts.subtitleStreamIndex,
        status: "queued",
        createdAt: now,
        updatedAt: now,
    };
    jobs.set(job.jobId, job);
    void persist();
    return job;
}

async function updateJob(
    jobId: string,
    patch: Partial<FanoutJobRecord>,
): Promise<FanoutJobRecord | undefined> {
    const cur = jobs.get(jobId);
    if (!cur) return undefined;
    const next = {
        ...cur,
        ...patch,
        updatedAt: new Date().toISOString(),
    };
    jobs.set(jobId, next);
    await persist();
    return next;
}

/**
 * Kick the bake+publish pipeline without holding the HTTP request.
 */
export function startFanoutJob(jobId: string): void {
    if (!runner) {
        void updateJob(jobId, {
            status: "failed",
            error: "Fan-out runner not configured",
        });
        return;
    }
    const job = jobs.get(jobId);
    if (!job) return;

    void (async () => {
        try {
            await updateJob(jobId, { status: "baking", error: undefined });
            const result = await runner!(job, {
                markPlayable: async (partial) => {
                    const cur = jobs.get(jobId);
                    if (!cur || cur.status === "ready" || cur.status === "failed") {
                        return;
                    }
                    await updateJob(jobId, {
                        status: "playable",
                        result: partial,
                        error: undefined,
                    });
                },
            });
            await updateJob(jobId, { status: "ready", result, error: undefined });
            console.log(`OCI HLS fan-out ready job=${jobId} ${result.playlistUrl}`);
        } catch (err) {
            const message =
                err instanceof Error ? err.message : "Failed to publish HLS fan-out";
            console.error(`OCI HLS fan-out failed job=${jobId}:`, err);
            await updateJob(jobId, { status: "failed", error: message });
        }
    })();
}

export function fanoutJobPublicView(job: FanoutJobRecord) {
    return {
        jobId: job.jobId,
        itemId: job.itemId,
        mediaSourceId: job.mediaSourceId,
        subtitleStreamIndex: job.subtitleStreamIndex,
        status: job.status,
        createdAt: job.createdAt,
        updatedAt: job.updatedAt,
        error: job.error,
        ...(job.result || {}),
        statusUrl: `/i/fanout/${job.jobId}`,
    };
}
