export function jellyfinErrorSummary(error: unknown): string {
    if (!error || typeof error !== "object") {
        return String(error);
    }
    const candidate = error as {
        message?: string;
        status?: number;
        response?: { status?: number };
        code?: string;
    };
    const status = candidate.response?.status ?? candidate.status;
    const parts = [
        candidate.message || "Jellyfin request failed",
        status ? `status=${status}` : "",
        candidate.code ? `code=${candidate.code}` : "",
    ].filter(Boolean);
    return parts.join(" ");
}

export function logJellyfinError(label: string, error: unknown): void {
    console.error(label, jellyfinErrorSummary(error));
}
