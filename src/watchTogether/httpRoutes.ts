import type { Express, Request, Response } from "express";
import WatchTogetherManager from "./sessionManager";
import { allowsExtendedTtl, resolveTtlMs } from "../jellyfin/proxy/streamTtl";
import { accessTokenFromRequest, decodeAccessJwtPayload } from "../request/accessIdentity";
import ProxyManager from "../jellyfin/proxy/proxyManager";

export type WatchTogetherRouteDeps = {
    requireJellyfin: (req: Request, res: Response, next: () => void) => void;
    getItemTitle: (itemId: string) => Promise<string>;
    /** When OCI fan-out is available, start a job and return its id. */
    startFanout?: (opts: {
        itemId: string;
        mediaSourceId?: string;
    }) => { jobId: string } | null;
    /** Optional: look up fan-out playlist for binding. */
    getFanoutPlaylistUrl?: (jobId: string) => string | null;
};

const HOST_COOKIE = "wt_host";

function hostCookieName(sessionId: string): string {
    return `${HOST_COOKIE}_${sessionId}`;
}

function readCookie(req: Request, name: string): string | undefined {
    const header = req.header("cookie") || req.header("Cookie") || "";
    for (const part of header.split(";")) {
        const idx = part.indexOf("=");
        if (idx < 0) continue;
        const key = part.slice(0, idx).trim();
        if (key !== name) continue;
        const raw = part.slice(idx + 1).trim();
        try {
            return decodeURIComponent(raw);
        } catch {
            return raw;
        }
    }
    return undefined;
}

function setHostCookie(res: Response, sessionId: string, hostSecret: string, ttlMs: number) {
    const maxAge = Math.floor(Math.min(ttlMs, 7 * 24 * 60 * 60 * 1000) / 1000);
    const value = encodeURIComponent(hostSecret);
    res.append(
        "Set-Cookie",
        `${hostCookieName(sessionId)}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`,
    );
}

export function registerWatchTogetherRoutes(app: Express, deps: WatchTogetherRouteDeps) {
    app.post("/api/watch-together", deps.requireJellyfin, async (req, res) => {
        try {
            const { itemId, ttlHours, mediaSourceId, title: titleIn } = req.body || {};
            if (!itemId || typeof itemId !== "string") {
                res.status(400).json({ error: "itemId required" });
                return;
            }

            const jwt = accessTokenFromRequest(req);
            const payload = decodeAccessJwtPayload(jwt || "");
            const allowExtended = allowsExtendedTtl(payload);
            const wanted = resolveTtlMs(ttlHours, { allowExtended: true });
            if (wanted.extended && !allowExtended) {
                res.status(403).json({
                    error: "Longer Watch Together sessions require an admin Discord role.",
                });
                return;
            }

            const title =
                (typeof titleIn === "string" && titleIn.trim()) ||
                (await deps.getItemTitle(itemId).catch(() => itemId));

            let mediaKind: "fanout" | "proxy" = "proxy";
            let mediaUrl: string | null = null;
            let fanoutJobId: string | undefined;
            let streamId: string | null = null;

            const fanout = deps.startFanout?.({
                itemId,
                mediaSourceId:
                    typeof mediaSourceId === "string" && mediaSourceId.trim()
                        ? mediaSourceId.trim()
                        : undefined,
            });

            if (fanout?.jobId) {
                mediaKind = "fanout";
                fanoutJobId = fanout.jobId;
                const existing = deps.getFanoutPlaylistUrl?.(fanout.jobId) || null;
                mediaUrl = existing;
            } else {
                // Fallback: progressive /v (not seekable — spike A). Prefer fan-out in prod.
                const allowProxy =
                    process.env.WATCH_TOGETHER_ALLOW_PROXY === "1" ||
                    process.env.NODE_ENV === "test";
                if (!allowProxy) {
                    res.status(503).json({
                        error: "Watch Together requires OCI HLS fan-out on this host (seekable media).",
                    });
                    return;
                }
                const proxy = ProxyManager.createProxy(
                    itemId,
                    typeof mediaSourceId === "string" && mediaSourceId.trim()
                        ? { mediaSourceId: mediaSourceId.trim() }
                        : undefined,
                    wanted.ttlMs,
                );
                streamId = proxy.id;
                mediaUrl = `/v/${proxy.id}`;
                mediaKind = "proxy";
            }

            const discordId =
                typeof payload?.discord_id === "string"
                    ? payload.discord_id
                    : typeof (payload as { sub?: string })?.sub === "string"
                      ? (payload as { sub: string }).sub
                      : undefined;

            const { session, hostSecret } = WatchTogetherManager.createSession({
                itemId,
                title,
                ttlMs: wanted.ttlMs,
                mediaKind,
                mediaUrl,
                streamId,
                fanoutJobId,
                createdByDiscordId: discordId,
            });

            setHostCookie(res, session.id, hostSecret, wanted.ttlMs);
            res.status(201).json(WatchTogetherManager.hostCreateView(session, hostSecret));
        } catch (err) {
            console.error("Watch Together create failed:", err);
            res.status(500).json({ error: "Failed to create Watch Together session" });
        }
    });

    function sendPublicSession(req: Request, res: Response) {
        const session = WatchTogetherManager.getSession(req.params.id || req.params.sessionId);
        if (!session) {
            res.status(404).json(WatchTogetherManager.gonePayload());
            return;
        }
        const view = WatchTogetherManager.publicView(session);
        if (view.status === "revoked" || view.status === "expired") {
            res.status(410).json(WatchTogetherManager.gonePayload());
            return;
        }
        res.setHeader("Referrer-Policy", "no-referrer");
        res.setHeader("Cache-Control", "no-store");
        res.json(view);
    }

    // Access-gated alias (host UI). Guests must use /w/:id/session (Bypass path).
    app.get("/api/watch-together/:id", sendPublicSession);
    // Public bootstrap under /w/* so Cloudflare Access Bypass covers page + JSON.
    app.get("/w/:sessionId/session", sendPublicSession);

    app.post("/api/watch-together/:id/revoke", deps.requireJellyfin, (req, res) => {
        const session = WatchTogetherManager.getSession(req.params.id);
        if (!session) {
            res.status(404).json(WatchTogetherManager.gonePayload());
            return;
        }
        const bodySecret =
            typeof req.body?.hostSecret === "string" ? req.body.hostSecret : undefined;
        const cookieSecret = readCookie(req, hostCookieName(session.id));
        const hostSecret = bodySecret || cookieSecret;
        const accessOk = Boolean(accessTokenFromRequest(req));
        if (!WatchTogetherManager.verifyHostSecret(session, hostSecret) && !accessOk) {
            res.status(403).json({ error: "Host secret or Access session required" });
            return;
        }
        // Access alone may revoke only if Discord id matches creator when present
        if (!WatchTogetherManager.verifyHostSecret(session, hostSecret) && accessOk) {
            const jwt = accessTokenFromRequest(req);
            const payload = decodeAccessJwtPayload(jwt || "");
            const discordId =
                typeof payload?.discord_id === "string"
                    ? payload.discord_id
                    : typeof (payload as { sub?: string })?.sub === "string"
                      ? (payload as { sub: string }).sub
                      : undefined;
            if (
                session.createdByDiscordId &&
                discordId &&
                session.createdByDiscordId !== discordId
            ) {
                res.status(403).json({ error: "Not the session creator" });
                return;
            }
        }

        WatchTogetherManager.revoke(session.id);
        if (session.streamId) {
            ProxyManager.deleteProxy(session.streamId);
        }
        res.json({ ok: true });
    });
}

/** Bind fan-out playlist onto a preparing session (called from fan-out playable/ready hooks). */
export function bindFanoutPlaylistToSessions(fanoutJobId: string, playlistUrl: string) {
    for (const session of WatchTogetherManager.sessions.values()) {
        if (session.fanoutJobId === fanoutJobId && !session.revokedAt) {
            WatchTogetherManager.setMediaUrl(session.id, playlistUrl, "fanout");
        }
    }
}

export { HOST_COOKIE as WATCH_TOGETHER_HOST_COOKIE };
