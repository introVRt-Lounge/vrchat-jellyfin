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
POST /listen/cart/stream              { "ttlHours": 24, "trackIds": ["..."], "continuous": true, "reorder": false }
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
cut. It implies both of the above, and it arranges the running order from key,
tempo and energy. `reorder: false` keeps the order as given.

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

## Beat matching and the continuous mix

`beatmatch: true` stretches each incoming track onto the tempo already playing.
`continuous: true` also cuts intros and outros and switches on a phrase
boundary, so the set plays as one mix rather than a row of tracks joined at
their edges.

Both need the **DJ analyser**, a small LAN service
(`scripts/dj-analyze-server.py`) in the same shape as the lumibake visual
baker. The analysis is not ours:

| Job | Library |
|---|---|
| Beats and downbeats | [madmom](https://github.com/CPJKU/madmom) `DBNDownBeatTrackingProcessor` (RNN + DBN) |
| Key | librosa chroma against Krumhansl-Schmuckler profiles, mapped to the Camelot wheel |
| Per-beat loudness | librosa `feature.rms` |
| Time stretch | the `rubberband` filter, already in the bundled ffmpeg |

This replaced an in-house FFT, onset envelope, autocorrelation tempo search,
Ellis beat tracker and Foote novelty curve (#201). The reason is concrete: that
code read two tracks **2.1 BPM apart** as both "136 BPM", and a 1.5% tempo error
puts the two kicks over 200 ms apart by the end of a 32-beat transition.

### Why the grid is fitted, not measured

madmom's DBN runs at 100 fps, so beat times land on a 10 ms grid and the raw
intervals alternate (430 / 440 / 450) around the true period. Taking a median
of those intervals rounds two different tempos to the same number. A
least-squares fit of beat index to time, taken locally around each cue point,
recovers the period to a fraction of a millisecond - and a uniform grid is what
a deck plays anyway.

### How a join is built

1. Fit each track's grid locally around its cue point. A fit residual above
   30 ms means the tracker followed something loose, and that track keeps its
   own tempo rather than being stretched onto a guess.
2. Stretch the incoming track so its fitted period equals the one already
   playing, capped at 8%. Half and double time count as matched.
3. Place the incoming cue-in downbeat on the outgoing cue-out downbeat. Equal
   periods plus a shared downbeat means the grids coincide for the whole
   transition, so misalignment is bounded by the fit residual - single-digit
   milliseconds - instead of accumulating across the phrase.
4. Transition over 32 beats, one phrase, the length measured in real DJ mixes
   by [Mix-To-Track Subsequence Alignment](https://arxiv.org/pdf/2008.10267).

Cue points follow the three rules in Zehren et al.,
[Automatic Detection of Cue Points for DJ Mixing](https://arxiv.org/pdf/2007.08411):
a switch point sits at a novelty boundary, on the downbeat starting a 4-bar
period, with the following phrase able to stand on its own. Cue-in lands one
phrase **before** the first such section, so the fade completes as that section
arrives - the phrase before it is usually the drums-only intro, which is exactly
what a DJ mixes in under the outgoing track. The first track keeps its intro and
the last keeps its outro.

### Key

Every track gets a key and a Camelot position. Without this the bake happily put
A minor into D# minor - 8A into 2A, a tritone apart and the worst pairing there
is. A join more than a lift apart is flagged `!key` in the bake log; two steps
round the wheel is the recognised energy-boost move rather than a clash, so it
passes quietly.

## Running order

A continuous mix arranges the selection rather than playing the order it was
handed ([#203](https://github.com/introVRt-Lounge/vrchat-jellyfin/issues/203)).
If the analysis can tell which pairs mix, it should put them next to each other;
that is what a DJ does to a crate before touching the decks.

Each ordered pair scores out of 100, following the shape used by
[dj-set-builder](https://github.com/michaelchacko2-hue/dj-set-builder) (MIT):

| Term | Points | Notes |
|---|---|---|
| Key | 40 | Same Camelot position or relative major/minor full marks, one step 35, two steps 20, further 0 |
| Tempo | 30 | Scaled to the 8% stretch limit; half and double time count as the same grid |
| Energy | 30 | Rewards a set that builds, in dB of R128 loudness so two tracks are actually comparable |
| Same artist back to back | -20 | |
| Same song or a remix of it | -40 | Titles are compared with remix and edit markers stripped |

Choosing the order is then a maximum-weight Hamiltonian path over those scores:
exact by Held-Karp up to twelve tracks, nearest-neighbour plus 2-opt above that,
so a hundred-track cart stays fast. A set already in a good order is returned
unchanged, and tracks whose key or tempo could not be read are placed without
blocking the rest.

The bake log records what it chose, for example:

```
DJ order job=... order 155.16->228.25 3:D#major@105 4:A#major@134.463 2:Aminor@114.418 ...
```

`reorder: false` plays the operator's order exactly, clashes and all, and gets
its own bake key (`...:cm1:ro0`) so the two stay separate capability URLs.

## Bass swap

Two basslines playing across each other is mud, which is why a DJ hands the low
end over in one move rather than fading it. A continuous mix does the same.

The render splits each track at 180 Hz with a fourth-order crossover and runs
two parallel chains:

- **Highs** cross equal-power (`acrossfade` with `qsin`), as before.
- **Lows** cross at unity (`c1=nofade:c2=nofade`), because a per-track gain
  window already decides which single track owns them. The low end therefore
  never doubles and never dips.

Each track owns the low end from the middle of the transition it came in on to
the middle of the transition it leaves on, with a 0.35 s move at each edge. The
first track owns them from the start and the last never gives them up.

The window is a per-frame `volume` expression rather than a runtime command.
`asendcmd` can only target a filter by class in this ffmpeg - naming an instance
is accepted and then silently ignored - so one command would have swapped every
track in the graph at once.

Measured on a render where each track carries its own test tone, the outgoing
bassline drops and the incoming one arrives together at the hand-over, while a
plain fade keeps both. Absolute separation in that measurement is limited to
about 12 dB by the probe's own bandpass skirt, not by the mix.

A continuous mix is therefore `:cm2`; `:cm1` bakes from before the swap are
still recognised so existing capability URLs keep playing.

## Caching

The bake key carries the overlap (`mix5:<album>:<seed>:<count>:xf6`), so a DJ
join never reuses a hard-cut bake of the same tracks, and two different
overlaps stay separate capability URLs. Beat matching adds `:bm1`, a
continuous mix adds `:cm2`, a kept running order adds `:ro0`, and the visual
suffix composes on top (`...:xf6:bm1:cm2:ro0:viz2`). `composeBakeKey` builds
that order and the bake job unwraps it in reverse.

## Operator env

| Variable | Default | Effect |
|---|---|---|
| `CROSSFADE_SECONDS` | `6` | Overlap used by `crossfade: true` (clamped 1-20) |
| `DJ_TARGET_LUFS` | `-14` | Auto gain target (accepted range -30 to -5) |
| `DJ_ANALYZE_URL` | - | DJ analyser base URL; required by `beatmatch` and `continuous` |
| `DJ_ANALYZE_URLS` | - | Comma-separated ring, tried in order like `LUMIBAKE_BAKE_URLS` |
| `DJ_ANALYZE_TOKEN` | - | Bearer token shared with the analyser |
| `DJ_ANALYZE_CONCURRENCY` | 2 per healthy host | Tracks analysed at once, capped at 12 |
| `DJ_GRID_STORE_PATH` | `dj-grids.db` beside `PROXY_STORE_PATH` | Where analysed beat grids are kept |
| `AUDIO_BAKE_DIR` | beside `PROXY_STORE_PATH` | Where finished MP4s land. An hour of visuals is ~1.7 GB, so point this at a disk with room (#217) |
| `LUMIBAKE_BAKE_URLS` | - | Comma-separated ring of visual bakers |
| `LUMIBAKE_PROBE_OFF` | unset | Set to disable preset screening in the baker |
| `LUMIBAKE_PROBE_LUMA_MAX` / `_CLIP_MAX` / `_CHROMA_MAX` | `150` / `0.20` / `20` | Preset rejection thresholds, tunable without a rebuild |

The analyser ships as its own image, published alongside the app image on
every push to master. Running one takes no Python setup at all:

```bash
docker run -d --name dj-analyze --restart unless-stopped \
  -p 8768:8768 -e DJ_ANALYZE_TOKEN=... -v dj-analyze-cache:/cache \
  ghcr.io/introvrt-lounge/vrchat-jellyfin-dj-analyze:master
```

`docker-compose.yml` and `docker-compose.prod.yml` define that service, so
those deployments get one without doing anything. `docker-compose.local.yml`
does not: it runs with `network_mode: host`, where `dj-analyze` would not
resolve, so point `DJ_ANALYZE_URL` at a real address there. The image is
built for amd64 only - on arm64, use the from-source path below.

Set `DJ_ANALYZE_TOKEN`. With it empty the analyser serves anyone who can reach
it, and one request costs about 90 seconds of CPU.

To add a second host, run the command above on it and list both in
`DJ_ANALYZE_URLS`:

```
DJ_ANALYZE_URLS=http://dj-analyze:8768,http://192.168.86.79:8768
```

Building madmom from source still works if you would rather not use Docker:

```bash
pip install --no-build-isolation git+https://github.com/CPJKU/madmom.git
pip install librosa soundfile
DJ_ANALYZE_TOKEN=... python3 scripts/dj-analyze-server.py
```

It binds 8768 by default, deliberately clear of the lumibake visual baker on
8766 so one host can carry both.

## Analyse the library once

Analysis is the slow half of a bake. Two hours of audio is the best part of
twenty minutes before anything renders, and the analyser's own cache cannot
help: it is keyed on the normalised WAV bytes, so a bake has to download,
decode and normalise a track before it can find out the answer already exists.

So grids are kept in a SQLite store next to the other Listen state, keyed by
Jellyfin item id. A bake looks there first and only analyses what is missing.
Pre-warm a whole library and bakes start rendering immediately:

```bash
curl -X POST http://localhost:4000/music/<libraryId>/dj-prewarm   # starts, returns 202
curl http://localhost:4000/music/<libraryId>/dj-prewarm           # progress
curl -X DELETE http://localhost:4000/music/<libraryId>/dj-prewarm # stop
```

It spreads across the analyser ring exactly as a bake does, and it is resumable
by construction rather than by bookkeeping: each finished track is written to
the store, and the next pass only looks at what the store does not have.
Interrupting it costs at most the track in flight.

Staleness is checked against the track's runtime, because that is the only
identity Jellyfin gives us without fetching the file - and a lookup that costs
a download would defeat the point. Replacing a file with one of a different
length re-analyses it; replacing it with one of identical length does not.
Bump `ANALYZER_VERSION` in `src/audio/djGridStore.ts` to discard every grid.

| Variable | Default | Meaning |
|---|---|---|
| `DJ_GRID_STORE_PATH` | `dj-grids.db` beside `PROXY_STORE_PATH` | Where grids are kept |

The analyser also caches by content hash, which is what makes a 20-track set viable: the first
analysis of a track costs about a minute, every later one is instant. Without an
analyser configured the bake routes answer 503 for `beatmatch` and `continuous`,
the way they already do for the visual baker.

### Spreading the load

Analysis costs roughly **9 seconds of wall clock per minute of audio**, so a
20-track mix is about two hours of audio and close to twenty minutes against a
single host. The set is analysed in one pass, several tracks at a time, pulled
off a shared queue and spread across every healthy endpoint in
`DJ_ANALYZE_URLS` - a slow host simply takes fewer tracks rather than holding
up the set.

Adding hosts is what makes it quick. Running more jobs on one host does not:
measured on a 12-core box, two at a time moved throughput from 9.0 to 8.3
seconds per minute of audio, because the RNN already uses the cores. Three
analyser hosts turn that twenty minute wait into roughly seven.

`DJ_ANALYZE_CONCURRENCY` overrides the default of two per healthy host, capped
at twelve.

Beat matching and the continuous mix add one analyser call per track - about a
minute per track the first time, then cached.

## Bake time

Measured in production, not on a dev box. All times are wall clock from the
job being accepted to the capability being minted.

| What | Tracks | Audio | Time |
|---|---|---|---|
| Album, cover art | 15 | 1:00:27 | 2.6 min |
| Album, MilkDrop visuals | 15 | 1:00:27 | 6.7 min |
| Album, MilkDrop visuals | 21 | - | 5.5 min |
| Genre mix, crossfade + beat match + continuous, cold analysis | 20 | ~2 h | 11.7 min |

Visuals roughly double an hour-long album. The genre-mix figure is the
expensive case because nothing was analysed yet: analysis costs about nine
seconds of wall clock per minute of audio, which on two hours of music is most
of that eleven minutes. Once a track is in the grid store it costs nothing, so
the same set rebakes far faster - see "Analyse the library once".

## When a dependency is missing

None of the three services a DJ bake leans on is reliably up, so none of them
is allowed to cost the operator a finished mix.

| Unavailable | What happens |
|---|---|
| ListenBrainz tag radio | The pool is built from the local library alone and the window reports `tagRadioUnavailable`, because the same seed can then pick a different tracklist (#212) |
| Visual bakers | The audio is already mixed, so the bake falls through to the cover-art render and the job carries a `warning` naming what was dropped - amber in the dialog, distinct from the red that means the bake failed (#216) |
| DJ analyser, with grids already stored | Nothing is called at all. A pre-warmed set bakes with the analyser switched off (#210) |
| DJ analyser, with some tracks new | The misses are skipped rather than failing the bake, and the stored grids carry the mix (#210) |

A visual bake used to die at five minutes regardless: the baker sends no
response header until the MP4 is finished, and Node's global `fetch` is undici,
whose `headersTimeout` is 300 s. Any album longer than about ten minutes was
therefore impossible, while the short ones used for testing always passed. The
call now goes through node-fetch, which has no such cap (#216).

## Unusable presets

Two MilkDrop failure modes reached finished tapes. One washes the frame to
near-white so the HUD cannot be read; the other is full-saturation colour
speckle at pixel scale, which h264 cannot carry because chroma is subsampled -
it arrives as a mess and takes the HUD with it.

These cannot be screened offline, which was tried first. The presets are
audio-reactive: the one that failed on a real track measured `clip=0.021`
against pink noise and `clip=0.310` against the music it actually ran with, so
a sweep of the whole library would have passed it. The baker instead samples
each track's opening twice a second and swaps a preset that fails most of six
samples, up to four attempts (heavygee/lumibake#57). It costs about 0.2% of the
frame loop.

## Where bakes live

`AUDIO_BAKE_DIR` decides. Unset, it sits beside the JSON stores, which on a
compose deployment means inside the `/data` volume - the wrong disk for
gigabyte files (#217).

Bakes are collected in two places. A capability that expires while the process
is running has its file unlinked; a capability that lapsed while the container
was down used to have its record dropped and its MP4 orphaned forever, so a
sweep now runs once at startup and deletes anything in the bake directory that
no live capability points at (#220). It only ever touches `.mp4` files and
job-id-shaped work directories, and never runs on a timer - mid-render the
output exists with no capability minted yet.

Moving `AUDIO_BAKE_DIR` on a live install is safe: existing capabilities name
the old path and are still served from there, because containment is checked
against both the configured directory and the legacy one (#222). Deletion is
still confined to the configured directory.

## What is not built yet

| | |
|---|---|
| #218 | A live frame from the renderer while a visual bake runs. Six minutes of blank progress bar is how two unusable presets reached a finished hour-long mix before anyone saw them |
| #219 | Publishing HLS to OCI as the bake renders, which would remove the local gigabyte file and make the partial playable - subsuming both #217 and #218 |
| heavygee/lumibake#56 | The Windows baker round-trips every frame through system memory. At 1280x720 that is 64% of the frame loop plus a CPU core in libswscale; the Linux path already keeps it on the GPU. Worth roughly 3x Windows throughput |
