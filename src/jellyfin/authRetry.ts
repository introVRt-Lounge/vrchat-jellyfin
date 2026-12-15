import type { AxiosInstance, AxiosRequestConfig } from "axios";

type RetryConfig = AxiosRequestConfig & { _jellyfinAuthRetry?: boolean };

export function isUnauthorizedError(error: unknown): boolean {
    if (!error || typeof error !== "object") return false;
    const candidate = error as {
        status?: number;
        response?: { status?: number };
    };
    return candidate.status === 401 || candidate.response?.status === 401;
}

export async function withJellyfinAuthRetry<T>(
    run: () => Promise<T>,
    reauthenticate: () => Promise<boolean>,
): Promise<T> {
    try {
        return await run();
    } catch (error) {
        if (!isUnauthorizedError(error)) throw error;
        const recovered = await reauthenticate();
        if (!recovered) throw error;
        return await run();
    }
}

export function attachAxiosAuthRetry(
    axiosInstance: AxiosInstance,
    reauthenticate: () => Promise<boolean>,
    getAuthorizationHeader: () => string = () => "",
): void {
    let refresh: Promise<boolean> | null = null;
    const reauthOnce = () => {
        if (!refresh) {
            refresh = reauthenticate().finally(() => {
                refresh = null;
            });
        }
        return refresh;
    };

    const stampAuth = (config: RetryConfig) => {
        const header = getAuthorizationHeader();
        if (!header) return;
        config.headers = config.headers || {};
        (config.headers as Record<string, string>).Authorization = header;
        (config.headers as Record<string, string>)["X-Emby-Authorization"] = header;
    };

    axiosInstance.interceptors.request.use((config) => {
        stampAuth(config as RetryConfig);
        return config;
    });

    axiosInstance.interceptors.response.use(
        (response) => response,
        async (error) => {
            const config = error?.config as RetryConfig | undefined;
            const url = String(config?.url || "");
            if (
                !config ||
                config._jellyfinAuthRetry ||
                !isUnauthorizedError(error) ||
                /AuthenticateByName/i.test(url)
            ) {
                return Promise.reject(error);
            }
            config._jellyfinAuthRetry = true;
            const recovered = await reauthOnce();
            if (!recovered) return Promise.reject(error);
            stampAuth(config);
            return axiosInstance.request(config);
        },
    );
}
