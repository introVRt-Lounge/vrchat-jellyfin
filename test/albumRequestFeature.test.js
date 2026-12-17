const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { buildAlbumRequestFeatureConfig } = require("../dist/request/albumFeatureConfig");
const { buildUiConfig } = require("../dist/webserver/uiConfig");
const { AlbumRequestStore } = require("../dist/request/albumRequestStore");
const { mapLidarrLookupHits } = require("../dist/request/lidarrLookup");
const { queueEtaLabel, albumHasAllTracks } = require("../dist/request/lidarrQueue");

describe("album request feature gate", () => {
    it("stays off without Lidarr", () => {
        const cfg = buildAlbumRequestFeatureConfig({});
        assert.equal(cfg.enabled, false);
        assert.equal(buildUiConfig({}).albumRequestsEnabled, false);
    });

    it("turns on when Lidarr is present even without a Discord webhook", () => {
        const env = {
            LIDARR_URL: "http://lidarr:8686/lidarr",
            LIDARR_API_KEY: "x".repeat(32),
        };
        assert.equal(buildAlbumRequestFeatureConfig(env).enabled, true);
        assert.equal(buildUiConfig(env).albumRequestsEnabled, true);
    });
});

describe("album request Discord silence", () => {
    it("does not post Listen album requests to Discord", () => {
        const routes = fs.readFileSync(
            path.join(__dirname, "../src/request/albumRoutes.ts"),
            "utf8",
        );
        const poller = fs.readFileSync(
            path.join(__dirname, "../src/request/albumPoller.ts"),
            "utf8",
        );
        const panel = fs.readFileSync(
            path.join(__dirname, "../client/components/AlbumRequestPanel.tsx"),
            "utf8",
        );
        assert.doesNotMatch(routes, /postAlbumRequestQueued/);
        assert.doesNotMatch(poller, /postAlbumRequestReady/);
        assert.doesNotMatch(routes, /ping this channel|You'll get a ping/);
        assert.doesNotMatch(panel, /You'll get a ping/);
    });
});

describe("album request store", () => {
    it("persists queued then notified without leaking discord ids in listOpen", () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vj-ar-"));
        const file = path.join(dir, "album-requests.json");
        const store = new AlbumRequestStore(file);
        const row = store.add({
            foreignAlbumId: "17d74d52-c92b-3b8d-9f87-218ab2d1c4a0",
            title: "Music Has the Right to Children",
            artist: "Boards of Canada",
            year: 1998,
            discordUserId: "123456789012345678",
            lidarrId: 6184,
        });
        assert.equal(row.status, "queued");
        assert.equal(
            store.findOpen("17d74d52-c92b-3b8d-9f87-218ab2d1c4a0", "123456789012345678")?.id,
            row.id,
        );
        const open = store.listOpenPublic();
        assert.equal(open.length, 1);
        assert.equal(open[0].title, "Music Has the Right to Children");
        assert.equal("discordUserId" in open[0], false);
        store.markAvailable(row.id);
        store.markNotified(row.id);
        assert.equal(store.listPending().length, 0);
        const disk = JSON.parse(fs.readFileSync(file, "utf8"));
        assert.equal(disk.requests[0].status, "notified");
    });
});

describe("lidarr lookup mapping", () => {
    it("keeps MusicBrainz album hits with artist, year, and cover", () => {
        const hits = mapLidarrLookupHits(
            [
                {
                    title: "Music Has the Right to Children",
                    foreignAlbumId: "17d74d52-c92b-3b8d-9f87-218ab2d1c4a0",
                    id: 6184,
                    releaseDate: "1998-04-20T00:00:00Z",
                    artist: { artistName: "Boards of Canada" },
                    images: [{ coverType: "cover", remoteUrl: "https://example.test/cover.jpg" }],
                    statistics: { percentOfTracks: 100, trackFileCount: 17, trackCount: 17 },
                },
                { title: "No id" },
            ],
            5,
        );
        assert.equal(hits.length, 1);
        assert.equal(hits[0].foreignAlbumId, "17d74d52-c92b-3b8d-9f87-218ab2d1c4a0");
        assert.equal(hits[0].artist, "Boards of Canada");
        assert.equal(hits[0].year, 1998);
        assert.equal(hits[0].alreadyAvailable, true);
        assert.equal(hits[0].coverUrl, "https://example.test/cover.jpg");
        assert.equal("lidarrId" in hits[0], true);
        const publicHit = {
            foreignAlbumId: hits[0].foreignAlbumId,
            title: hits[0].title,
            artist: hits[0].artist,
            year: hits[0].year,
            coverUrl: `/api/album-requests/cover/${encodeURIComponent(hits[0].foreignAlbumId)}`,
            alreadyAvailable: hits[0].alreadyAvailable,
        };
        assert.equal("lidarrId" in publicHit, false);
        assert.equal(publicHit.coverUrl.includes("http"), false);
    });

    it("drops cover URLs that are not http(s)", () => {
        const hits = mapLidarrLookupHits(
            [
                {
                    title: "Local cover",
                    foreignAlbumId: "abc",
                    images: [{ coverType: "cover", url: "/lidarr/MediaCover/1/cover.jpg" }],
                },
            ],
            5,
        );
        assert.equal(hits[0].coverUrl, null);
    });
});

describe("lidarr queue eta", () => {
    it("prefers timeleft, then percent remaining, then status", () => {
        assert.equal(queueEtaLabel({ timeleft: "00:12:00", status: "downloading" }), "12m left");
        assert.equal(
            queueEtaLabel({ size: 1000, sizeleft: 250, status: "downloading" }),
            "75% downloaded",
        );
        assert.equal(queueEtaLabel({ status: "queued" }), "queued");
    });

    it("treats percentOfTracks 100 as ready", () => {
        assert.equal(albumHasAllTracks({ percentOfTracks: 100 }), true);
        assert.equal(albumHasAllTracks({ percentOfTracks: 40 }), false);
        assert.equal(albumHasAllTracks(null), false);
    });
});
