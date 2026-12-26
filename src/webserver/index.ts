// src/webserver/index.ts

import express from "express";
import http from "http";
import ProxyManager from "../jellyfin/proxy/proxyManager";
import { client } from "../jellyfin";
import { logJellyfinError } from "../jellyfin/safeLog";
import { ProxyOptions, SubtitleMethod } from "../jellyfin/proxy/proxy";
import { imageCacheControl, imageEtag, isAllowedImageType, sanitizeImageQuery } from "../jellyfin/imageUrl";
import { buildUiConfigForRequest } from "./uiConfig";
import { resolveSiteProfileFromHeaders } from "./siteProfile";
import { initAlbumRequests, initMovieRequests } from "../request";
import { mountYoutubeRoutes } from "../youtube/youtubeRoutes";
import { accessTokenFromRequest, decodeAccessJwtPayload } from "../request/accessIdentity";
import {
    allowsExtendedTtl,
    resolveTtlMs,
} from "../jellyfin/proxy/streamTtl";
import path from "path";
import { buildOciHlsPublishConfig } from "../oci/config";
import { publishItemHlsFanout, type FanoutPublishResult } from "../oci/publish";
import { publishItemHlsFanoutProgressive } from "../oci/progressivePublish";
import {
    configureFanoutJobs,
    createFanoutJob,
    fanoutJobPublicView,
    findReusableFanoutJob,
    getFanoutJob,
    loadFanoutJobs,
    startFanoutJob,
} from "../oci/fanoutJobs";
import {
    fanoutBakeUsesJellyfinEncode,
    parseSubtitleStreamIndex,
} from "../oci/fanoutSubtitles";
import {
    audioJobPublicView,
    configureAudioJobs,
    createAudioJob,
    getAudioJob,
    loadAudioJobs,
    startAudioJob,
} from "../audio/audioJobs";
import { runAlbumBakeJob, audioBakeDir, deleteBakedFile } from "../audio/albumStream";
import {
    genreMixBakeKey,
    mixBakeKey,
    normalizeGenreName,
    normalizeMixCount,
    normalizeMixSeed,
} from "../audio/listenMix";
import { cartBakeKey, normalizeCartQueries, normalizeCartTrackIds } from "../audio/listenCart";
import {
    resolveCartQueries,
    resolveCartText,
    type CartTrackSearch,
} from "../audio/listenCartResolve";
import { buildAlbumListenMix, buildGenreListenMix } from "../audio/listenMixBuild";
import { bakedAudioFilePath, isBakedAudioProxy, isSafeBakedPath } from "../audio/bakedStream";
import { allowedBakeRoots } from "../audio/bakeDir";
import { sweepBakeDir } from "../audio/bakeSweep";
import {
    indexState,
    indexedGenres,
    searchTracksPage,
} from "../audio/trackIndex";
import {
    indexProgress,
    rebuildTrackIndex,
    startTrackIndexRebuild,
    type LibraryTrackPager,
} from "../audio/trackIndexBuild";
import { PREVIEW_BITRATE, previewBudgetBytes, previewStartTicks, previewWindow } from "../audio/trackPreview";
import { ffmpegBinary } from "../audio/albumBake";
import { spawn } from "child_process";
import { Readable } from "stream";

import { parseAlbumListQuery } from "../jellyfin/albumListQuery";
import { composeBakeKey, findReusableBake } from "../audio/bakeReuse";
import {
    findTapeByKey,
    listTapes,
    loadLedger,
    markRevoked,
    nameTape,
    recordTape,
} from "../audio/listenLedger";
import { visualBakerConfigured, wantVisualBake, withVisualBakeKey } from "../audio/visualBake";
import {
    crossfadeSecondsFromRequest,
    defaultCrossfadeSeconds,
    withCrossfadeBakeKey,
} from "../audio/crossfade";
import { wantBeatmatch, withBeatmatchBakeKey } from "../audio/beatmatch";
import { wantContinuousMix } from "../audio/djStructure";
import { djAnalyzerConfigured } from "../audio/djAnalyze";
import { gridStoreStats, readPrewarmState, writePrewarmState } from "../audio/djGridStore";
import { prewarmLibraryGrids } from "../audio/djPrewarm";
import { wantKeepOrder } from "../audio/djSetOrder";
import { existsSync } from "fs";
import WatchTogetherManager from "../watchTogether/sessionManager";
import WatchTogetherStore from "../watchTogether/sessionStore";
import { registerWatchTogetherRoutes, bindFanoutPlaylistToSessions } from "../watchTogether/httpRoutes";
import { attachWatchTogetherWs } from "../watchTogether/wsServer";
// SPA deep-link routes below mirror client/App.tsx.
/** The index's one link to Jellyfin, kept narrow so the builder stays testable. */
const indexPager: LibraryTrackPager = (libraryId, onPage) =>
    client.pageLibraryTracksForIndex(libraryId, onPage);

const app = express();

let jellyfinReady = false;
let authLoopRunning = false;

client.setAuthListener((ready) => {
    jellyfinReady = ready;
    if (!ready) void authenticateWithRetry();
});

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.use("/assets", express.static("dist/client"));

function requireJellyfin(req: express.Request, res: express.Response, next: express.NextFunction) {
    if (!jellyfinReady) {
        res.status(503).json({ error: "Jellyfin authentication not ready; retry shortly." });
        return;
    }
    next();
}

/** Discord / Slack / etc. unfurl crawlers (no JS). Keep in sync with Access Bypass on /share + /og.png. */
function isLinkPreviewBot(userAgent: string | undefined): boolean {
    return /Discordbot|Slackbot|Twitterbot|LinkedInBot|facebookexternalhit|Applebot|Embedly/i.test(
        userAgent || "",
    );
}

// Public Open Graph image (Access Bypass path — Discordbot must fetch without login).
app.get("/og.png", (_req, res) => {
    res.type("png");
    res.setHeader("Cache-Control", "public, max-age=3600");
    res.sendFile("og.png", { root: "dist/client" });
});

app.get("/favicon.ico", (_req, res) => {
    res.setHeader("Cache-Control", "public, max-age=86400");
    res.sendFile("favicon.ico", { root: "dist/client" });
});

app.get("/icon-192.png", (_req, res) => {
    res.type("png");
    res.setHeader("Cache-Control", "public, max-age=86400");
    res.sendFile("icon-192.png", { root: "dist/client" });
});

app.get("/icon-512.png", (_req, res) => {
    res.type("png");
    res.setHeader("Cache-Control", "public, max-age=86400");
    res.sendFile("icon-512.png", { root: "dist/client" });
});

// Public announce card for Discord link previews (Access Bypass).
// Lounge-branded share card only on Lounge hosts — friendplay uses the SPA shell.
app.get("/share", (req, res) => {
    const site = resolveSiteProfileFromHeaders(req.headers);
    res.setHeader("Cache-Control", "public, max-age=300");
    if (site.id !== "lounge") {
        res.sendFile("index.html", { root: "dist/client" });
        return;
    }
    res.sendFile("share.html", { root: "dist/client" });
});

// SPA shell. Preview bots get the share card so OG tags are server-rendered without the React tree.
app.get("/", (req, res) => {
    const site = resolveSiteProfileFromHeaders(req.headers);
    if (site.id === "lounge" && isLinkPreviewBot(req.get("user-agent"))) {
        res.setHeader("Cache-Control", "public, max-age=300");
        res.sendFile("share.html", { root: "dist/client" });
        return;
    }
    res.sendFile("index.html", { root: "dist/client" });
});

app.get("/healthz", (_req, res) => {
    res.json({ ok: true, jellyfinReady });
});

function requireSiteFeature(
    feature: keyof import("./siteProfile").SiteFeatures,
): express.RequestHandler {
    return (req, res, next) => {
        const site = resolveSiteProfileFromHeaders(req.headers);
        if (!site.features[feature]) {
            res.status(404).json({ error: "Not available on this host" });
            return;
        }
        next();
    };
}

// Public UI config (brand, features, Discord IDs). No secrets — safe for the browser.
app.get("/config", (req, res) => {
    res.json(buildUiConfigForRequest(req));
});

const movieRequestRuntime = initMovieRequests(app);
const albumRequestRuntime = initAlbumRequests(app);
mountYoutubeRoutes(app);

// Legacy endpoint - keep for backward compatibility
app.get("/i", requireJellyfin, async (req, res) => {
    const items = await client.getPlayableMedia();
    res.json(items);
});

// New modern UI endpoints
app.get("/libraries", requireJellyfin, async (req, res) => {
    try {
        const libraries = await client.getLibraries();
        res.json(libraries);
    } catch (error) {
        logJellyfinError("Error fetching libraries:", error);
        res.status(500).json({ error: "Failed to fetch libraries" });
    }
});

app.get("/libraries/:libraryId/items", requireJellyfin, async (req, res) => {
    try {
        const { libraryId } = req.params;
        const { search, limit = "50", offset = "0" } = req.query;
        const items = await client.getLibraryItems(
            libraryId,
            search as string,
            parseInt(limit as string),
            parseInt(offset as string),
        );
        res.json(items);
    } catch (error) {
        logJellyfinError("Error fetching library items:", error);
        res.status(500).json({ error: "Failed to fetch library items" });
    }
});

app.get("/tvshows/:showId/seasons", requireJellyfin, async (req, res) => {
    try {
        const { showId } = req.params;
        const seasons = await client.getTVShowSeasons(showId);
        res.json(seasons);
    } catch (error) {
        logJellyfinError("Error fetching TV show seasons:", error);
        res.status(500).json({ error: "Failed to fetch seasons" });
    }
});

app.get("/seasons/:seasonId/episodes", requireJellyfin, async (req, res) => {
    try {
        const { seasonId } = req.params;
        const episodes = await client.getSeasonEpisodes(seasonId);
        res.json(episodes);
    } catch (error) {
        logJellyfinError("Error fetching season episodes:", error);
        res.status(500).json({ error: "Failed to fetch episodes" });
    }
});

app.get("/music/:libraryId/albums", requireJellyfin, async (req, res) => {
    try {
        const { libraryId } = req.params;
        const parsed = parseAlbumListQuery(req.query);
        const albums = await client.getMusicAlbums(libraryId, {
            searchTerm: parsed.mode === "search" ? parsed.q : undefined,
            limit: parsed.limit,
        });
        res.json(albums);
    } catch (error) {
        logJellyfinError("Error fetching music albums:", error);
        res.status(500).json({ error: "Failed to fetch albums" });
    }
});

/**
 * Mix building runs off the local index, not Jellyfin.
 *
 * Measured before this existed: "love" took 8.6s and "a" took 7.0s against
 * Jellyfin, and those are the prefixes you pass through on the way to a word.
 * Local FTS5 answers in milliseconds, which is what makes typing usable.
 */
app.get("/music/:libraryId/search", requireJellyfin, (req, res) => {
    const { libraryId } = req.params;
    const state = indexState(libraryId);
    if (state.status !== "ready" && state.trackCount === 0) {
        // Nothing to search yet - start building and say so rather than 500.
        startTrackIndexRebuild(libraryId, indexPager);
        res.json({
            tracks: [],
            index: { ...state, building: true, scanned: indexProgress(libraryId)?.scanned ?? 0 },
        });
        return;
    }
    const sortParam = typeof req.query.sort === "string" ? req.query.sort : "";
    const page = searchTracksPage({
        libraryId,
        q: typeof req.query.q === "string" ? req.query.q : undefined,
        genre: typeof req.query.genre === "string" && req.query.genre ? req.query.genre : undefined,
        limit: Number(req.query.limit) || 60,
        sort: sortParam === "recent" || sortParam === "played" ? sortParam : "relevance",
    });
    res.json({
        tracks: page.tracks,
        total: page.total,
        index: { ...state, building: Boolean(indexProgress(libraryId)?.running) },
    });
});

/** Genres with track counts, so the facet can be ordered by usefulness. */
app.get("/music/:libraryId/index/genres", requireJellyfin, (req, res) => {
    res.json({ genres: indexedGenres(req.params.libraryId) });
});

app.get("/music/:libraryId/index", requireJellyfin, (req, res) => {
    const progress = indexProgress(req.params.libraryId);
    res.json({
        ...indexState(req.params.libraryId),
        building: Boolean(progress?.running),
        scanned: progress?.scanned ?? 0,
        error: progress?.error,
    });
});

app.post("/music/:libraryId/index", requireJellyfin, (req, res) => {
    const progress = startTrackIndexRebuild(req.params.libraryId, indexPager);
    res.status(202).json({ ...indexState(req.params.libraryId), building: true, scanned: progress.scanned });
});

/**
 * Audition snippet, cut from the Wadsworth point rather than 0:00 - an intro
 * tells you nothing about whether a track belongs in a set.
 */
app.get("/tracks/:trackId/preview", requireJellyfin, async (req, res) => {
    try {
        const audio = await client.getAudioTrack(req.params.trackId);
        if (!audio) {
            res.status(404).json({ error: "Track not found" });
            return;
        }
        const window = previewWindow(audio.track.runtimeTicks);

        // No ffmpeg here on purpose: the bundled static binary cannot resolve
        // the Jellyfin hostname through Docker's embedded DNS, and a byte-offset
        // seek into a static file has no container header. Jellyfin seeks and
        // transcodes, and hands back an MP3 the browser can play as-is.
        const upstream = await fetch(
            client.buildAudioPreviewUrl(req.params.trackId, previewStartTicks(window), PREVIEW_BITRATE),
        );
        if (!upstream.ok || !upstream.body) {
            res.status(502).json({ error: "Could not read that track" });
            return;
        }

        res.setHeader("Content-Type", "audio/mpeg");
        res.setHeader("Cache-Control", "private, max-age=300");
        res.setHeader("X-Preview-Start", String(window.startSeconds));

        // Take only the snippet, then hang up - that is what stops the transcode.
        const budget = previewBudgetBytes(window, PREVIEW_BITRATE);
        const reader = upstream.body.getReader();
        let sent = 0;
        let aborted = false;
        req.on("close", () => {
            aborted = true;
            void reader.cancel().catch(() => undefined);
        });
        while (sent < budget && !aborted) {
            const { done, value } = await reader.read();
            if (done || !value) break;
            sent += value.length;
            if (!res.write(Buffer.from(value))) {
                await new Promise<void>((resolve) => res.once("drain", resolve));
            }
        }
        if (!aborted) void reader.cancel().catch(() => undefined);
        res.end();
    } catch (error) {
        logJellyfinError("Error building track preview:", error);
        if (!res.headersSent) res.status(500).json({ error: "Preview failed" });
    }
});

// Track search feeds the mix cart: pick single tracks, not whole albums.
app.get("/music/:libraryId/tracks", requireJellyfin, async (req, res) => {
    try {
        const parsed = parseAlbumListQuery(req.query);
        if (parsed.mode !== "search") {
            res.json({ tracks: [] });
            return;
        }
        const tracks = await client.searchMusicTracks(req.params.libraryId, parsed.q, parsed.limit);
        res.json({ tracks });
    } catch (error) {
        logJellyfinError("Error searching music tracks:", error);
        res.status(500).json({ error: "Failed to search tracks" });
    }
});

app.get("/music/:libraryId/genres", requireJellyfin, async (req, res) => {
    try {
        const genres = await client.listMusicGenres(req.params.libraryId);
        res.json({ genres });
    } catch (error) {
        logJellyfinError("Error fetching music genres:", error);
        res.status(500).json({ error: "Failed to fetch genres" });
    }
});

app.get("/music/:libraryId/genres/:genre/mix", requireJellyfin, async (req, res) => {
    try {
        const genre = normalizeGenreName(decodeURIComponent(req.params.genre));
        if (!genre) {
            res.status(400).json({ error: "Genre required" });
            return;
        }
        const seed = mixRequestSeed(req.query.seed);
        const count = normalizeMixCount(req.query.count);
        const mix = await buildGenreListenMix(req.params.libraryId, genre, { seed, count });
        res.json({ libraryId: req.params.libraryId, ...mix });
    } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to build genre mix";
        const status = /No local tracks|Genre required/.test(message) ? 404 : 500;
        if (status === 500) logJellyfinError("Error building genre listen mix:", error);
        res.status(status).json({ error: message });
    }
});

/** Libraries with a pre-warm in flight, mapped to the function that stops it. */
const runningPrewarms = new Map<string, () => void>();

/**
 * Analyse a whole library ahead of time so DJ bakes start rendering at once.
 * One pass per library at a time; asking again while one runs reports it
 * rather than starting a second.
 */
app.get("/music/:libraryId/dj-prewarm", requireJellyfin, (req, res) => {
    const libraryId = req.params.libraryId;
    const state = readPrewarmState(libraryId) || {
        status: "idle",
        done: 0,
        total: 0,
        failed: 0,
        updatedAt: null,
    };
    res.json({
        ...state,
        libraryId,
        running: runningPrewarms.has(libraryId),
        ...gridStoreStats(),
    });
});

app.post("/music/:libraryId/dj-prewarm", requireJellyfin, async (req, res) => {
    const libraryId = req.params.libraryId;
    if (!djAnalyzerConfigured()) {
        res.status(503).json({ error: "DJ analyser is not configured" });
        return;
    }
    if (runningPrewarms.has(libraryId)) {
        res.status(409).json({ error: "A pre-warm is already running for this library", libraryId });
        return;
    }
    const limit = Number(req.body?.limit) > 0 ? Number(req.body.limit) : undefined;
    let stop = false;
    runningPrewarms.set(libraryId, () => {
        stop = true;
    });
    // Answer immediately: a library takes hours, far past any proxy timeout.
    res.status(202).json({ libraryId, status: "running" });
    try {
        // Refresh the index first. The pass stamps each grid with the runtime
        // the index holds, while a bake looks grids up by the runtime Jellyfin
        // reports; if those disagree the two keep re-analysing and overwriting
        // each other's row, and the track is never actually cached.
        await rebuildTrackIndex(libraryId, indexPager).catch((err) => {
            console.warn(`Could not refresh the index before pre-warming ${libraryId}:`, err);
        });
        const result = await prewarmLibraryGrids(libraryId, { limit, shouldStop: () => stop });
        console.log(
            `DJ pre-warm finished for ${libraryId}: ${result.analysed} analysed, ` +
                `${result.alreadyStored} already stored, ${result.failed} failed`,
        );
    } catch (err) {
        console.error(`DJ pre-warm failed for ${libraryId}:`, err);
        try {
            writePrewarmState(libraryId, { status: "failed" });
        } catch (stateErr) {
            // The response went out long ago, so an error here has nowhere to
            // go but an unhandled rejection, which would end the process.
            console.error(`Could not record the pre-warm failure:`, stateErr);
        }
    } finally {
        runningPrewarms.delete(libraryId);
    }
});

app.delete("/music/:libraryId/dj-prewarm", requireJellyfin, (req, res) => {
    const stopper = runningPrewarms.get(req.params.libraryId);
    if (!stopper) {
        res.status(404).json({ error: "No pre-warm is running for this library" });
        return;
    }
    stopper();
    res.json({ libraryId: req.params.libraryId, status: "stopping" });
});

app.post("/music/:libraryId/genres/:genre/mix", requireJellyfin, async (req, res) => {
    const genre = normalizeGenreName(decodeURIComponent(req.params.genre));
    if (!genre) {
        res.status(400).json({ error: "Genre required" });
        return;
    }
    const ttlMs = readBakeTtl(req, res);
    if (ttlMs == null) return;
    const seed = normalizeMixSeed(req.body?.seed);
    if (!seed) {
        res.status(400).json({ error: "Mix seed required" });
        return;
    }
    const count = normalizeMixCount(req.body?.count);
    reuseOrStartBake(
        res,
        genreMixBakeKey(req.params.libraryId, genre, seed, count),
        ttlMs,
        "Genre Mix",
        wantVisualBake(req.body?.visualize),
        crossfadeSecondsFromRequest(req.body?.crossfade),
        wantBeatmatch(req.body?.beatmatch),
        wantContinuousMix(req.body?.continuous),
        wantKeepOrder(req.body?.reorder),
    );
});

app.get("/albums/jobs/:jobId", requireJellyfin, (req, res) => {
    const job = getAudioJob(req.params.jobId);
    if (!job) {
        res.status(404).json({ error: "Album bake job not found" });
        return;
    }
    res.json(audioJobPublicView(job));
});

app.get("/albums/:albumId", requireJellyfin, async (req, res) => {
    try {
        const details = await client.getAlbumDetails(req.params.albumId);
        if (!details) {
            return res.status(404).json({ error: "Album not found" });
        }
        res.json(details);
    } catch (error) {
        logJellyfinError("Error fetching album details:", error);
        res.status(500).json({ error: "Failed to fetch album" });
    }
});

function readBakeTtl(req: express.Request, res: express.Response): number | null {
    const { ttlHours } = req.body || {};
    const jwt = accessTokenFromRequest(req);
    const payload = decodeAccessJwtPayload(jwt || "");
    const allowExtended = allowsExtendedTtl(payload);
    const wanted = resolveTtlMs(ttlHours, { allowExtended: true });
    if (wanted.extended && !allowExtended) {
        res.status(403).json({
            error: "Longer stream URLs require an admin Discord role.",
            defaultHours: Math.round(ProxyManager.PROXY_TIMEOUT / (60 * 60 * 1000)),
        });
        return null;
    }
    return wanted.ttlMs;
}

function reuseOrStartBake(
    res: express.Response,
    bakeKey: string,
    ttlMs: number,
    label: string,
    visualize = false,
    crossfadeSeconds = 0,
    beatmatch = false,
    continuous = false,
    keepOrder = false,
) {
    if (visualize && !visualBakerConfigured()) {
        res.status(503).json({ error: "Visualization baker is not configured" });
        return;
    }
    if ((beatmatch || continuous) && !djAnalyzerConfigured()) {
        res.status(503).json({
            error: "DJ analyser is not configured, so tempo matching is unavailable.",
        });
        return;
    }
    bakeKey = composeBakeKey(bakeKey, { visualize, crossfadeSeconds, beatmatch, continuous, keepOrder });
    const reused = findReusableBake(ProxyManager.getProxies(), bakeKey);
    if (reused) {
        res.json({
            jobId: `reuse-${reused.id}`,
            albumId: bakeKey,
            status: "ready",
            proxyId: reused.id,
            expiresAt: reused.expiresAt(ProxyManager.PROXY_TIMEOUT).toISOString(),
            statusUrl: `/v/${reused.id}`,
            reused: true,
        });
        return;
    }
    const job = createAudioJob({ albumId: bakeKey, ttlMs });
    console.log(`${label} bake accepted job=${job.jobId} key=${bakeKey}`);
    startAudioJob(job.jobId);
    res.status(202).json(audioJobPublicView(job));
}

app.post("/albums/:albumId/stream", requireJellyfin, async (req, res) => {
    const albumId = req.params.albumId;
    const ttlMs = readBakeTtl(req, res);
    if (ttlMs == null) return;

    const details = await client.getAlbumDetails(albumId);
    if (!details) {
        res.status(404).json({ error: "Album not found" });
        return;
    }
    if (!details.tracks.length) {
        res.status(400).json({ error: "Album has no tracks to bake" });
        return;
    }

    reuseOrStartBake(
        res,
        albumId,
        ttlMs,
        "Album",
        wantVisualBake(req.body?.visualize),
        crossfadeSecondsFromRequest(req.body?.crossfade),
        wantBeatmatch(req.body?.beatmatch),
        wantContinuousMix(req.body?.continuous),
        wantKeepOrder(req.body?.reorder),
    );
});

function mixRequestSeed(value: unknown): string {
    return normalizeMixSeed(value) || `mix${Date.now().toString(36)}`;
}

app.get("/albums/:albumId/mix", requireJellyfin, async (req, res) => {
    try {
        const seed = mixRequestSeed(req.query.seed);
        const count = normalizeMixCount(req.query.count);
        const mix = await buildAlbumListenMix(req.params.albumId, { seed, count });
        res.json({ albumId: req.params.albumId, ...mix });
    } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to build mix";
        const status = message === "Album not found" ? 404 : 500;
        if (status === 500) logJellyfinError("Error building listen mix:", error);
        res.status(status).json({ error: message });
    }
});

app.post("/albums/:albumId/mix", requireJellyfin, async (req, res) => {
    const albumId = req.params.albumId;
    const ttlMs = readBakeTtl(req, res);
    if (ttlMs == null) return;
    const details = await client.getAlbumDetails(albumId);
    if (!details) {
        res.status(404).json({ error: "Album not found" });
        return;
    }
    const seed = normalizeMixSeed(req.body?.seed);
    if (!seed) {
        res.status(400).json({ error: "Mix seed required" });
        return;
    }
    const count = normalizeMixCount(req.body?.count);
    reuseOrStartBake(
        res,
        mixBakeKey(albumId, seed, count),
        ttlMs,
        "Instant Mix",
        wantVisualBake(req.body?.visualize),
        crossfadeSecondsFromRequest(req.body?.crossfade),
        wantBeatmatch(req.body?.beatmatch),
        wantContinuousMix(req.body?.continuous),
        wantKeepOrder(req.body?.reorder),
    );
});

const cartTrackSearch: CartTrackSearch = (libraryId, searchTerm, limit) =>
    client.searchMusicTracks(libraryId, searchTerm, limit);

/**
 * Mix cart API (also the agent surface — see docs/listen-mix-cart.md):
 *   POST /listen/cart/resolve  written tracklist -> ordered track ids
 *   GET  /listen/cart/tracks   ids -> ordered rows (rehydrate a shared cart)
 *   POST /listen/cart/stream   ids -> one baked capability URL
 */
app.post("/listen/cart/resolve", requireJellyfin, async (req, res) => {
    try {
        const libraryId =
            typeof req.body?.libraryId === "string" && req.body.libraryId.trim()
                ? req.body.libraryId.trim()
                : undefined;
        const queries = normalizeCartQueries(req.body?.queries);
        const search = { search: cartTrackSearch, libraryId };
        const resolved = queries.length
            ? await resolveCartQueries(queries, search)
            : await resolveCartText(req.body?.text, search);
        if (!resolved.tracks.length && !resolved.unmatched.length) {
            res.status(400).json({ error: "Paste a tracklist or post queries to resolve" });
            return;
        }
        res.json(resolved);
    } catch (error) {
        logJellyfinError("Error resolving mix cart tracklist:", error);
        res.status(500).json({ error: "Failed to resolve this tracklist" });
    }
});

app.get("/listen/cart/tracks", requireJellyfin, async (req, res) => {
    try {
        const raw = typeof req.query.ids === "string" ? req.query.ids : "";
        const trackIds = normalizeCartTrackIds(raw.split(","));
        if (!trackIds.length) {
            res.status(400).json({ error: "Track ids required" });
            return;
        }
        const tracks = await client.getAudioTracksByIds(trackIds);
        res.json({ tracks });
    } catch (error) {
        logJellyfinError("Error loading mix cart tracks:", error);
        res.status(500).json({ error: "Failed to load these tracks" });
    }
});

/**
 * "Already pressed?" - answered before the review screen, so a cart whose exact
 * order and render profile already exists offers that link instead of implying
 * a fresh encode is coming.
 */
app.get("/listen/cart/reuse", requireJellyfin, (req, res) => {
    const raw = typeof req.query.ids === "string" ? req.query.ids : "";
    const trackIds = normalizeCartTrackIds(raw.split(","));
    if (!trackIds.length) {
        res.status(400).json({ error: "Track ids required" });
        return;
    }
    const bakeKey = composeBakeKey(cartBakeKey(trackIds), {
        visualize: wantVisualBake(req.query.visualize),
        crossfadeSeconds: crossfadeSecondsFromRequest(req.query.crossfade),
        beatmatch: wantBeatmatch(req.query.beatmatch),
        continuous: wantContinuousMix(req.query.continuous),
        keepOrder: wantKeepOrder(req.query.reorder),
    });
    const reused = findReusableBake(ProxyManager.getProxies(), bakeKey);
    if (!reused) {
        res.json({ reused: false });
        return;
    }
    // Liveness comes from the capability record either way, so the banner and
    // the ledger cannot disagree; the ledger only adds what it remembers.
    const remembered = findTapeByKey(bakeKey);
    res.json({
        reused: true,
        proxyId: reused.id,
        recordedAt: reused.createdAt.toISOString(),
        expiresAt: reused.expiresAt(ProxyManager.PROXY_TIMEOUT).toISOString(),
        label: remembered?.label ?? null,
        skipped: remembered?.skipped ?? [],
    });
});

/** Automatic history. Entries outlive their capability so a dead link can explain itself. */
app.get("/listen/ledger/recent", (req, res) => {
    const limit = Number(req.query.limit);
    res.json({
        tapes: listTapes(
            Number.isFinite(limit) ? Math.min(50, Math.max(1, limit)) : 20,
            new Date(),
            { namedOnly: req.query.named === "true" },
        ),
    });
});

/**
 * Name a tape to keep it: a named set is exempt from history pruning, and
 * recalling one records the same order through the ordinary bake path.
 */
app.post("/listen/ledger/:id/name", async (req, res) => {
    const entry = await nameTape(req.params.id, req.body?.name);
    if (!entry) {
        res.status(404).json({ error: "That tape is no longer in the ledger" });
        return;
    }
    res.json({ id: entry.id, name: entry.name ?? null });
});

/**
 * Kill a capability early. Deliberately outside `/v/*`: that prefix is
 * Cloudflare Access bypass so VRChat can fetch it, which would make a revoke
 * there callable by anyone holding the link.
 */
app.post("/streams/:id/revoke", (req, res) => {
    const proxy = ProxyManager.getProxy(req.params.id);
    if (!proxy) {
        res.status(404).json({ error: "This link has already gone" });
        return;
    }
    const filePath = bakedAudioFilePath(proxy);
    ProxyManager.deleteProxy(req.params.id);
    // A revoke kills the file wherever the record says it is, legacy
    // directory included; only the sweep is pinned to the configured dir.
    if (filePath && isSafeBakedPath(filePath, allowedBakeRoots())) {
        void deleteBakedFile(filePath);
    }
    void markRevoked(req.params.id);
    console.log(`Listen capability revoked id=${req.params.id}`);
    res.json({ revoked: true });
});

// Hand-picked mix cart: the posted order is the bake order.
app.post("/listen/cart/stream", requireJellyfin, async (req, res) => {
    const ttlMs = readBakeTtl(req, res);
    if (ttlMs == null) return;
    const trackIds = normalizeCartTrackIds(req.body?.trackIds);
    if (!trackIds.length) {
        res.status(400).json({ error: "Add tracks to the mix cart first" });
        return;
    }
    reuseOrStartBake(
        res,
        cartBakeKey(trackIds),
        ttlMs,
        "Mix Cart",
        wantVisualBake(req.body?.visualize),
        crossfadeSecondsFromRequest(req.body?.crossfade),
        wantBeatmatch(req.body?.beatmatch),
        wantContinuousMix(req.body?.continuous),
        wantKeepOrder(req.body?.reorder),
    );
});

app.post("/tracks/:trackId/stream", requireJellyfin, async (req, res) => {
    const trackId = req.params.trackId;
    const ttlMs = readBakeTtl(req, res);
    if (ttlMs == null) return;
    const audio = await client.getAudioTrack(trackId);
    if (!audio) {
        res.status(404).json({ error: "Track not found" });
        return;
    }
    reuseOrStartBake(res, trackId, ttlMs, "Track", wantVisualBake(req.body?.visualize));
});

app.get("/items/:itemId/details", requireJellyfin, async (req, res) => {
    try {
        const { itemId } = req.params;
        const details = await client.getItemDetails(itemId);
        if (!details) {
            return res.status(404).json({ error: "Item not found" });
        }
        res.json(details);
    } catch (error) {
        logJellyfinError("Error fetching item details:", error);
        res.status(500).json({ error: "Failed to fetch item details" });
    }
});

// Mint capability stream URL (behind Cloudflare Access on the UI host).
// Auth lifecycle: token is the capability; after its per-URL TTL there is no refresh —
// operator must re-mint via this endpoint. See docs/capability-urls.md.
app.post("/i/:id", requireSiteFeature("vrchatMint"), requireJellyfin, async (req, res) => {
    const itemId = req.params.id;
    const { subtitleStreamIndex, ttlHours, mediaSourceId } = req.body || {};

    const jwt = accessTokenFromRequest(req);
    const payload = decodeAccessJwtPayload(jwt || "");
    const allowExtended = allowsExtendedTtl(payload);
    const wanted = resolveTtlMs(ttlHours, { allowExtended: true });

    if (wanted.extended && !allowExtended) {
        res.status(403).json({
            error: "Longer stream URLs require an admin Discord role.",
            defaultHours: Math.round(ProxyManager.PROXY_TIMEOUT / (60 * 60 * 1000)),
        });
        return;
    }

    const proxyOptions: ProxyOptions = {};

    if (subtitleStreamIndex != null) {
        proxyOptions.subtitleStreamIndex = subtitleStreamIndex;
        proxyOptions.subtitleMethod = SubtitleMethod.Encode;
    }

    if (typeof mediaSourceId === "string" && mediaSourceId.trim()) {
        proxyOptions.mediaSourceId = mediaSourceId.trim();
    }

    const proxy = ProxyManager.createProxy(itemId, proxyOptions, wanted.ttlMs);
    res.json({
        id: proxy.id,
        expiresAt: proxy.expiresAt(ProxyManager.PROXY_TIMEOUT).toISOString(),
        ttlMs: wanted.ttlMs,
    });
});

/**
 * OCI HLS fan-out: accept quickly, bake+publish in the background.
 * Cloudflare ~100s origin timeout cannot wait for a full-feature encode.
 * Auth lifecycle: object lifetime is the bucket lifecycle (currently ~1 day); no refresh.
 * Poll GET /i/fanout/:jobId for status + playlistUrl.
 */
app.post("/i/:id/fanout", requireSiteFeature("vrchatMint"), requireJellyfin, async (req, res) => {
    const ociCfg = buildOciHlsPublishConfig();
    if (!ociCfg.enabled) {
        res.status(404).json({ error: "OCI HLS fan-out is not enabled on this host." });
        return;
    }

    const itemId = req.params.id;
    const { mediaSourceId: rawMediaSourceId, subtitleStreamIndex: subtitleRaw } =
        req.body || {};
    const mediaSourceId =
        typeof rawMediaSourceId === "string" && rawMediaSourceId.trim()
            ? rawMediaSourceId.trim()
            : undefined;
    const subtitleStreamIndex = parseSubtitleStreamIndex(subtitleRaw);

    const reused = findReusableFanoutJob({
        itemId,
        mediaSourceId,
        subtitleStreamIndex,
    });
    if (reused?.result?.playlistUrl) {
        console.log(
            `OCI HLS fan-out reuse job=${reused.jobId} item=${itemId} status=${reused.status}`,
        );
        res.status(200).json({ ...fanoutJobPublicView(reused), reused: true });
        return;
    }

    const job = createFanoutJob({ itemId, mediaSourceId, subtitleStreamIndex });
    console.log(
        `OCI HLS fan-out accepted job=${job.jobId} item=${itemId} mediaSourceId=${mediaSourceId || "default"} subtitle=${subtitleStreamIndex ?? "none"} maxSeconds=${ociCfg.maxSeconds} bakeMode=${ociCfg.bakeMode}`,
    );
    startFanoutJob(job.jobId);
    res.status(202).json(fanoutJobPublicView(job));
});

/** Poll fan-out bake/publish status (same Access gate as mint UI). */
app.get("/i/fanout/:jobId", requireJellyfin, (req, res) => {
    const job = getFanoutJob(req.params.jobId);
    if (!job) {
        res.status(404).json({ error: "Fan-out job not found" });
        return;
    }
    res.json(fanoutJobPublicView(job));
});

// Proxy Jellyfin artwork. Browser only ever sees /img/... — api_key stays server-side.
app.get("/img/:itemId", requireJellyfin, async (req, res) => {
    const { itemId } = req.params;
    if (!itemId || itemId.includes("..") || itemId.includes("/")) {
        res.status(400).send("Invalid item id");
        return;
    }

    const sanitized = sanitizeImageQuery(req.query as Record<string, unknown>);
    if (!sanitized || !isAllowedImageType(sanitized.imageType)) {
        res.status(400).send("Invalid image type or query");
        return;
    }

    // A tagged URL names its own bytes: Jellyfin changes the tag when the art
    // changes. So a matching If-None-Match can be answered here, without waking
    // Jellyfin or the spinning disk the artwork lives on.
    // Deliberately not set on the response yet: a 404 carrying a validator would
    // let a browser revalidate missing art into a 304 forever.
    const etag = sanitized.tag ? imageEtag(itemId, sanitized) : null;
    if (etag && req.headers["if-none-match"] === etag) {
        res.setHeader("ETag", etag);
        res.setHeader("Cache-Control", imageCacheControl(null, { tagged: true }));
        res.status(304).end();
        return;
    }

    try {
        const response = await client.getItemImage(itemId, sanitized.imageType, {
            tag: sanitized.tag,
            maxWidth: sanitized.maxWidth,
            maxHeight: sanitized.maxHeight,
        });

        if (!response.ok || !response.body) {
            res.status(response.status === 404 ? 404 : 502).send("Image unavailable");
            return;
        }

        const contentType = response.headers.get("content-type");
        if (contentType) res.setHeader("Content-Type", contentType);
        // Only real art gets a validator. Untagged requests get none at all: it
        // would be derived from the URL alone, so new art behind an unchanged
        // URL could never reach a browser holding it.
        if (etag) res.setHeader("ETag", etag);
        res.setHeader(
            "Cache-Control",
            imageCacheControl(response.headers.get("cache-control"), { tagged: Boolean(sanitized.tag) }),
        );

        response.body.pipe(res);
    } catch (err) {
        logJellyfinError("Error in /img/:itemId route:", err);
        res.status(500).send("Internal server error while proxying image");
    }
});

// Endpoint to fetch subtitle streams
app.get("/subtitles/:itemId", requireJellyfin, async (req, res) => {
    const itemId = req.params.itemId;
    try {
        const subtitleStreams = await client.getSubtitleStreams(itemId);
        res.json({ subtitleStreams });
    } catch (error) {
        logJellyfinError("Error fetching subtitle streams:", error);
        res.status(500).json({ error: "Failed to fetch subtitle streams." });
    }
});

// Bare GET for VRChat (no cookies). Capability id in the path is the secret.
// Do not gate on jellyfinReady here: a valid persisted capability must not become
// 503 during auth retry after restart (VRChat needs a stream, not JSON).
app.get("/v/:id", async (req, res) => {
    const proxy = ProxyManager.getProxy(req.params.id);

    if (!proxy) {
        res.status(404).send("Proxy not found or expired. Mint a new URL from the UI.");
        return;
    }

    if (isBakedAudioProxy(proxy)) {
        const filePath = bakedAudioFilePath(proxy);
        // Against every root a bake may live in, not just the configured one:
        // a URL minted before AUDIO_BAKE_DIR moved still points at a real file
        // and must keep serving it (#221).
        if (!filePath || !isSafeBakedPath(filePath, allowedBakeRoots()) || !existsSync(filePath)) {
            res.status(404).send("Album bake not found or expired. Mint a new URL from the UI.");
            return;
        }
        res.setHeader("Content-Type", "video/mp4");
        res.setHeader("Accept-Ranges", "bytes");
        res.sendFile(path.resolve(filePath));
        return;
    }

    if (!jellyfinReady) {
        res.status(503).send("Jellyfin authentication not ready; retry shortly.");
        return;
    }

    const itemId = proxy.itemId;
    const options = proxy.options;

    try {
        const response = await client.getVideoStream(itemId!, options);
        if (!response.ok || !response.body) {
            const errorText = await response.text();
            console.error(`Jellyfin stream fetch failed:`, {
                status: response.status,
                statusText: response.statusText,
                headers: Object.fromEntries(response.headers.entries()),
                bodySnippet: errorText.slice(0, 200),
            });
            res.status(502).send("Failed to fetch video stream from Jellyfin.");
            return;
        }
        for (const [key, value] of response.headers.entries()) {
            if (key.toLowerCase() === "transfer-encoding") continue;
            res.setHeader(key, value);
        }
        response.body.pipe(res);
        console.log(`Piping stream to client with options:`, options);
    } catch (err) {
        logJellyfinError("Error in /v/:id route:", err);
        res.status(500).send("Internal server error while proxying video stream.");
    }
});

async function authenticateWithRetry() {
    if (authLoopRunning) return;
    authLoopRunning = true;
    const maxAttempts = parseInt(process.env.JELLYFIN_AUTH_RETRIES || "30", 10);
    const delayMs = parseInt(process.env.JELLYFIN_AUTH_RETRY_MS || "5000", 10);

    try {
        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
            const success = await client.authenticate();
            if (success) {
                jellyfinReady = true;
                console.log("Jellyfin authentication ready");
                return;
            }
            console.error(
                `Jellyfin auth failed (attempt ${attempt}/${maxAttempts}); retrying in ${delayMs}ms`,
            );
            await new Promise((r) => setTimeout(r, delayMs));
        }
        console.error("Jellyfin authentication exhausted retries; API routes will stay 503");
    } finally {
        authLoopRunning = false;
    }
}

/** Hard refresh / deep link into React Router (must be after all API routes). */
function sendSpaShell(_req: express.Request, res: express.Response) {
    res.sendFile("index.html", { root: "dist/client" });
}

app.get("/library/:libraryId", sendSpaShell);
app.get("/tvshow/:showId", sendSpaShell);
app.get("/season/:seasonId", sendSpaShell);
app.get("/item/:itemId", sendSpaShell);
app.get("/listen", requireSiteFeature("listen"), sendSpaShell);
app.get("/listen/:libraryId", requireSiteFeature("listen"), sendSpaShell);
app.get("/listen/:libraryId/mix", requireSiteFeature("listen"), sendSpaShell);
app.get("/album/:albumId", requireSiteFeature("listen"), sendSpaShell);
app.get("/w/:sessionId", (req, res) => {
    res.setHeader("Referrer-Policy", "no-referrer");
    sendSpaShell(req, res);
});
app.get("/w/:sessionId/host", (req, res) => {
    res.setHeader("Referrer-Policy", "no-referrer");
    sendSpaShell(req, res);
});

registerWatchTogetherRoutes(app, {
    requireJellyfin,
    getItemTitle: async (itemId) => {
        const details = await client.getItemDetails(itemId);
        if (details && typeof details.name === "string" && details.name.trim()) {
            return details.name.trim();
        }
        return itemId;
    },
    startFanout: (opts) => {
        const ociCfg = buildOciHlsPublishConfig();
        if (!ociCfg.enabled) return null;
        const reused = findReusableFanoutJob(opts);
        if (reused?.result?.playlistUrl) {
            console.log(
                `Watch Together reusing fan-out job=${reused.jobId} item=${opts.itemId} status=${reused.status}`,
            );
            return {
                jobId: reused.jobId,
                playlistUrl: reused.result.playlistUrl,
                reused: true,
            };
        }
        const job = createFanoutJob(opts);
        startFanoutJob(job.jobId);
        return { jobId: job.jobId };
    },
    getFanoutPlaylistUrl: (jobId) => {
        const job = getFanoutJob(jobId);
        return job?.result?.playlistUrl || null;
    },
});

ProxyManager.init();
// Nothing can be rendering this early, so any bake no live capability points
// at is dead weight - including files whose capability record was lost (#217).
void sweepBakeDir(
    audioBakeDir(),
    ProxyManager.getProxies()
        .map((proxy) => bakedAudioFilePath(proxy))
        .filter((filePath): filePath is string => filePath != null),
).then((removed) => {
    if (removed.length) {
        console.log(`Swept ${removed.length} stale bake artefact(s) from ${audioBakeDir()}`);
    }
});
WatchTogetherManager.init(WatchTogetherStore.fromEnv());
WatchTogetherManager.setPrepareLookup((fanoutJobId) => {
    if (!fanoutJobId) return null;
    const job = getFanoutJob(fanoutJobId);
    if (!job) return null;
    return { status: job.status, error: job.error };
});

const fanoutStorePath = path.join(
    path.dirname(process.env.PROXY_STORE_PATH || "./data/proxies.json"),
    "fanout-jobs.json",
);
configureFanoutJobs({
    storePath: fanoutStorePath,
    runner: async (job, hooks) => {
        const ociCfg = buildOciHlsPublishConfig();
        // Burn-in: Jellyfin Encode stream as bake input. No burn: static remux.
        const inputUrl = fanoutBakeUsesJellyfinEncode(job.subtitleStreamIndex)
            ? client.buildVideoStreamUrl(job.itemId, {
                  mediaSourceId: job.mediaSourceId,
                  subtitleStreamIndex: job.subtitleStreamIndex,
                  subtitleMethod: SubtitleMethod.Encode,
              })
            : client.buildStaticMediaUrl(job.itemId, job.mediaSourceId);
        console.log(
            `OCI HLS fan-out bake start job=${job.jobId} item=${job.itemId} mediaSourceId=${job.mediaSourceId || "default"} subtitle=${job.subtitleStreamIndex ?? "none"} burnIn=${fanoutBakeUsesJellyfinEncode(job.subtitleStreamIndex)} maxSeconds=${ociCfg.maxSeconds} bakeMode=${ociCfg.bakeMode} encoder=${ociCfg.videoEncoder} headStart=${ociCfg.headStartSegments}`,
        );
        const onPlayable = async (partial: FanoutPublishResult) => {
            await hooks.markPlayable(partial);
            if (partial?.playlistUrl) {
                bindFanoutPlaylistToSessions(job.jobId, partial.playlistUrl, partial.prefix);
            }
        };
        if (ociCfg.bakeMode === "dffmpeg") {
            const result = await publishItemHlsFanoutProgressive({
                inputUrl,
                itemId: job.itemId,
                cfg: ociCfg,
                jobId: job.jobId,
                onPlayable,
            });
            if (result?.playlistUrl) {
                bindFanoutPlaylistToSessions(job.jobId, result.playlistUrl, result.prefix);
            }
            return result;
        }
        const result = await publishItemHlsFanout({
            inputUrl,
            itemId: job.itemId,
            cfg: ociCfg,
            jobId: job.jobId,
        });
        if (result?.playlistUrl) {
            bindFanoutPlaylistToSessions(job.jobId, result.playlistUrl, result.prefix);
        }
        return result;
    },
});
void loadFanoutJobs();

const audioJobStorePath = path.join(
    path.dirname(process.env.PROXY_STORE_PATH || "./data/proxies.json"),
    "audio-jobs.json",
);
configureAudioJobs({
    storePath: audioJobStorePath,
    runner: runAlbumBakeJob,
    recorder: recordTape,
});
void loadLedger();
void loadAudioJobs();

console.log("Starting VRChat Jellyfin server...");

const server = http.createServer(app);
attachWatchTogetherWs(server);
const port = parseInt(process.env.WEBSERVER_PORT || "4000");

server.listen(port, () => {
    console.log(`Webserver listening on port ${port}`);
    void authenticateWithRetry();
});

server.on("error", (error) => {
    console.error("Server error:", error);
    movieRequestRuntime.stop();
    albumRequestRuntime.stop();
    process.exit(1);
});

process.on("SIGTERM", () => {
    movieRequestRuntime.stop();
    albumRequestRuntime.stop();
    server.close();
});
