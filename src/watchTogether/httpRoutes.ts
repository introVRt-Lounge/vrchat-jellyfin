import type { Express, Request, Response } from "express";
import { resolveSiteProfileFromHeaders } from "../webserver/siteProfile";
import WatchTogetherManager from "./sessionManager";
import { allowsExtendedTtl, resolveTtlMs } from "../jellyfin/proxy/streamTtl";
import { accessTokenFromRequest, decodeAccessJwtPayload } from "../request/accessIdentity";
import ProxyManager from "../jellyfin/proxy/proxyManager";
import { SubtitleMethod } from "../jellyfin/proxy/proxy";
import { parseSubtitleStreamIndex } from "../oci/fanoutSubtitles";

export type WatchTogetherRouteDeps = {
    requireJellyfin: (req: Request, res: Response, next: () => void) => void;
    getItemTitle: (itemId: string) => Promise<string>;
    /** When OCI fan-out is available, start or reuse a job. */
    startFanout?: (opts: {
        itemId: string;
        mediaSourceId?: string;
        subtitleStreamIndex?: number;
    }) => { jobId: string; playlistUrl?: string | null; reused?: boolean } | null;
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
            const site = resolveSiteProfileFromHeaders(req.headers);
            if (!site.features.playTogether) {
                res.status(404).json({ error: "Not available on this host" });
                return;
            }
            const {
                itemId,
                ttlHours,
                mediaSourceId,
                title: titleIn,
                subtitleStreamIndex: subtitleRaw,
            } = req.body || {};
            if (!itemId || typeof itemId !== "string") {
                res.status(400).json({ error: "itemId required" });
                return;
            }
            const subtitleStreamIndex = parseSubtitleStreamIndex(subtitleRaw);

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

            const mediaSourceIdClean =
                typeof mediaSourceId === "string" && mediaSourceId.trim()
                    ? mediaSourceId.trim()
                    : undefined;

            const fanout = deps.startFanout?.({
                itemId,
                mediaSourceId: mediaSourceIdClean,
                subtitleStreamIndex,
            });

            if (fanout?.jobId) {
                mediaKind = "fanout";
                fanoutJobId = fanout.jobId;
                mediaUrl =
                    fanout.playlistUrl ||
                    deps.getFanoutPlaylistUrl?.(fanout.jobId) ||
                    null;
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
                const proxyOpts: {
                    mediaSourceId?: string;
                    subtitleStreamIndex?: number;
                    subtitleMethod?: SubtitleMethod;
                } = {};
                if (mediaSourceIdClean) proxyOpts.mediaSourceId = mediaSourceIdClean;
                if (subtitleStreamIndex !== undefined) {
                    proxyOpts.subtitleStreamIndex = subtitleStreamIndex;
                    proxyOpts.subtitleMethod = SubtitleMethod.Encode;
                }
                const proxy = ProxyManager.createProxy(
                    itemId,
                    Object.keys(proxyOpts).length ? proxyOpts : undefined,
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

    // Host secret is enough; do not require Jellyfin (revoke must work during auth blips).
    app.post("/api/watch-together/:id/revoke", async (req, res) => {
        const session = WatchTogetherManager.getSession(req.params.id);
        if (!session) {
            res.status(404).json(WatchTogetherManager.gonePayload());
            return;
        }
        const bodySecret =
            typeof req.body?.hostSecret === "string" ? req.body.hostSecret : undefined;
        const cookieSecret = readCookie(req, hostCookieName(session.id));
        const hostSecret = bodySecret || cookieSecret;
        const isHost = WatchTogetherManager.verifyHostSecret(session, hostSecret);

        if (!isHost) {
            // Access creator may revoke only when both sides have a Discord id and they match.
            const jwt = accessTokenFromRequest(req);
            if (!jwt) {
                res.status(403).json({ error: "Host secret required" });
                return;
            }
            const payload = decodeAccessJwtPayload(jwt || "");
            const discordId =
                typeof payload?.discord_id === "string"
                    ? payload.discord_id
                    : typeof (payload as { sub?: string })?.sub === "string"
                      ? (payload as { sub: string }).sub
                      : undefined;
            if (
                !session.createdByDiscordId ||
                !discordId ||
                session.createdByDiscordId !== discordId
            ) {
                res.status(403).json({ error: "Host secret or session creator required" });
                return;
            }
        }

        const ociPrefix = session.ociPrefix;
        WatchTogetherManager.revoke(session.id);
        if (session.streamId) {
            ProxyManager.deleteProxy(session.streamId);
        }
        if (ociPrefix) {
            try {
                const { buildOciHlsPublishConfig } = await import("../oci/config");
                const { createOciS3Client, deletePrefix } = await import("../oci/s3Upload");
                const cfg = buildOciHlsPublishConfig();
                if (cfg.enabled) {
                    const s3 = createOciS3Client(cfg);
                    const n = await deletePrefix(s3, cfg, ociPrefix);
                    console.log(
                        `Watch Together revoked fan-out prefix=${ociPrefix} deleted=${n}`,
                    );
                }
            } catch (err) {
                console.error("Watch Together OCI delete on revoke failed:", err);
            }
        }
        res.json({ ok: true });
    });
}

/** Bind fan-out playlist onto a preparing session (called from fan-out playable/ready hooks). */
export function bindFanoutPlaylistToSessions(
    fanoutJobId: string,
    playlistUrl: string,
    ociPrefix?: string,
) {
    for (const session of WatchTogetherManager.sessions.values()) {
        if (session.fanoutJobId === fanoutJobId && !session.revokedAt) {
            WatchTogetherManager.setMediaUrl(session.id, playlistUrl, "fanout", ociPrefix);
        }
    }
}

export { HOST_COOKIE as WATCH_TOGETHER_HOST_COOKIE };
