const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const {
    ENERGY_POINTS,
    EXACT_ORDER_LIMIT,
    KEY_POINTS,
    SAME_ARTIST_PENALTY,
    SAME_SONG_PENALTY,
    TEMPO_POINTS,
    chooseSetOrder,
    describeSetOrder,
    energyScore,
    keyScore,
    orderScore,
    sameArtist,
    sameSong,
    stripSetOrderBakeKey,
    tempoScore,
    transitionScore,
    wantKeepOrder,
    withSetOrderBakeKey,
} = require("../dist/audio/djSetOrder");
const { composeBakeKey } = require("../dist/audio/bakeReuse");

const track = (opts = {}) => ({
    bpm: opts.bpm ?? 128,
    key: opts.key ?? "A minor",
    loudnessLufs: opts.loudnessLufs ?? -10,
    artist: opts.artist ?? "Someone",
    name: opts.name ?? "A Track",
});

describe("keyScore", () => {
    it("rates the wheel the way a DJ reads it", () => {
        assert.equal(keyScore("A minor", "A minor"), KEY_POINTS, "same position");
        assert.equal(keyScore("A minor", "C major"), KEY_POINTS, "relative major is the same position");
        assert.equal(keyScore("A minor", "E minor"), KEY_POINTS * 0.875, "one step round");
        assert.equal(keyScore("A minor", "B minor"), KEY_POINTS * 0.5, "two steps is a lift, not smooth");
        assert.equal(keyScore("A minor", "D# minor"), 0, "the tritone clashes");
    });

    it("treats an unreadable key as neutral rather than a clash", () => {
        assert.equal(keyScore(null, "A minor"), KEY_POINTS * 0.375);
        assert.equal(keyScore("A minor", "nonsense"), KEY_POINTS * 0.375);
    });
});

describe("tempoScore", () => {
    it("rewards a close tempo and refuses one past the stretch limit", () => {
        assert.equal(tempoScore(128, 128), TEMPO_POINTS);
        assert.ok(tempoScore(128, 130) > TEMPO_POINTS * 0.7, "a 1.5% step is comfortable");
        assert.equal(tempoScore(120, 150), 0, "25% apart does not mix");
    });

    it("counts half and double time as the same grid", () => {
        assert.equal(tempoScore(170, 85), TEMPO_POINTS);
        assert.equal(tempoScore(85, 170), TEMPO_POINTS);
    });

    it("stays neutral when a tempo is unknown", () => {
        assert.equal(tempoScore(null, 128), TEMPO_POINTS * 0.5);
    });
});

describe("energyScore", () => {
    it("prefers a set that builds", () => {
        const lifting = energyScore(-12, -9);
        const flat = energyScore(-10, -10);
        const dropping = energyScore(-9, -14);
        assert.ok(lifting > flat, "lifting beats flat");
        assert.ok(flat > dropping, "flat beats a drop");
        assert.equal(dropping, 0, "a 5 dB drop scores nothing");
    });

    it("stays neutral when loudness is unknown", () => {
        assert.equal(energyScore(null, -10), ENERGY_POINTS * 0.6);
    });
});

describe("repeat penalties", () => {
    it("spots the same song under a remix title", () => {
        assert.equal(sameSong(track({ name: "Mantra" }), track({ name: "Mantra (Club Mix)" })), true);
        assert.equal(sameSong(track({ name: "Mantra" }), track({ name: "Paradise" })), false);
    });

    it("spots the same artist", () => {
        assert.equal(sameArtist(track({ artist: "Miro" }), track({ artist: "miro " })), true);
        assert.equal(sameArtist(track({ artist: "" }), track({ artist: "" })), false);
    });

    it("docks both in the transition score", () => {
        const a = track({ artist: "Miro", name: "Paradise" });
        const b = track({ artist: "Miro", name: "Paradise (Remix)" });
        const clean = track({ artist: "Other", name: "Something Else" });
        assert.ok(
            transitionScore(a, clean) - transitionScore(a, b) >= SAME_SONG_PENALTY + SAME_ARTIST_PENALTY - 0.01,
        );
    });
});

describe("chooseSetOrder", () => {
    it("leaves a set that is already in a good order", () => {
        const tracks = [
            track({ key: "A minor", bpm: 128, loudnessLufs: -12 }),
            track({ key: "E minor", bpm: 129, loudnessLufs: -11, artist: "B", name: "Two" }),
            track({ key: "B minor", bpm: 130, loudnessLufs: -10, artist: "C", name: "Three" }),
        ];
        const chosen = chooseSetOrder(tracks);
        assert.equal(chosen.changed, false);
        assert.deepEqual(chosen.order, [0, 1, 2]);
        assert.match(describeSetOrder(tracks, chosen), /order kept/);
    });

    it("arranges a scrambled selection into a compatible chain", () => {
        // One chain works harmonically and by tempo: 8A -> 9A -> 10A rising.
        const tracks = [
            track({ key: "B minor", bpm: 130, loudnessLufs: -9, artist: "C", name: "Three" }),
            track({ key: "A minor", bpm: 128, loudnessLufs: -12, artist: "A", name: "One" }),
            track({ key: "E minor", bpm: 129, loudnessLufs: -11, artist: "B", name: "Two" }),
        ];
        const chosen = chooseSetOrder(tracks);
        assert.equal(chosen.changed, true);
        assert.deepEqual(chosen.order, [1, 2, 0]);
        assert.ok(chosen.scoreAfter > chosen.scoreBefore);
        assert.match(describeSetOrder(tracks, chosen), /order .*->/);
    });

    it("keeps a clashing track away from the middle of the chain", () => {
        const tracks = [
            track({ key: "A minor", bpm: 128, loudnessLufs: -12, artist: "A", name: "One" }),
            track({ key: "D# minor", bpm: 128, loudnessLufs: -11, artist: "X", name: "Clash" }),
            track({ key: "E minor", bpm: 128, loudnessLufs: -10, artist: "B", name: "Two" }),
            track({ key: "B minor", bpm: 128, loudnessLufs: -9, artist: "C", name: "Three" }),
        ];
        const chosen = chooseSetOrder(tracks);
        const position = chosen.order.indexOf(1);
        assert.ok(position === 0 || position === chosen.order.length - 1,
            `the tritone track belongs at an end, landed at ${position}`);
    });

    it("splits two tracks by the same artist", () => {
        const tracks = [
            track({ key: "A minor", artist: "Repeat", name: "One" }),
            track({ key: "A minor", artist: "Repeat", name: "Two" }),
            track({ key: "A minor", artist: "Other", name: "Three" }),
        ];
        const chosen = chooseSetOrder(tracks);
        const first = chosen.order.indexOf(0);
        const second = chosen.order.indexOf(1);
        assert.ok(Math.abs(first - second) > 1, "the repeat should not sit back to back");
    });

    it("leaves a pair alone", () => {
        const tracks = [track({ key: "A minor" }), track({ key: "D# minor", name: "Other" })];
        const chosen = chooseSetOrder(tracks);
        assert.deepEqual(chosen.order, [0, 1]);
        assert.equal(chosen.changed, false);
    });

    it("places tracks the analyser could not read without blocking the rest", () => {
        const tracks = [
            track({ key: null, bpm: null, loudnessLufs: null, artist: "A", name: "Unknown" }),
            track({ key: "A minor", bpm: 128, loudnessLufs: -12, artist: "B", name: "One" }),
            track({ key: "E minor", bpm: 129, loudnessLufs: -11, artist: "C", name: "Two" }),
            track({ key: "B minor", bpm: 130, loudnessLufs: -10, artist: "D", name: "Three" }),
        ];
        const chosen = chooseSetOrder(tracks);
        assert.equal(chosen.order.length, 4, "every track still plays");
        assert.deepEqual([...chosen.order].sort(), [0, 1, 2, 3]);
    });

    it("switches to the heuristic past the exact limit and still improves", () => {
        const keys = ["A minor", "E minor", "B minor", "F# minor", "C# minor", "G# minor"];
        const tracks = [];
        for (let i = 0; i < EXACT_ORDER_LIMIT + 3; i += 1) {
            tracks.push(track({
                key: keys[(i * 5) % keys.length],
                bpm: 128 + (i % 3),
                loudnessLufs: -14 + (i % 4),
                artist: `Artist ${i}`,
                name: `Track ${i}`,
            }));
        }
        const chosen = chooseSetOrder(tracks);
        assert.equal(chosen.exact, false);
        assert.equal(chosen.order.length, tracks.length);
        assert.deepEqual([...chosen.order].sort((a, b) => a - b), tracks.map((_, i) => i));
        assert.ok(chosen.scoreAfter >= chosen.scoreBefore);
    });

    it("never drops or repeats a track", () => {
        const tracks = [];
        for (let i = 0; i < 9; i += 1) {
            tracks.push(track({
                key: ["A minor", "D# minor", "E minor"][i % 3],
                bpm: [128, 174, 92][i % 3],
                loudnessLufs: -8 - i,
                artist: `Artist ${i % 4}`,
                name: `Track ${i}`,
            }));
        }
        const chosen = chooseSetOrder(tracks);
        assert.deepEqual([...chosen.order].sort((a, b) => a - b), tracks.map((_, i) => i));
        assert.equal(new Set(chosen.order).size, tracks.length);
    });

    it("reports a score matching the order it returned", () => {
        const tracks = [
            track({ key: "B minor", bpm: 130, artist: "C", name: "Three" }),
            track({ key: "A minor", bpm: 128, artist: "A", name: "One" }),
            track({ key: "E minor", bpm: 129, artist: "B", name: "Two" }),
        ];
        const chosen = chooseSetOrder(tracks);
        assert.equal(chosen.scoreAfter, orderScore(tracks, chosen.order));
    });
});

describe("running order bake key", () => {
    it("marks only a kept order", () => {
        assert.equal(withSetOrderBakeKey("alb1", false), "alb1");
        assert.equal(withSetOrderBakeKey("alb1", true), "alb1:ro0");
        assert.deepEqual(stripSetOrderBakeKey("alb1:ro0"), { bakeKey: "alb1", keepOrder: true });
        assert.deepEqual(stripSetOrderBakeKey("alb1"), { bakeKey: "alb1", keepOrder: false });
        assert.equal(wantKeepOrder(false), true, "reorder:false means keep the operator's order");
        assert.equal(wantKeepOrder(true), false);
        assert.equal(wantKeepOrder(undefined), false, "arranging is the default");
    });

    it("composes after the continuous suffix and only with it", () => {
        assert.equal(
            composeBakeKey("alb1", { continuous: true, keepOrder: true }),
            "alb1:xf6:bm1:cm1:ro0",
        );
        assert.equal(
            composeBakeKey("alb1", { beatmatch: true, keepOrder: true }),
            "alb1:xf6:bm1",
            "only a continuous mix arranges, so only it can keep an order",
        );
    });
});
