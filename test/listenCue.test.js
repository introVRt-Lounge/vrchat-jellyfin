const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const {
    CART_MAX_RUNTIME_MS,
    TICKS_PER_MS,
    cueSheet,
    endsAt,
    exceedsRuntimeCap,
    formatOffsetMs,
    formatSpanMs,
    hasUnknownRuntime,
    totalRuntimeMs,
    trackDurationMs,
} = require("../dist/audio/listenCue");
const { composeBakeKey } = require("../dist/audio/bakeReuse");
const { cartBakeKey } = require("../dist/audio/listenCart");
const { stripVisualBakeKey } = require("../dist/audio/visualBake");
const { stripCrossfadeBakeKey } = require("../dist/audio/crossfade");
const { stripBeatmatchBakeKey } = require("../dist/audio/beatmatch");

const read = (relative) => fs.readFileSync(path.join(__dirname, "..", relative), "utf8");
const ticks = (minutes, seconds = 0) => (minutes * 60 + seconds) * 1000 * TICKS_PER_MS;

describe("cue sheet", () => {
    const tracks = [
        { runtimeTicks: ticks(3, 42) },
        { runtimeTicks: ticks(4, 0) },
        { runtimeTicks: ticks(2, 18) },
    ];

    it("gives each track the offset it starts at", () => {
        assert.deepEqual(
            cueSheet(tracks).map((row) => formatOffsetMs(row.startMs)),
            ["0:00", "3:42", "7:42"],
        );
    });

    it("totals the running order", () => {
        assert.equal(totalRuntimeMs(tracks), (3 * 60 + 42 + 4 * 60 + 2 * 60 + 18) * 1000);
        assert.equal(formatSpanMs(totalRuntimeMs(tracks)), "10m");
    });

    it("says when a set would finish if it started now", () => {
        const from = new Date("2026-12-21T22:00:00Z");
        assert.equal(endsAt(90 * 60 * 1000, from).toISOString(), "2026-12-21T23:30:00.000Z");
    });

    it("treats a missing or junk runtime as zero and flags the guess", () => {
        assert.equal(trackDurationMs({ runtimeTicks: null }), 0);
        assert.equal(trackDurationMs({}), 0);
        assert.equal(trackDurationMs({ runtimeTicks: -5 }), 0);
        assert.equal(hasUnknownRuntime(tracks), false);
        assert.equal(hasUnknownRuntime([...tracks, { runtimeTicks: null }]), true);
    });

    it("formats hour-long offsets and spans the way a host reads them", () => {
        assert.equal(formatOffsetMs(0), "0:00");
        assert.equal(formatOffsetMs(62_000), "1:02");
        assert.equal(formatOffsetMs(3_727_000), "1:02:07");
        assert.equal(formatSpanMs(102 * 60 * 1000), "1h 42m");
        assert.equal(formatSpanMs(0), "0m");
    });

    it("caps a cart by runtime, not only by track count", () => {
        const long = Array.from({ length: 10 }, () => ({ runtimeTicks: ticks(30) }));
        assert.equal(totalRuntimeMs(long), 5 * 60 * 60 * 1000);
        assert.equal(exceedsRuntimeCap(long), true);
        assert.equal(exceedsRuntimeCap(long.slice(0, 4)), false);
        assert.equal(CART_MAX_RUNTIME_MS, 4 * 60 * 60 * 1000);
    });
});

describe("bake key composition", () => {
    it("keeps render profile in the identity, so the reuse check cannot drift", () => {
        const base = cartBakeKey(["a1", "b2"]);
        assert.equal(composeBakeKey(base), base);

        const viz = composeBakeKey(base, { visualize: true });
        assert.equal(stripVisualBakeKey(viz).visualize, true);

        const faded = composeBakeKey(base, { crossfadeSeconds: 6 });
        assert.equal(stripCrossfadeBakeKey(faded).crossfadeMs, 6000);

        const both = composeBakeKey(base, { visualize: true, crossfadeSeconds: 6 });
        const unwrapped = stripCrossfadeBakeKey(stripVisualBakeKey(both).bakeKey);
        assert.equal(unwrapped.bakeKey, base);
        assert.equal(unwrapped.crossfadeMs, 6000);
    });

    it("gives each render profile a distinct capability", () => {
        const base = cartBakeKey(["a1", "b2"]);
        const keys = new Set([
            composeBakeKey(base),
            composeBakeKey(base, { visualize: true }),
            composeBakeKey(base, { crossfadeSeconds: 6 }),
            composeBakeKey(base, { beatmatch: true }),
            composeBakeKey(base, { visualize: true, crossfadeSeconds: 6 }),
            composeBakeKey(base, { visualize: true, crossfadeSeconds: 6, beatmatch: true }),
        ]);
        assert.equal(keys.size, 6);
    });

    it("gives beatmatching an overlap to land in, even when none was asked for", () => {
        const base = cartBakeKey(["a1", "b2"]);
        const matched = composeBakeKey(base, { beatmatch: true });
        assert.equal(stripCrossfadeBakeKey(stripBeatmatchBakeKey(matched).bakeKey).crossfadeMs > 0, true);
        assert.equal(stripBeatmatchBakeKey(matched).beatmatch, true);
    });

    it("is the single helper the bake route uses", () => {
        const server = read("src/webserver/index.ts");
        // Tolerant of new modifiers; strict that the route composes through the helper.
        assert.match(server, /bakeKey = composeBakeKey\(bakeKey, \{[^}]*\}\)/);
        // The reuse check must respect every modifier the bake route applies.
        const profile = /bakeKey = composeBakeKey\(bakeKey, \{([^}]*)\}\)/.exec(server)[1];
        for (const field of profile.split(",").map((f) => f.trim()).filter(Boolean)) {
            assert.ok(
                new RegExp(`${field}: want|${field}: crossfadeSecondsFromRequest`).test(server),
                `reuse check is missing ${field}`,
            );
        }
        assert.match(server, /beatmatch: wantBeatmatch\(req\.query\.beatmatch\)/);
        assert.match(server, /continuous: wantContinuousMix\(req\.query\.continuous\)/);
    });

    it("refuses a DJ join when the analyser is not configured", () => {
        const server = read("src/webserver/index.ts");
        // Tempo matching without the analyser was not accurate enough to
        // beatmatch, so the route says so rather than baking a bad join.
        assert.match(server, /\(beatmatch \|\| continuous\) && !djAnalyzerConfigured\(\)/);
        assert.match(server, /DJ analyser is not configured/);
    });
});

describe("review as proof", () => {
    const server = read("src/webserver/index.ts");
    const panel = read("client/components/MixCartPanel.tsx");
    const modal = read("client/components/AlbumMintModal.tsx");
    const context = read("client/MixCartContext.tsx");

    it("answers 'already pressed?' before the press button", () => {
        assert.match(server, /app\.get\("\/listen\/cart\/reuse"/);
        assert.match(server, /recordedAt: reused\.createdAt\.toISOString\(\)/);
        assert.match(panel, /\/listen\/cart\/reuse\?ids=/);
        assert.match(panel, /Already recorded/);
        assert.match(panel, /Use that link/);
    });

    it("keeps revoke off the Access-bypass /v/ prefix", () => {
        assert.match(server, /app\.post\("\/streams\/:id\/revoke"/);
        assert.doesNotMatch(server, /app\.(delete|post)\("\/v\/:id/);
        assert.match(server, /Cloudflare Access bypass so VRChat can fetch it/);
        assert.match(server, /isSafeBakedPath\(filePath, allowedBakeRoots\(\)\)/);
        assert.match(modal, /\/streams\/\$\{proxyId\}\/revoke/);
        assert.match(modal, /Kill this link/);
    });

    it("leads the review with cue times and an end clock time", () => {
        assert.match(panel, /cueSheet\(cart\.tracks\)/);
        assert.match(panel, /formatOffsetMs\(rows\[index\]\.startMs\)/);
        assert.match(panel, /If you start now, it ends at/);
        assert.match(panel, /Cover art, in order/);
        assert.match(panel, /imageType=Primary/);
    });

    it("replaces the floating dock with a summary bar that holds no rows", () => {
        assert.match(panel, /fixed bottom-0 inset-x-0/);
        assert.match(panel, /Review &amp; record/);
        // Rows render inside the modal, never in the bar itself.
        const bar = panel.slice(panel.indexOf("<aside"), panel.indexOf("</aside>"));
        assert.doesNotMatch(bar, /cart\.tracks\.map/);
    });

    it("offers touch pick-up / put-down and long jumps, with undo", () => {
        assert.match(panel, /heldIndex/);
        assert.match(panel, /Pick up \$\{track\.name \|\| 'track'\}/);
        assert.match(panel, /Drop here/);
        assert.match(panel, /Move \$\{track\.name \|\| 'track'\} to the top/);
        assert.match(panel, /Move \$\{track\.name \|\| 'track'\} to the end/);
        assert.match(context, /canUndo/);
        assert.match(context, /setUndoState\(\{ tracks: current, action \}\)/);
    });

    it("states the silence delta and expiry in clock terms", () => {
        assert.match(modal, /stage === 'skipped'/);
        assert.match(modal, /Recorded without/);
        assert.match(modal, /it was|they were/);
        assert.match(modal, /Anyone with this link can play it until/);
        assert.match(modal, /Copy play link/);
    });

    it("blocks a press that is past the runtime ceiling", () => {
        assert.match(context, /isOverRuntime/);
        assert.match(panel, /isDisabled=\{cart\.isOverRuntime\}/);
        assert.match(panel, /past the \$\{?.*CART_MAX_RUNTIME_MS|formatSpanMs\(CART_MAX_RUNTIME_MS\)/);
    });
});
