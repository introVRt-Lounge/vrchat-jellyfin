/** Server-canonical play state for Watch Together sessions. */

export type WatchPlayState = {
    positionSec: number;
    paused: boolean;
    rate: number;
    atServerMs: number;
    rev: number;
};

export function initialPlayState(nowMs: number = Date.now()): WatchPlayState {
    return {
        positionSec: 0,
        paused: true,
        rate: 1,
        atServerMs: nowMs,
        rev: 0,
    };
}

/** Projected media position at server time `tMs`. */
export function projectPositionSec(state: WatchPlayState, tMs: number): number {
    if (state.paused || state.rate === 0) {
        return Math.max(0, state.positionSec);
    }
    const elapsedSec = Math.max(0, (tMs - state.atServerMs) / 1000) * state.rate;
    return Math.max(0, state.positionSec + elapsedSec);
}

export type HostCommand =
    | { type: "play"; atServerMs?: number }
    | { type: "pause"; positionSec?: number; atServerMs?: number }
    | { type: "seek"; positionSec: number; atServerMs?: number }
    | { type: "resync"; atServerMs?: number };

/**
 * Apply a host command. Returns null if the command is invalid.
 * Always bumps `rev`. Captures wall clock at apply time unless overridden.
 */
export function applyHostCommand(
    prev: WatchPlayState,
    cmd: HostCommand,
    nowMs: number = Date.now(),
): WatchPlayState | null {
    const at = typeof cmd.atServerMs === "number" ? cmd.atServerMs : nowMs;
    const rev = prev.rev + 1;

    switch (cmd.type) {
        case "play": {
            const positionSec = projectPositionSec(prev, at);
            return { positionSec, paused: false, rate: 1, atServerMs: at, rev };
        }
        case "pause": {
            const positionSec =
                typeof cmd.positionSec === "number" && Number.isFinite(cmd.positionSec)
                    ? Math.max(0, cmd.positionSec)
                    : projectPositionSec(prev, at);
            return { positionSec, paused: true, rate: 1, atServerMs: at, rev };
        }
        case "seek": {
            if (!Number.isFinite(cmd.positionSec) || cmd.positionSec < 0) {
                return null;
            }
            return {
                positionSec: cmd.positionSec,
                paused: prev.paused,
                rate: 1,
                atServerMs: at,
                rev,
            };
        }
        case "resync": {
            const positionSec = projectPositionSec(prev, at);
            return {
                positionSec,
                paused: prev.paused,
                rate: 1,
                atServerMs: at,
                rev,
            };
        }
        default:
            return null;
    }
}

/** Guests ignore broadcasts with rev <= last applied. */
export function shouldApplyState(lastRev: number, incoming: WatchPlayState): boolean {
    return incoming.rev > lastRev;
}
