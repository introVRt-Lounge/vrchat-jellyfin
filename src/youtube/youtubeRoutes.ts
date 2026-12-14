import express from "express";
import { identityFromRequestHeaders } from "../request/accessIdentity";
import { youtubeAcquireEnabled, youtubePasteEnabled } from "./youtubePaste";
import { searchYoutube } from "./youtubeSearch";
import { startYoutubeAcquire } from "./youtubeAcquire";

export function mountYoutubeRoutes(app: express.Express): void {
    app.get("/api/youtube/status", (_req, res) => {
        res.json({
            pasteEnabled: youtubePasteEnabled(),
            acquireEnabled: youtubeAcquireEnabled(),
        });
    });

    app.get("/api/youtube/search", async (req, res) => {
        if (!youtubePasteEnabled()) {
            res.status(503).json({ error: "YouTube paste is off." });
            return;
        }
        const identity = identityFromRequestHeaders({
            get: (n) => req.header(n) || undefined,
        });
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
        if (q.length > 180) {
            res.status(400).json({ error: "Search query too long." });
            return;
        }
        try {
            const results = await searchYoutube(q, 5);
            res.json({ results });
        } catch {
            res.status(502).json({ error: "YouTube search failed. Try again shortly." });
        }
    });

    app.post("/api/youtube/acquire", async (req, res) => {
        if (!youtubeAcquireEnabled()) {
            res.status(503).json({ error: "YouTube acquire is not configured." });
            return;
        }
        const identity = identityFromRequestHeaders({
            get: (n) => req.header(n) || undefined,
        });
        if (!identity) {
            res.status(401).json({
                error: "Could not identify Discord user. Sign in via Discord Access (OIDC claim id required).",
            });
            return;
        }
        const watchUrl = String(req.body?.watchUrl || "").trim();
        try {
            const job = await startYoutubeAcquire(watchUrl);
            res.json({
                ok: true,
                jobId: job.id,
                message: "Queued. Search Listen again after the files land.",
            });
        } catch {
            res.status(502).json({ error: "Could not queue that acquire. Try again later." });
        }
    });

    app.get("/api/youtube/jobs/:jobId", (req, res) => {
        const identity = identityFromRequestHeaders({
            get: (n) => req.header(n) || undefined,
        });
        if (!identity) {
            res.status(401).json({
                error: "Could not identify Discord user. Sign in via Discord Access (OIDC claim id required).",
            });
            return;
        }
        const job = startYoutubeAcquire.jobs.get(String(req.params.jobId || ""));
        if (!job) {
            res.status(404).json({ error: "Job not found." });
            return;
        }
        res.json({
            id: job.id,
            status: job.status,
            title: job.title,
            error: job.status === "failed" ? "Acquire failed." : null,
        });
    });
}
