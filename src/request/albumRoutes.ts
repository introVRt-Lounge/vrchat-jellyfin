import express from "express";
import { identityFromRequest } from "./accessIdentity";
import { AlbumRequestStore } from "./albumRequestStore";
import { LidarrClient } from "./lidarrClient";
import fetch from "node-fetch";

function publicLookupHit(hit: {
    foreignAlbumId: string;
    title: string;
    artist: string | null;
    year: number | null;
    coverUrl: string | null;
    alreadyAvailable: boolean;
}) {
    return {
        foreignAlbumId: hit.foreignAlbumId,
        title: hit.title,
        artist: hit.artist,
        year: hit.year,
        coverUrl: hit.coverUrl
            ? `/api/album-requests/cover/${encodeURIComponent(hit.foreignAlbumId)}`
            : null,
        alreadyAvailable: hit.alreadyAvailable,
    };
}

export function mountAlbumRequestRoutes(
    app: express.Express,
    opts: {
        enabled: boolean;
        lidarr: LidarrClient | null;
        store: AlbumRequestStore | null;
    },
): void {
    app.get("/api/album-requests/status", (_req, res) => {
        res.json({ enabled: opts.enabled });
    });

    app.get("/api/album-requests/cover/:foreignAlbumId", async (req, res) => {
        if (!opts.enabled || !opts.lidarr) {
            res.status(404).end();
            return;
        }
        const foreignAlbumId = String(req.params.foreignAlbumId || "").trim();
        if (!foreignAlbumId) {
            res.status(400).end();
            return;
        }
        try {
            const coverUrl = await opts.lidarr.coverUrlFor(foreignAlbumId);
            if (!coverUrl) {
                res.status(404).end();
                return;
            }
            const img = await fetch(coverUrl, {
                headers: { "User-Agent": "vrchat-jellyfin-album-request/1.0" },
            });
            if (!img.ok) {
                res.status(404).end();
                return;
            }
            const contentType = img.headers.get("content-type") || "image/jpeg";
            if (!contentType.startsWith("image/")) {
                res.status(404).end();
                return;
            }
            const buf = Buffer.from(await img.arrayBuffer());
            res.setHeader("Content-Type", contentType);
            res.setHeader("Cache-Control", "public, max-age=86400");
            res.send(buf);
        } catch {
            res.status(404).end();
        }
    });

    app.get("/api/album-requests", async (_req, res) => {
        if (!opts.enabled || !opts.store) {
            res.json({ requests: [] });
            return;
        }
        const rows = opts.store.listOpenPublic();
        let queue: Array<{ albumId: number | null; foreignAlbumId: string | null; eta: string }> = [];
        if (opts.lidarr) {
            try {
                queue = await opts.lidarr.queueSnapshot();
            } catch (err) {
                console.error("album request queue snapshot failed");
            }
        }
        const pending = opts.store.listPending();
        res.json({
            requests: rows.map((row) => {
                const full = pending.find((p) => p.id === row.id);
                const match = queue.find(
                    (q) =>
                        (full?.lidarrId && q.albumId === full.lidarrId) ||
                        (full?.foreignAlbumId && q.foreignAlbumId === full.foreignAlbumId),
                );
                return {
                    ...row,
                    eta: row.status === "available" ? "ready" : match?.eta || "queued",
                };
            }),
        });
    });

    app.get("/api/album-requests/lookup", async (req, res) => {
        if (!opts.enabled || !opts.lidarr) {
            res.status(503).json({ error: "Album requests are not configured." });
            return;
        }
        const identity = await identityFromRequest(req);
        if (!identity) {
            res.status(401).json({
                error: "Could not identify Discord user. Sign in via Discord Access (OIDC claim id required).",
            });
            return;
        }

        const q = String(req.query.q || "").trim();
        if (q.length < 2) {
            res.status(400).json({ error: "Search query too short." });
            return;
        }
        if (q.length > 120) {
            res.status(400).json({ error: "Search query too long." });
            return;
        }

        try {
            const hits = await opts.lidarr.lookup(q, 5);
            res.json({ results: hits.map(publicLookupHit) });
        } catch (err) {
            console.error("album request lookup error");
            res.status(502).json({ error: "Lookup failed. Try again shortly." });
        }
    });

    app.post("/api/album-requests", async (req, res) => {
        if (!opts.enabled || !opts.lidarr || !opts.store) {
            res.status(503).json({ error: "Album requests are not configured." });
            return;
        }
        const identity = await identityFromRequest(req);
        if (!identity) {
            res.status(401).json({
                error: "Could not identify Discord user. Sign in via Discord Access (OIDC claim id required).",
            });
            return;
        }

        const foreignAlbumId = String(req.body?.foreignAlbumId || "").trim();
        if (!foreignAlbumId || foreignAlbumId.length > 80) {
            res.status(400).json({ error: "Invalid album selection." });
            return;
        }

        const existingOpen = opts.store.findOpen(foreignAlbumId, identity.discordUserId);
        if (existingOpen) {
            res.json({
                ok: true,
                message:
                    "We already have your request. We'll toast on this page when the album is ready.",
                requestId: existingOpen.id,
                notifyVia: "toast",
            });
            return;
        }

        try {
            const result = await opts.lidarr.requestAlbum(foreignAlbumId);
            if (result.status === "already_available") {
                res.json({
                    ok: true,
                    message: "That album may already be in the library - try searching again shortly.",
                    alreadyAvailable: true,
                });
                return;
            }

            const record = opts.store.add({
                foreignAlbumId,
                title: result.album.title,
                artist: result.album.artist,
                year: result.album.year,
                discordUserId: identity.discordUserId,
                lidarrId: result.album.id || null,
                status: "queued",
            });

            res.json({
                ok: true,
                message:
                    "Got it - we'll toast on this page when the album is ready. Leave Listen open or come back later.",
                requestId: record.id,
                notifyVia: "toast",
            });
        } catch (err) {
            console.error("album request create error");
            res.status(502).json({ error: "Could not queue that request. Try again later." });
        }
    });

    // Client toast ack: clear available after the user was notified in-app.
    app.post("/api/album-requests/:id/ack-ready", async (req, res) => {
        if (!opts.enabled || !opts.store) {
            res.status(503).json({ error: "Album requests are not configured." });
            return;
        }
        const identity = await identityFromRequest(req);
        if (!identity) {
            res.status(401).json({
                error: "Could not identify Discord user. Sign in via Discord Access (OIDC claim id required).",
            });
            return;
        }
        const id = String(req.params.id || "").trim();
        if (!id) {
            res.status(400).json({ error: "Missing request id." });
            return;
        }
        const row = opts.store.getById(id);
        if (!row) {
            res.status(404).json({ error: "Request not found." });
            return;
        }
        if (row.discordUserId !== identity.discordUserId) {
            res.status(403).json({ error: "Not your request." });
            return;
        }
        if (row.status === "notified") {
            res.json({ ok: true, status: "notified" });
            return;
        }
        if (row.status !== "available") {
            res.status(409).json({ error: "Album is not ready yet.", status: row.status });
            return;
        }
        opts.store.markNotified(row.id);
        res.json({ ok: true, status: "notified" });
    });
}
