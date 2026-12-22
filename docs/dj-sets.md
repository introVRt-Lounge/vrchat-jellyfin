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
POST /listen/cart/stream              { "ttlHours": 24, "trackIds": ["..."], "continuous": true }
POST /albums/:albumId/stream          { "ttlHours": 24, "crossfade": true }
POST /albums/:albumId/mix             { "ttlHours": 24, "seed": "...", "count": 20, "crossfade": 8 }
POST /music/:libraryId/genres/:genre/mix  { "ttlHours": 24, "seed": "...", "crossfade": true }
```

`crossfade: true` takes the operator default overlap; a number sets the overlap
in seconds (1-20). Anything else bakes hard cuts, exactly as before. Single
track bakes ignore the flag.

`beatmatch: true` tempo-matches adjacent tracks before the overlap (see below).
It implies a crossfade, so it works on its own.

`continuous: true` mixes the set the way a DJ does - out of one track's core
and into the next track's core, on a phrase boundary, with intros and outros
cut. It implies both of the above.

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

## Continuous mix

Crossfading track edges still joins an outro to an intro, so the energy drops
at every transition even when the fade and the tempo match are both right. A
DJ never does that: they mix out of one track's core and into the next
track's core, on a phrase boundary. `continuous: true` does the same
([#191](https://github.com/introVRt-Lounge/vrchat-jellyfin/issues/191)).

`src/audio/djStructure.ts` follows the three rules in Zehren et al.,
[Automatic Detection of Cue Points for DJ Mixing](https://arxiv.org/pdf/2007.08411):

1. **Novelty** - band-split onset flux (kick, body, hats), loudness and a
   folded chroma, aggregated per beat into a self-similarity matrix read with
   a Gaussian-tapered checkerboard kernel. Peaks are section boundaries.
2. **Sections** - candidates have to sit on the 4-bar grid, whose phase is
   chosen to explain the novelty peaks. Dance music is 4/4 in phrases of
   powers of two bars, so every four bars can begin a section.
3. **Salience** - the following phrase has to stand on its own. The test runs
   on loudness, kick-band onsets **and** tonal energy, because a trance intro
   still has a loud kick: only the harmonic feature separates a drums-only
   intro from a section that can hold the floor.

The beat grid comes from an Ellis dynamic-programming beat tracker rather than
a fixed grid, so it follows the tempo drift that would otherwise slide a
six-minute track out of alignment.

From those, per track:

- **Cue-in** is one phrase *before* the first section that stands on its own,
  so the fade-in completes exactly as that section lands. Zehren et al. note a
  DJ switches four to eight bars before the next track shows any novelty.
- **Cue-out** is the last 4-bar boundary that still has a whole phrase of core
  behind it and ahead of it, so the outro is cut.
- **Transition length** is 32 beats - one dance-music phrase, the length
  measured in real DJ mixes by
  [Mix-To-Track Subsequence Alignment](https://arxiv.org/pdf/2008.10267) - or
  16 beats for a short track.

The first track keeps its intro and the last keeps its outro, because a set
has to start and end somewhere. A track whose structure cannot be read falls
back to the edge-joined behaviour rather than failing the bake.

Measured on three trance tracks at 136 BPM, the same set both ways:

| | Worst half-second near the join | Dip below set median |
|---|---|---|
| Edge-joined (crossfade plus beatmatch) | -20.8 dB | 13.3 dB |
| Continuous mix | -7.7 dB | 0.2 dB |

Every transition in that set landed on the 4-bar grid, and the set came out
68 seconds shorter than the edge-joined version - the intros and outros that
were cut.

Still open: harmonic (key) compatibility and track ordering, and bass-swap EQ
through the transition. Ordering stays whatever the cart or the mix gives.
[Cue Point Estimation using Object Detection](https://arxiv.org/pdf/2407.06823)
is the current learned approach if the rule-based cue points ever need to
improve.

## Caching

The bake key carries the overlap (`mix5:<album>:<seed>:<count>:xf6`), so a DJ
join never reuses a hard-cut bake of the same tracks, and two different
overlaps stay separate capability URLs. Beat matching adds `:bm1`, a
continuous mix adds `:cm1`, and the visual suffix composes on top
(`...:xf6:bm1:cm1:viz2`). `composeBakeKey` builds that order and the bake job
unwraps it in reverse.

## Operator env

| Variable | Default | Effect |
|---|---|---|
| `CROSSFADE_SECONDS` | `6` | Overlap used by `crossfade: true` (clamped 1-20) |
| `DJ_TARGET_LUFS` | `-14` | Auto gain target (accepted range -30 to -5) |

Beat matching adds about 0.6 s per track of tempo analysis on top of the
loudness probe. A continuous mix adds a further full-track structural pass of
roughly 3 s per track.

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
