/**
 * Listen bake ledger: automatic history of what was actually pressed.
 *
 * Reuse already works, but nothing showed that it happened, a finished bake
 * died with the tab, and an expired link looked identical to a failed one.
 * Rekordbox and Serato both solved this with History: automatic, unnamed, and
 * the thing you reach for when a set went well. Naming (#147) becomes a label
 * on an entry here rather than a separate store.
 *
 * A bake key names the order that was *requested*. Silent tracks are dropped
 * during the encode, so the entry records the manifest that was actually
 * pressed alongside the request - otherwise the history lies about itself.
 */

import { mkdir, readFile, writeFile } from "fs/promises";
import path from "path";
import { stripCrossfadeBakeKey } from "./crossfade";
import { parseCartBakeKey } from "./listenCart";
import { parseGenreMixBakeKey, parseMixBakeKey } from "./listenMix";
import { stripVisualBakeKey } from "./visualBake";
import type { AudioJobRecord, AudioJobTrack } from "./audioJobs";

export type LedgerStatus = "live" | "expired" | "revoked" | "failed";

export type LedgerTrack = {
    itemId: string;
    name: string | null;
    artist: string | null;
};

export type LedgerEntry = {
    id: string;
    /** Operator-given name: "sleep", "afterparty", "last Friday". */
    name?: string | null;
    bakeKey: string;
    kind: "cart" | "album-radio" | "genre-radio" | "album" | "track";
    label: string;
    /** The order that was asked for. */
    requested: LedgerTrack[];
    /** The order that actually reached the tape. */
    recorded: LedgerTrack[];
    skipped: LedgerTrack[];
    visualize: boolean;
    crossfadeMs: number;
    proxyId: string | null;
    recordedAt: string;
    expiresAt: string | null;
    status: LedgerStatus;
    error?: string;
};

/** Enough history to answer "what did I play on Friday" without unbounded growth. */
export const LEDGER_MAX_ENTRIES = 200;

export const SET_NAME_MAX = 60;

/** A name is what turns a pressing into a set you keep; blank clears it. */
export function normalizeSetName(value: unknown): string | null {
    const name = typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
    if (!name) return null;
    return name.slice(0, SET_NAME_MAX);
}

export function isNamedSet(entry: LedgerEntry): boolean {
    return typeof entry.name === "string" && entry.name.trim().length > 0;
}

/**
 * Pruning keeps the newest unnamed tapes, and keeps every named set.
 * Naming a set is the act of saying "keep this", so history rolling over must
 * never quietly discard one.
 */
export function pruneEntries(entries: LedgerEntry[], max = LEDGER_MAX_ENTRIES): LedgerEntry[] {
    const byNewest = entries
        .slice()
        .sort((a, b) => new Date(b.recordedAt).getTime() - new Date(a.recordedAt).getTime());
    const kept: LedgerEntry[] = [];
    let unnamed = 0;
    for (const entry of byNewest) {
        if (isNamedSet(entry)) {
            kept.push(entry);
            continue;
        }
        if (unnamed >= max) continue;
        unnamed += 1;
        kept.push(entry);
    }
    return kept;
}

export function ledgerStorePath(): string {
    const configured = (process.env.LISTEN_LEDGER_PATH || "").trim();
    if (configured) return configured;
    const store = process.env.PROXY_STORE_PATH || "./data/proxies.json";
    return path.join(path.dirname(store), "listen-ledger.json");
}

function trackRow(track: AudioJobTrack): LedgerTrack {
    return { itemId: track.itemId, name: track.name, artist: track.artist };
}

/** What kind of bake a key describes, for a row a person can read. */
export function describeBakeKey(bakeKey: string): { kind: LedgerEntry["kind"] } {
    if (parseCartBakeKey(bakeKey)) return { kind: "cart" };
    if (parseMixBakeKey(bakeKey)) return { kind: "album-radio" };
    if (parseGenreMixBakeKey(bakeKey)) return { kind: "genre-radio" };
    return { kind: "album" };
}

const KIND_LABEL: Record<LedgerEntry["kind"], string> = {
    cart: "Mix cart",
    "album-radio": "Instant Mix",
    "genre-radio": "Genre mix",
    album: "Album",
    track: "Track",
};

export function entryLabel(kind: LedgerEntry["kind"], tracks: LedgerTrack[]): string {
    const first = tracks[0];
    const name = first ? `${first.artist ? `${first.artist} - ` : ""}${first.name || "Untitled"}` : "";
    const rest = tracks.length - 1;
    const tail = rest > 0 ? ` +${rest}` : "";
    const base = KIND_LABEL[kind];
    return name ? `${base}: ${name}${tail}` : base;
}

/** Build a history row from a finished job. */
export function ledgerEntryFromJob(job: AudioJobRecord): LedgerEntry {
    const visual = stripVisualBakeKey(job.albumId);
    const fade = stripCrossfadeBakeKey(visual.bakeKey);
    const rows = job.tracks || [];
    const requested = rows.map(trackRow);
    const skipped = rows.filter((track) => track.stage === "skipped").map(trackRow);
    const skippedIds = new Set(skipped.map((track) => track.itemId));
    const recorded = requested.filter((track) => !skippedIds.has(track.itemId));
    const kind =
        rows.length === 1 && describeBakeKey(fade.bakeKey).kind === "album"
            ? "track"
            : describeBakeKey(fade.bakeKey).kind;
    return {
        id: job.jobId,
        bakeKey: job.albumId,
        kind,
        label: entryLabel(kind, requested),
        requested,
        recorded,
        skipped,
        visualize: visual.visualize,
        crossfadeMs: fade.crossfadeMs,
        proxyId: job.result?.proxyId ?? null,
        recordedAt: job.updatedAt || job.createdAt,
        expiresAt: job.result?.expiresAt ?? null,
        status: job.status === "failed" ? "failed" : "live",
        error: job.status === "failed" ? job.error : undefined,
    };
}

/**
 * An entry outlives its capability: once the link dies the row stays and
 * explains itself, rather than leaving a bare 404.
 */
export function entryStatusAt(entry: LedgerEntry, now: Date = new Date()): LedgerStatus {
    if (entry.status === "revoked" || entry.status === "failed") return entry.status;
    if (!entry.proxyId) return "failed";
    if (!entry.expiresAt) return "live";
    const expiry = new Date(entry.expiresAt).getTime();
    if (!Number.isFinite(expiry)) return "live";
    return expiry <= now.getTime() ? "expired" : "live";
}

export function withDerivedStatus(entries: LedgerEntry[], now: Date = new Date()): LedgerEntry[] {
    return entries.map((entry) => ({ ...entry, status: entryStatusAt(entry, now) }));
}

/** Newest first, capped. */
export function recentEntries(entries: LedgerEntry[], limit = 20): LedgerEntry[] {
    return entries
        .slice()
        .sort((a, b) => new Date(b.recordedAt).getTime() - new Date(a.recordedAt).getTime())
        .slice(0, Math.max(1, limit));
}

const entries = new Map<string, LedgerEntry>();
let loaded = false;

async function persist(): Promise<void> {
    const storePath = ledgerStorePath();
    const rows = pruneEntries([...entries.values()], LEDGER_MAX_ENTRIES);
    entries.clear();
    for (const row of rows) entries.set(row.id, row);
    await mkdir(path.dirname(storePath), { recursive: true });
    await writeFile(storePath, JSON.stringify(rows, null, 0), "utf8");
}

/**
 * Rows written before the record-a-tape rename carry `pressed` / `pressedAt`.
 *
 * The rename changed the type and the API but not the JSON already on disk, so
 * every stored row arrived missing `recorded` - and the shelf read
 * `tape.recorded.length`, which threw during render and blanked the whole
 * Listen page. Renaming a persisted field is a migration, not a rename.
 */
export function migrateLedgerEntry(raw: unknown): LedgerEntry | null {
    if (!raw || typeof raw !== "object") return null;
    const row = raw as Record<string, unknown>;
    if (typeof row.id !== "string" || !row.id) return null;
    const list = (value: unknown): LedgerTrack[] =>
        Array.isArray(value) ? (value as LedgerTrack[]) : [];
    // Drop the legacy keys rather than spreading them through: persist() writes
    // this object straight back, so keeping them would re-save the old shape
    // forever and the migration would never actually finish.
    const { pressed, pressedAt, ...rest } = row;
    void pressed;
    void pressedAt;
    return {
        ...(rest as unknown as LedgerEntry),
        requested: list(row.requested),
        recorded: list(row.recorded ?? row.pressed),
        skipped: list(row.skipped),
        recordedAt:
            (typeof row.recordedAt === "string" && row.recordedAt) ||
            (typeof row.pressedAt === "string" && row.pressedAt) ||
            new Date(0).toISOString(),
    };
}

export async function loadLedger(): Promise<void> {
    loaded = true;
    try {
        const raw = await readFile(ledgerStorePath(), "utf8");
        const rows = JSON.parse(raw) as unknown[];
        if (!Array.isArray(rows)) return;
        let migrated = 0;
        for (const stored of rows) {
            const row = migrateLedgerEntry(stored);
            if (!row) continue;
            const legacy = stored as Record<string, unknown>;
            if (legacy.pressed !== undefined || legacy.pressedAt !== undefined) migrated += 1;
            entries.set(row.id, row);
        }
        if (migrated) {
            // Write the new shape back so the next read needs no translation.
            await persist().catch(() => undefined);
            console.log(`Listen ledger migrated ${migrated} pre-rename row(s)`);
        }
        console.log(`Listen ledger loaded ${entries.size} pressing(s) from disk`);
    } catch (err: unknown) {
        const code =
            err && typeof err === "object" && "code" in err ? (err as { code?: string }).code : "";
        if (code !== "ENOENT") console.warn("Listen ledger load failed:", err);
    }
}

export async function recordTape(job: AudioJobRecord): Promise<LedgerEntry> {
    const entry = ledgerEntryFromJob(job);
    entries.set(entry.id, entry);
    await persist().catch((err) => console.warn("Listen ledger write failed:", err));
    return entry;
}

export async function markRevoked(proxyId: string): Promise<void> {
    let touched = false;
    for (const entry of entries.values()) {
        if (entry.proxyId !== proxyId) continue;
        entry.status = "revoked";
        touched = true;
    }
    if (touched) await persist().catch((err) => console.warn("Listen ledger write failed:", err));
}

export function listTapes(
    limit = 20,
    now: Date = new Date(),
    opts: { namedOnly?: boolean } = {},
): LedgerEntry[] {
    const rows = [...entries.values()].filter((entry) => !opts.namedOnly || isNamedSet(entry));
    return withDerivedStatus(recentEntries(rows, limit), now);
}

/** Name a pressing, or clear the name to let it age out of history again. */
export async function nameTape(id: string, name: unknown): Promise<LedgerEntry | null> {
    const entry = entries.get(id);
    if (!entry) return null;
    entry.name = normalizeSetName(name);
    await persist().catch((err) => console.warn("Listen ledger write failed:", err));
    return entry;
}

/** The live pressing for a bake key, if the ledger knows one. */
export function findTapeByKey(bakeKey: string, now: Date = new Date()): LedgerEntry | null {
    const matches = withDerivedStatus(
        recentEntries([...entries.values()], LEDGER_MAX_ENTRIES),
        now,
    ).filter((entry) => entry.bakeKey === bakeKey && entry.status === "live");
    return matches[0] || null;
}

export function ledgerLoaded(): boolean {
    return loaded;
}
