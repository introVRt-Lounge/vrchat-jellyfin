const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const {
    initialPlayState,
    projectPositionSec,
    applyHostCommand,
    shouldApplyState,
} = require("../dist/watchTogether/playState");

describe("Watch Together playState", () => {
    it("projects position while playing and holds while paused", () => {
        const t0 = 1_000_000;
        let state = initialPlayState(t0);
        assert.equal(state.paused, true);
        assert.equal(projectPositionSec(state, t0 + 5000), 0);

        state = applyHostCommand(state, { type: "play" }, t0);
        assert.equal(state.paused, false);
        assert.equal(projectPositionSec(state, t0 + 2500), 2.5);

        state = applyHostCommand(state, { type: "pause" }, t0 + 2500);
        assert.equal(state.paused, true);
        assert.equal(state.positionSec, 2.5);
        assert.equal(projectPositionSec(state, t0 + 10000), 2.5);
    });

    it("seek updates position and bumps rev; guests ignore stale rev", () => {
        const t0 = 2_000_000;
        let state = applyHostCommand(initialPlayState(t0), { type: "play" }, t0);
        const rev1 = state.rev;
        state = applyHostCommand(state, { type: "seek", positionSec: 42 }, t0 + 100);
        assert.equal(state.positionSec, 42);
        assert.ok(state.rev > rev1);
        assert.equal(shouldApplyState(rev1, state), true);
        assert.equal(shouldApplyState(state.rev, state), false);
    });

    it("resync snaps projected position without changing pause flag", () => {
        const t0 = 3_000_000;
        let state = applyHostCommand(initialPlayState(t0), { type: "play" }, t0);
        state = applyHostCommand(state, { type: "resync" }, t0 + 4000);
        assert.equal(state.paused, false);
        assert.equal(state.positionSec, 4);
        assert.equal(state.atServerMs, t0 + 4000);
    });

    it("rejects negative seek", () => {
        const state = initialPlayState(0);
        assert.equal(applyHostCommand(state, { type: "seek", positionSec: -1 }), null);
    });
});
