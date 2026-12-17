const { describe, it, before, beforeEach, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "vj-wt-"));
const storePath = path.join(tmpRoot, "watch-together.json");
process.env.WATCH_TOGETHER_STORE_PATH = storePath;

const WatchTogetherManager = require("../dist/watchTogether/sessionManager").default;
const WatchTogetherStore = require("../dist/watchTogether/sessionStore").default;

describe("Watch Together sessions", () => {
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

    it("mints high-entropy session id and host secret; join view hides host secret", () => {
        const { session, hostSecret } = WatchTogetherManager.createSession({
            itemId: "item-1",
            title: "Demo",
            ttlMs: 60_000,
            mediaKind: "fanout",
            mediaUrl: "https://example.test/a.m3u8",
        });
        assert.match(session.id, /^[A-Za-z0-9_-]+$/);
        assert.ok(session.id.length >= 32);
        assert.ok(hostSecret.length >= 32);
        assert.notEqual(session.hostSecretHash, hostSecret);

        const pub = WatchTogetherManager.publicView(session);
        assert.equal(pub.status, "ready");
        assert.equal(pub.mediaUrl, "https://example.test/a.m3u8");
        assert.equal("hostSecret" in pub, false);
    });

    it("host-only commands reject guests; accept host secret", () => {
        const { session, hostSecret } = WatchTogetherManager.createSession({
            itemId: "item-2",
            title: "Demo",
            ttlMs: 60_000,
            mediaKind: "fanout",
            mediaUrl: "https://example.test/b.m3u8",
        });
        const guest = WatchTogetherManager.applyHostCommand(session.id, "wrong", {
            type: "play",
        });
        assert.equal(guest.ok, false);
        assert.equal(guest.error, "NOT_HOST");

        const host = WatchTogetherManager.applyHostCommand(session.id, hostSecret, {
            type: "seek",
            positionSec: 12,
        });
        assert.equal(host.ok, true);
        assert.equal(host.playState.positionSec, 12);
    });

    it("revoke and expiry stop public media", () => {
        const t0 = Date.now();
        const { session, hostSecret } = WatchTogetherManager.createSession({
            itemId: "item-3",
            title: "Demo",
            ttlMs: 5_000,
            mediaKind: "fanout",
            mediaUrl: "https://example.test/c.m3u8",
            nowMs: t0,
        });
        WatchTogetherManager.revoke(session.id, t0 + 100);
        const revoked = WatchTogetherManager.publicView(
            WatchTogetherManager.getSession(session.id),
            t0 + 100,
        );
        assert.equal(revoked.status, "revoked");
        assert.equal(revoked.mediaUrl, null);

        const cmd = WatchTogetherManager.applyHostCommand(session.id, hostSecret, { type: "play" }, t0 + 100);
        assert.equal(cmd.ok, false);
        assert.equal(cmd.error, "REVOKED");

        const { session: s2, hostSecret: hs2 } = WatchTogetherManager.createSession({
            itemId: "item-4",
            title: "Short",
            ttlMs: 1_000,
            mediaKind: "fanout",
            mediaUrl: "https://example.test/d.m3u8",
            nowMs: t0,
        });
        const expired = WatchTogetherManager.publicView(
            WatchTogetherManager.getSession(s2.id, t0 + 5_000),
            t0 + 5_000,
        );
        assert.equal(expired.status, "expired");
        assert.equal(expired.mediaUrl, null);
        const expiredCmd = WatchTogetherManager.applyHostCommand(s2.id, hs2, { type: "pause" }, t0 + 5_000);
        assert.equal(expiredCmd.ok, false);
        assert.equal(expiredCmd.error, "EXPIRED");
    });

    it("persists across re-init", () => {
        const { session } = WatchTogetherManager.createSession({
            itemId: "persist",
            title: "Keep",
            ttlMs: 60_000,
            mediaKind: "proxy",
            mediaUrl: "/v/abc",
        });
        const id = session.id;
        WatchTogetherManager.sessions.clear();
        WatchTogetherManager.init(new WatchTogetherStore(storePath));
        const loaded = WatchTogetherManager.getSession(id);
        assert.ok(loaded);
        assert.equal(loaded.itemId, "persist");
        assert.equal(loaded.mediaUrl, "/v/abc");
    });

    it("preparing until mediaUrl is set; joinPath withheld until playable", () => {
        WatchTogetherManager.setPrepareLookup((jobId) =>
            jobId === "job-1" ? { status: "baking" } : null,
        );
        const { session, hostSecret } = WatchTogetherManager.createSession({
            itemId: "prep",
            title: "Bake",
            ttlMs: 60_000,
            mediaKind: "fanout",
            mediaUrl: null,
            fanoutJobId: "job-1",
        });
        const preparing = WatchTogetherManager.publicView(session);
        assert.equal(preparing.status, "preparing");
        assert.equal(preparing.joinReady, false);
        assert.equal(preparing.joinPath, null);
        assert.equal(preparing.prepare.stage, "baking");
        const hostView = WatchTogetherManager.hostCreateView(session, hostSecret);
        assert.ok(hostView.hostPath.includes("/host?host="));
        assert.equal(hostView.joinPath, null);

        WatchTogetherManager.setPrepareLookup((jobId) =>
            jobId === "job-1" ? { status: "playable" } : null,
        );
        WatchTogetherManager.setMediaUrl(session.id, "https://example.test/ready.m3u8", "fanout", "pref/x");
        const ready = WatchTogetherManager.getSession(session.id);
        const view = WatchTogetherManager.publicView(ready);
        assert.equal(view.status, "ready");
        assert.equal(view.joinReady, true);
        assert.equal(view.joinPath, `/w/${session.id}`);
        assert.equal(ready.ociPrefix, "pref/x");
        WatchTogetherManager.setPrepareLookup(null);
    });

    it("revoke clears mediaUrl and notifies end listeners", () => {
        const { session } = WatchTogetherManager.createSession({
            itemId: "end",
            title: "End",
            ttlMs: 60_000,
            mediaKind: "fanout",
            mediaUrl: "https://example.test/e.m3u8",
            ociPrefix: "pref/e",
        });
        const seen = [];
        WatchTogetherManager.onSessionEnded((id, reason) => seen.push({ id, reason }));
        WatchTogetherManager.revoke(session.id);
        const after = WatchTogetherManager.getSession(session.id);
        assert.equal(after.mediaUrl, null);
        assert.equal(WatchTogetherManager.publicView(after).status, "revoked");
        assert.ok(seen.some((e) => e.id === session.id && e.reason === "revoked"));
    });

    it("fromEnv persists beside PROXY_STORE_PATH when WATCH_TOGETHER_STORE_PATH unset", () => {
        const prevWatch = process.env.WATCH_TOGETHER_STORE_PATH;
        const prevProxy = process.env.PROXY_STORE_PATH;
        delete process.env.WATCH_TOGETHER_STORE_PATH;
        process.env.PROXY_STORE_PATH = path.join(tmpRoot, "proxies.json");
        try {
            const store = WatchTogetherStore.fromEnv();
            assert.equal(store.filePath, path.join(tmpRoot, "watch-together.json"));
        } finally {
            if (prevWatch === undefined) delete process.env.WATCH_TOGETHER_STORE_PATH;
            else process.env.WATCH_TOGETHER_STORE_PATH = prevWatch;
            if (prevProxy === undefined) delete process.env.PROXY_STORE_PATH;
            else process.env.PROXY_STORE_PATH = prevProxy;
        }
    });
});
