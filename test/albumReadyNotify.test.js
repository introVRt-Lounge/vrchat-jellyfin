const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const {
    parseAlbumReadyWatch,
    upsertAlbumReadyWatch,
    removeAlbumReadyWatch,
    readyRowsToToast,
    availablePastGrace,
    DEFAULT_ALBUM_READY_GRACE_MS,
} = require("../dist/request/albumReadyNotify");
const { AlbumRequestStore } = require("../dist/request/albumRequestStore");
const { advanceAlbumRequestPoll } = require("../dist/request/albumPoller");

describe("album ready watch list", () => {
    it("parses and upserts toast-confirmed watches without duplicates", () => {
        assert.deepEqual(parseAlbumReadyWatch(null), []);
        assert.deepEqual(parseAlbumReadyWatch("not-json"), []);
        let list = upsertAlbumReadyWatch([], {
            requestId: "req-1",
            title: "Geogaddi",
            artist: "Boards of Canada",
        });
        assert.equal(list.length, 1);
        assert.equal(list[0].confirmedToast, true);
        list = upsertAlbumReadyWatch(list, {
            requestId: "req-1",
            title: "Geogaddi (remaster)",
            artist: "Boards of Canada",
        });
        assert.equal(list.length, 1);
        assert.equal(list[0].title, "Geogaddi (remaster)");
        list = removeAlbumReadyWatch(list, "req-1");
        assert.equal(list.length, 0);
    });

    it("only toasts watched rows that are available", () => {
        const watch = upsertAlbumReadyWatch([], {
            requestId: "a",
            title: "A",
            artist: null,
        });
        const toToast = readyRowsToToast(watch, [
            { id: "a", status: "available", title: "A", artist: null },
            { id: "b", status: "available", title: "B", artist: null },
            { id: "c", status: "queued", title: "C", artist: null },
        ]);
        assert.equal(toToast.length, 1);
        assert.equal(toToast[0].requestId, "a");
    });
});

describe("album ready poller toast window", () => {
    it("keeps available rows until client ack or grace expiry", async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vj-ar-ready-"));
        const file = path.join(dir, "album-requests.json");
        const store = new AlbumRequestStore(file);
        const row = store.add({
            foreignAlbumId: "mbid-1",
            title: "Geogaddi",
            artist: "Boards of Canada",
            year: 2002,
            discordUserId: "111",
            lidarrId: 42,
        });
        const lidarr = {
            async getById(id) {
                assert.equal(id, 42);
                return { ready: true };
            },
            async getByForeignAlbumId() {
                return null;
            },
        };
        await advanceAlbumRequestPoll({
            store,
            lidarr,
            nowMs: Date.now(),
            graceMs: DEFAULT_ALBUM_READY_GRACE_MS,
        });
        assert.equal(store.listPending().length, 1);
        assert.equal(store.listPending()[0].status, "available");

        store.markNotified(row.id);
        assert.equal(store.listPending().length, 0);
    });

    it("auto-clears available rows only after grace", async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vj-ar-grace-"));
        const file = path.join(dir, "album-requests.json");
        const store = new AlbumRequestStore(file);
        const row = store.add({
            foreignAlbumId: "mbid-2",
            title: "The Campfire Headphase",
            artist: "Boards of Canada",
            year: 2005,
            discordUserId: "222",
            lidarrId: 7,
        });
        store.markAvailable(row.id);
        const availableAt = store.listPending()[0].availableAt;
        assert.ok(availableAt);

        await advanceAlbumRequestPoll({
            store,
            lidarr: {
                async getById() {
                    return { ready: true };
                },
                async getByForeignAlbumId() {
                    return null;
                },
            },
            nowMs: Date.parse(availableAt) + 60_000,
            graceMs: 7 * 24 * 60 * 60 * 1000,
        });
        assert.equal(store.listPending()[0].status, "available");

        await advanceAlbumRequestPoll({
            store,
            lidarr: {
                async getById() {
                    return { ready: true };
                },
                async getByForeignAlbumId() {
                    return null;
                },
            },
            nowMs: Date.parse(availableAt) + 8 * 24 * 60 * 60 * 1000,
            graceMs: 7 * 24 * 60 * 60 * 1000,
        });
        assert.equal(store.listPending().length, 0);
        assert.equal(availablePastGrace(availableAt, Date.parse(availableAt) + 8 * 24 * 60 * 60 * 1000, 7 * 24 * 60 * 60 * 1000), true);
    });
});

describe("album ready toast UX contract", () => {
    it("requires toast confirmation copy in the request panel", () => {
        const panel = fs.readFileSync(
            path.join(__dirname, "../client/components/AlbumRequestPanel.tsx"),
            "utf8",
        );
        const watcher = fs.readFileSync(
            path.join(__dirname, "../client/components/AlbumReadyToastWatcher.tsx"),
            "utf8",
        );
        const main = fs.readFileSync(path.join(__dirname, "../client/main.tsx"), "utf8");
        assert.match(panel, /toast on this page when (it'?s|the album is) ready/i);
        assert.match(panel, /confirmToast|confirmedToast|toastConfirmed/);
        assert.match(watcher, /addToast/);
        assert.match(watcher, /ack-ready/);
        assert.match(main, /ToastProvider/);
    });

    it("exposes ack-ready without Discord album posts", () => {
        const routes = fs.readFileSync(
            path.join(__dirname, "../src/request/albumRoutes.ts"),
            "utf8",
        );
        const poller = fs.readFileSync(
            path.join(__dirname, "../src/request/albumPoller.ts"),
            "utf8",
        );
        assert.match(routes, /ack-ready/);
        assert.doesNotMatch(routes, /postAlbumRequestQueued/);
        assert.doesNotMatch(poller, /postAlbumRequestReady/);
    });
});
