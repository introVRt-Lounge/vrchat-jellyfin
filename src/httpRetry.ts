const RETRYABLE = new Set([502, 503, 504]);

export function isRetryableStatus(status: number): boolean {
    return RETRYABLE.has(status);
}

export type FetchLike = (
    input: string,
    init?: RequestInit,
) => Promise<{
    ok: boolean;
    status: number;
    json: () => Promise<unknown>;
}>;

export type RetryOptions = {
    attempts?: number;
    delayMs?: number;
    fetchImpl?: FetchLike;
    init?: RequestInit;
};

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function httpError(status: number): Error {
    return new Error(`HTTP ${status}`);
}

/**
 * Catalog GETs sit behind requireJellyfin, which returns 503 until auth
 * finishes. A single failed fetch used to paint a permanent Listen error.
 * Retry 502/503/504 and network errors for the same window the server
 * spends authenticating to Jellyfin.
 */
export async function fetchJsonWithRetry<T = unknown>(
    url: string,
    options: RetryOptions = {},
): Promise<T> {
    const attempts = options.attempts ?? 100;
    const delayMs = options.delayMs ?? 1500;
    const fetchImpl = options.fetchImpl ?? (globalThis.fetch as FetchLike);
    let lastError: Error = new Error("request failed");

    for (let i = 0; i < attempts; i += 1) {
        try {
            const response = await fetchImpl(url, options.init);
            if (response.ok) {
                return (await response.json()) as T;
            }
            lastError = httpError(response.status);
            if (!isRetryableStatus(response.status)) {
                throw lastError;
            }
        } catch (err) {
            if (
                err instanceof Error &&
                /^HTTP \d+$/.test(err.message) &&
                !isRetryableStatus(Number(err.message.slice(5)))
            ) {
                throw err;
            }
            lastError = err instanceof Error ? err : new Error(String(err));
        }
        if (i < attempts - 1) {
            await sleep(delayMs);
        }
    }

    throw lastError;
}
