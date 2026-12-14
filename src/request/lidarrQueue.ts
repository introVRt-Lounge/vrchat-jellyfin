export interface LidarrQueueLike {
    timeleft?: unknown;
    size?: unknown;
    sizeleft?: unknown;
    status?: unknown;
}

export function albumHasAllTracks(statistics: unknown): boolean {
    if (!statistics || typeof statistics !== "object") return false;
    const pct = (statistics as { percentOfTracks?: unknown }).percentOfTracks;
    return typeof pct === "number" && pct >= 100;
}

function formatTimeleft(raw: string): string | null {
    const value = raw.trim();
    if (!value || value === "00:00:00") return null;

    let days = 0;
    let clock = value;
    const daySplit = value.split(".");
    if (daySplit.length === 2 && /^\d+$/.test(daySplit[0]) && daySplit[1].includes(":")) {
        days = parseInt(daySplit[0], 10) || 0;
        clock = daySplit[1];
    }

    const parts = clock.split(":").map((p) => parseInt(p, 10));
    if (parts.some((n) => !Number.isFinite(n))) return `${value} left`;
    let hours = 0;
    let minutes = 0;
    let seconds = 0;
    if (parts.length === 3) {
        [hours, minutes, seconds] = parts;
    } else if (parts.length === 2) {
        [minutes, seconds] = parts;
    } else {
        return `${value} left`;
    }
    hours += days * 24;
    if (hours > 0) return `${hours}h ${minutes}m left`;
    if (minutes > 0) return `${minutes}m left`;
    if (seconds > 0) return `${seconds}s left`;
    return null;
}

export function queueEtaLabel(row: LidarrQueueLike | null | undefined): string {
    if (!row) return "queued";
    if (typeof row.timeleft === "string") {
        const formatted = formatTimeleft(row.timeleft);
        if (formatted) return formatted;
    }
    const size = typeof row.size === "number" ? row.size : Number(row.size);
    const sizeleft = typeof row.sizeleft === "number" ? row.sizeleft : Number(row.sizeleft);
    if (Number.isFinite(size) && size > 0 && Number.isFinite(sizeleft) && sizeleft >= 0) {
        const pct = Math.max(0, Math.min(100, Math.round(100 * (1 - sizeleft / size))));
        return `${pct}% downloaded`;
    }
    if (typeof row.status === "string" && row.status.trim()) return row.status.trim();
    return "queued";
}
