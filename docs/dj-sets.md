# DJ sets (crossfaded Listen bakes)

A VRChat video player is one stream, so a set has to be mixed before it is
minted. A Listen bake can now overlap adjacent tracks instead of butting them
together, and the capability URL plays as one continuous set.

Issue: [#141](https://github.com/introVRt-Lounge/vrchat-jellyfin/issues/141).

## Using it

The mint modal shows **DJ join: crossfade tracks into one continuous set** for
any bake with more than one track, including the
[mix cart](listen-mix-cart.md). The ordered track list is whatever the bake
already uses - cart order, album order, Instant Mix order, or genre radio
order.

The bake routes take the same option:

```jsonc
POST /listen/cart/stream              { "ttlHours": 24, "trackIds": ["..."], "crossfade": true, "beatmatch": true }
POST /albums/:albumId/stream          { "ttlHours": 24, "crossfade": true }
POST /albums/:albumId/mix             { "ttlHours": 24, "seed": "...", "count": 20, "crossfade": 8 }
POST /music/:libraryId/genres/:genre/mix  { "ttlHours": 24, "seed": "...", "crossfade": true }
```

`crossfade: true` takes the operator default overlap; a number sets the overlap
in seconds (1-20). Anything else bakes hard cuts, exactly as before. Single
track bakes ignore the flag.

`beatmatch: true` tempo-matches adjacent tracks before the overlap (see below).
It implies a crossfade, so it works on its own.

## What the join actually does

A fixed-length fade between two arbitrary points still sounds like a radio
edit, so the bake does the three things a DJ does first:

1. **Cue past the dead air.** `silencedetect` finds head and tail silence and
   the mix seeks past it. A 6 s fade into 4 s of album run-out is a gap, not a
   join. A track that would be trimmed below 1 s is left alone.
2. **Match level.** `ebur128` measures R128 integrated loudness and true peak
   per track; each track gets a static gain toward the target. This is Traktor
   and rekordbox Auto Gain: gain, not compression. Modern masters sit near
   0 dBTP, so a true-peak limiter (`alimiter`, -1 dBTP) sits on the mix bus and
   catches the overshoot instead of the gain being capped away.
3. **Fade equal-power.** `acrossfade` with `c1=qsin:c2=qsin`, so the middle of
   the overlap keeps its level rather than dipping.

Each overlap is capped at 45% of the shorter neighbour, so a short interlude
cannot be swallowed by the join. The cover art switches at the middle of each
overlap, while the two tracks are level with each other; the MilkDrop HUD
playlist gets the same compressed timeline.

## Beat matching

A crossfade between unmatched tempos still sounds like a radio edit, so
`beatmatch: true` stretches the incoming track onto the tempo already playing
([#142](https://github.com/introVRt-Lounge/vrchat-jellyfin/issues/142)).

Tempo analysis runs in `src/audio/beatmatch.ts` rather than through librosa or
madmom, so the image keeps exactly one audio dependency. Per track: decode
three 30 s windows to mono PCM, take a half-wave-rectified spectral-flux onset
envelope, then score candidate tempos by autocorrelation under a log-normal
prior centred on 125 BPM - the classic Ellis estimator. The windows have to
agree before a track is stretched; a track whose windows disagree, or whose
periodicity is weak, plays at its own tempo rather than onto a guess.

Matching rules:

- Each incoming track is matched to the tempo currently playing, so the set
  tempo drifts gradually instead of stacking one large stretch onto track one.
- Half and double time count as matched, the way a DJ reads the same grid: an
  85 BPM track sits under a 170 BPM set untouched.
- Nothing is stretched more than 8%. Past that the track changes character, so
  it plays unmatched instead.
- `atempo` does the stretch, so pitch is preserved. A matched track sounds
  faster, not transposed.

Stretching changes a track's length, so the overlap, cover timing, and set
length are all computed from the stretched durations.

Verified against a known time-stretch: re-analysing a track pushed through
`atempo=1.05` reads its tempo back 1.05x higher, within 1.2%. End to end, with
a 99.5 BPM track into a 107.8 BPM one, the rendered incoming track measures
99.5 BPM with beatmatch on and 107.8 BPM with it off.

Still open, and the reason a cross-genre join can still sound abrupt: phrase
and downbeat alignment, so the switch lands on a bar boundary rather than
wherever the overlap happens to start. That needs a stronger beat tracker than
an autocorrelation peak. Published work on where to put the switch point:
[Automatic Detection of Cue Points for DJ Mixing](https://arxiv.org/pdf/2007.08411)
and [Cue Point Estimation using Object Detection](https://arxiv.org/pdf/2407.06823).

## Caching

The bake key carries the overlap (`mix5:<album>:<seed>:<count>:xf6`), so a DJ
join never reuses a hard-cut bake of the same tracks, and two different
overlaps stay separate capability URLs. Beat matching adds `:bm1` and the
visual suffix composes on top (`...:xf6:bm1:viz2`). The bake job unwraps them
in that order.

## Operator env

| Variable | Default | Effect |
|---|---|---|
| `CROSSFADE_SECONDS` | `6` | Overlap used by `crossfade: true` (clamped 1-20) |
| `DJ_TARGET_LUFS` | `-14` | Auto gain target (accepted range -30 to -5) |

Beat matching adds about 0.6 s per track of tempo analysis on top of the
loudness probe.

## Bake time

Measured on the dev box with two tracks, 15.9 minutes of audio:

| Stage | Hard cut | DJ join |
|---|---|---|
| Loudness probe (per track) | - | 1.7 s |
| Crossfade render | - | 0.7 s |
| Stills plus mux | 27.0 s | 34.5 s |

A DJ join costs roughly 30% more encode time plus about 1.7 s per track of
analysis. It stays far cheaper than the alternative the issue measures against -
pasting each album separately - because the operator still waits on exactly one
bake and pastes exactly one URL.
