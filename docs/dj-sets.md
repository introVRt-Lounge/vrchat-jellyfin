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
POST /listen/cart/stream              { "ttlHours": 24, "trackIds": ["..."], "crossfade": true }
POST /albums/:albumId/stream          { "ttlHours": 24, "crossfade": true }
POST /albums/:albumId/mix             { "ttlHours": 24, "seed": "...", "count": 20, "crossfade": 8 }
POST /music/:libraryId/genres/:genre/mix  { "ttlHours": 24, "seed": "...", "crossfade": true }
```

`crossfade: true` takes the operator default overlap; a number sets the overlap
in seconds (1-20). Anything else bakes hard cuts, exactly as before. Single
track bakes ignore the flag.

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

Not yet done, and the reason a cross-genre join can still sound abrupt: tempo
matching and phrase-aligned cue points. That is
[#142](https://github.com/introVRt-Lounge/vrchat-jellyfin/issues/142) - beat
grid plus downbeat detection, time-stretch, and mixing on a bar boundary.
Published work on where to put the switch point:
[Automatic Detection of Cue Points for DJ Mixing](https://arxiv.org/pdf/2007.08411)
and [Cue Point Estimation using Object Detection](https://arxiv.org/pdf/2407.06823).

## Caching

The bake key carries the overlap (`mix5:<album>:<seed>:<count>:xf6`), so a DJ
join never reuses a hard-cut bake of the same tracks, and two different
overlaps stay separate capability URLs. The visual suffix composes on top
(`...:xf6:viz2`).

## Operator env

| Variable | Default | Effect |
|---|---|---|
| `CROSSFADE_SECONDS` | `6` | Overlap used by `crossfade: true` (clamped 1-20) |
| `DJ_TARGET_LUFS` | `-14` | Auto gain target (accepted range -30 to -5) |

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
