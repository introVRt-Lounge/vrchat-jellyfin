const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const {
    parseMovieReadyWatch,
    upsertMovieReadyWatch,
    removeMovieReadyWatch,
    movieReadyRowsToToast,
    DEFAULT_MOVIE_READY_GRACE_MS,
    availablePastGrace,
} = require("../dist/request/movieReadyNotify");
const { MovieRequestStore } = require("../dist/request/requestStore");
const { advanceMovieRequestPoll } = require("../dist/request/poller");

describe("movie ready watch list", () => {
    it("upserts toast-confirmed watches", () => {
        let list = upsertMovieReadyWatch([], {
            requestId: "mr-1",
            title: "Heat",
            year: 1995,
        });
        assert.equal(list.length, 1);
        assert.equal(list[0].confirmedToast, true);
        list = removeMovieReadyWatch(list, "mr-1");
        assert.equal(list.length, 0);
        assert.deepEqual(parseMovieReadyWatch("[]"), []);
    });

    it("only toasts watched available rows", () => {
        const watch = upsertMovieReadyWatch([], {
            requestId: "a",
            title: "Heat",
            year: 1995,
        });
        const ready = movieReadyRowsToToast(watch, [
            { id: "a", status: "available", title: "Heat", year: 1995 },
            { id: "b", status: "queued", title: "Other", year: null },
        ]);
        assert.equal(ready.length, 1);
        assert.equal(ready[0].requestId, "a");
    });
});

describe("movie ready poller toast window", () => {
    it("posts Discord once then keeps available until grace or ack", async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vj-mr-ready-"));
        const file = path.join(dir, "movie-requests.json");
        const store = new MovieRequestStore(file);
        const row = store.add({
            tmdbId: 42,
            title: "Heat",
            year: 1995,
            discordUserId: "111",
            radarrId: 7,
        });

        const discordCalls = [];
        const lidarrish = {
            async getByTmdbId(id) {
                assert.equal(id, 42);
                return { hasFile: true };
            },
        };

        await advanceMovieRequestPoll({
            store,
            radarr: lidarrish,
            postReady: async (opts) => {
                discordCalls.push(opts);
            },
            webhookUrl: "https://discord.com/api/webhooks/1/x",
            nowMs: Date.now(),
            graceMs: DEFAULT_MOVIE_READY_GRACE_MS,
        });

        assert.equal(discordCalls.length, 1);
        assert.equal(store.listPending().length, 1);
        assert.equal(store.listPending()[0].status, "available");
        assert.ok(store.listPending()[0].discordReadyPostedAt);

        await advanceMovieRequestPoll({
            store,
            radarr: lidarrish,
            postReady: async (opts) => {
                discordCalls.push(opts);
            },
            webhookUrl: "https://discord.com/api/webhooks/1/x",
            nowMs: Date.now(),
            graceMs: DEFAULT_MOVIE_READY_GRACE_MS,
        });
        assert.equal(discordCalls.length, 1, "Discord ready only once");

        store.markNotified(row.id);
        assert.equal(store.listPending().length, 0);
    });

    it("auto-clears available after grace", async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vj-mr-grace-"));
        const file = path.join(dir, "movie-requests.json");
        const store = new MovieRequestStore(file);
        const row = store.add({
            tmdbId: 99,
            title: "Collateral",
            year: 2004,
            discordUserId: "222",
            radarrId: 8,
        });
        store.markAvailable(row.id);
        store.markDiscordReadyPosted(row.id);
        const availableAt = store.listPending()[0].availableAt;
        assert.ok(availableAt);

        await advanceMovieRequestPoll({
            store,
            radarr: {
                async getByTmdbId() {
                    return { hasFile: true };
                },
            },
            postReady: async () => {
                throw new Error("should not Discord again");
            },
            webhookUrl: "https://discord.com/api/webhooks/1/x",
            nowMs: Date.parse(availableAt) + 8 * 24 * 60 * 60 * 1000,
            graceMs: 7 * 24 * 60 * 60 * 1000,
        });
        assert.equal(store.listPending().length, 0);
        assert.equal(
            availablePastGrace(
                availableAt,
                Date.parse(availableAt) + 8 * 24 * 60 * 60 * 1000,
                7 * 24 * 60 * 60 * 1000,
            ),
            true,
        );
    });
});

describe("movie ready toast UX contract", () => {
    it("requires toast confirmation in the movie request panel", () => {
        const panel = fs.readFileSync(
            path.join(__dirname, "../client/components/MovieRequestPanel.tsx"),
            "utf8",
        );
        const watcher = fs.readFileSync(
            path.join(__dirname, "../client/components/MovieReadyToastWatcher.tsx"),
            "utf8",
        );
        assert.match(panel, /toast on this page when (it'?s|the (album|movie|title) is) ready/i);
        assert.match(panel, /toastConfirmed/);
        assert.match(panel, /Discord/i);
        assert.match(watcher, /addToast/);
        assert.match(watcher, /ack-ready/);
    });

    it("exposes list + ack-ready and still Discord-notifies movies", () => {
        const routes = fs.readFileSync(
            path.join(__dirname, "../src/request/routes.ts"),
            "utf8",
        );
        const poller = fs.readFileSync(
            path.join(__dirname, "../src/request/poller.ts"),
            "utf8",
        );
        assert.match(routes, /ack-ready/);
        assert.match(routes, /\/api\/movie-requests/);
        assert.match(poller, /postMovieRequestReady|postReady/);
    });
});
