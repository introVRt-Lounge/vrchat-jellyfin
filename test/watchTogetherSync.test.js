const { describe, it, before, beforeEach, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "vj-wt-sync-"));
const storePath = path.join(tmpRoot, "watch-together.json");
process.env.WATCH_TOGETHER_STORE_PATH = storePath;

const WatchTogetherManager = require("../dist/watchTogether/sessionManager").default;
const WatchTogetherStore = require("../dist/watchTogether/sessionStore").default;
const { watchTogetherWsPathSessionId } = require("../dist/watchTogether/wsServer");
const { WATCH_TOGETHER_ROOM_CAP } = require("../dist/watchTogether/sessionManager");

describe("Watch Together sync helpers", () => {
    before(() => {
        WatchTogetherManager.init(new WatchTogetherStore(storePath));
    });

    beforeEach(() => {
        WatchTogetherManager.sessions.clear();
        if (fs.existsSync(storePath)) fs.unlinkSync(storePath);
        WatchTogetherManager.init(new WatchTogetherStore(storePath));
    });

    after(() => {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
    });

    it("parses /ws/watch/:sessionId paths", () => {
        assert.equal(watchTogetherWsPathSessionId("/ws/watch/abc123"), "abc123");
        assert.equal(watchTogetherWsPathSessionId("/ws/watch/abc123?x=1"), "abc123");
        assert.equal(watchTogetherWsPathSessionId("/v/abc"), null);
        assert.equal(watchTogetherWsPathSessionId("/ws/other/abc"), null);
    });

    it("enforces host-only commands and rev monotonicity across seeks", () => {
        const { session, hostSecret } = WatchTogetherManager.createSession({
            itemId: "sync-1",
            title: "Sync",
            ttlMs: 60_000,
            mediaKind: "fanout",
            mediaUrl: "https://example.test/x.m3u8",
        });
        const a = WatchTogetherManager.applyHostCommand(session.id, hostSecret, { type: "play" });
        assert.equal(a.ok, true);
        const b = WatchTogetherManager.applyHostCommand(session.id, hostSecret, {
            type: "seek",
            positionSec: 30,
        });
        assert.equal(b.ok, true);
        assert.ok(b.playState.rev > a.playState.rev);
        const guest = WatchTogetherManager.applyHostCommand(session.id, "nope", { type: "pause" });
        assert.equal(guest.ok, false);
        assert.equal(guest.error, "NOT_HOST");
    });

    it("documents room soft cap constant", () => {
        assert.equal(WATCH_TOGETHER_ROOM_CAP, 8);
    });
});
