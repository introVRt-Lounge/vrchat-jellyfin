# Listen brainstorm

Listen today is a paste desk: latest 20 albums, search the rest, bake one album into one still-art H.264/AAC MP4, mint a capability URL (`/v/<id>`). VRChat video players take one pasted URL. Unity wants a direct MP4. AVPro can also play YouTube watch URLs, HLS, and untrusted hosts when the guest enabled that setting. Each guest may load one new video URL every five seconds, globally.

This doc is the map. Pick paths. Do not treat the whole list as one milestone.

## Constraint

The player is the bottleneck. The winning move is almost always: bake first, paste once.

```mermaid
flowchart LR
  search["Search or latest 20"] --> local["Jellyfin files"]
  search --> request["Lidarr request"]
  search --> yt["YouTube hit"]
  local --> bake["One MP4 bake"]
  request --> jelly["Arrives in Jellyfin"]
  yt --> acquire["yt-dlp style acquire"]
  acquire --> jelly
  jelly --> bake
  bake --> paste["VRChat paste URL"]
  yt --> avpro["AVPro watch URL"]
```

## Inventory

### Collection we already have

- Collapse album clones by MusicBrainz release plus track count. Keep the fattest copy.
- Bake a single track, a side, a full album, a playlist, a Jellyfin Instant Mix, or the next dozen tracks that fit a vibe.
- Chapter ticks in the MP4 so people can skip tracks inside one file.
- Gapless bake, ReplayGain, 44.1 kHz AAC, 720p still-art as the default Quest-safe cut.
- Ken Burns cover, lyrics as burned-in karaoke, or a second lyric surface for people who want to sing.
- Prefer a complete copy when an older rip is short.
- Recently played, resume-from-track, remint after the capability URL expires.
- Artist, genre, decade, and late-night radio. A mix is a radio neighborhood. Album or artist radio uses ListenBrainz similar artists and a cap on tracks from any one artist. Genre radio uses the ListenBrainz tag seed (`GET /1/lb-radio/tags`). The seed album or genre can start the mix, and tracks from any one artist stay capped the way ListenBrainz radio caps recordings per artist. Jellyfin Instant Mix is a random draw from the album's genre tags, which is too broad for radio. Listen can start a mix from a chosen genre as well as from an album.
- Duplicate-aware search: one Enigma MCMXC card with copy count, track count, and year.
- Music videos already in the library as a Listen sibling of Watch.
- Audiobooks, DJ mixes, and live tapes that already live in the music library, treated as long-form albums.

### Lidarr as the want desk

Lidarr is already running. Empty local search can become a request: MusicBrainz lookup, monitor the album, fire `AlbumSearch`, then ping when Jellyfin sees the files and auto-bake the stream. Wanted/missing becomes a lounge coming-soon shelf.

Kill test: if request-to-paste takes hours, this is a library desk. Show ETA, queue position, and a placeholder radio mix while the files land.

### YouTube and Spotify

YouTube is the total-selection path. Two open routes:

- **YouTube paste:** AVPro plays a `youtube.com/watch` URL. Listen searches, copies the official watch URL, and the room uses AVPro.
- **YouTube acquire:** location shift. Search finds the YouTube hit, an existing yt-dlp-style acquire lands the audio or video in the library, Jellyfin sees it, Listen bakes the same MP4 paste URL. Unity players, visual bake, Instant Mix, and prebaked sets all work on that file. This is the same acquire habit already used off this desk.

YouTube terms still name download and rebroadcast outside the personal-view grant. The operator decision is that acquire is a location shift of a path already in use, then the shipped bake desk. Keep acquire private to this lounge desk. Do not publish a public rip front door.

Spotify user terms grant personal non-commercial access and forbid redistributing Content. User guidelines forbid ripping, recording, broadcasting, or making Content available to the public. Developer streaming is Premium, approved devices, and no stream-ripping. Unapproved restream of Spotify into VRChat stays closed.

Spotify can still be a discovery and request signal: search a track, map it to MusicBrainz, check the local library, else send it to Lidarr or YouTube acquire. The official Spotify app stays the place people hear Spotify.

### DJ, mix, radio

Live two-deck mixing inside one pasted URL does not work. The player is one stream.

- Pre-baked sets: pick tracks, crossfade in ffmpeg, mint one MP4. Shipped - see [dj-sets.md](dj-sets.md).
- Radio station: a rolling bake, or an Icecast/HLS stream AVPro can hold, refreshed as a new URL when the hour turns. Respect the five-second URL budget.
- Two AVPro decks in a custom world, volume envelopes in Udon, AudioLink on both. That is world work. Late joiners and the rate limit will fight it.
- BPM and key tags, harmonic-mix suggestions, a 45-minute climb from 110 to 128 BPM.
- Stem karaoke from local demucs on files we already own: vocal-off bake, original bake.
- Discord request line: paste a title, the desk bakes or queues it.
- Sleep mix, afterparty mix, last Friday's set.

### Visualizers

Two layers:

- Burned into the MP4: each concatenated track shows that track's album art at the track boundary, then later spectrum, showcqt, waveform, or cover-reactive particles. Every Unity player sees it. Keep 720p for Quest. A mix bake changes the still when the concatenated track changes.
- In-world AudioLink: AVPro speaker into AudioLink, shaders on the room and on avatars, VR Stage Lighting, ProTV adapters. Unity player plus a 2D source is the simpler AudioLink path. 3D wants AVPro.

Burned-in visualizer for paste-anywhere. AudioLink for a Listen world we actually decorate.

### Social and lounge ops

- Now playing in Discord when a stream is minted.
- Group queue: everyone adds albums, one bake concatenates the night.
- Vote skip by baking the next request as a new URL.
- Explicit filter, kids-hour filter, no 12-minute krautrock before 22:00.
- Capability URLs with TTL, remint button, revoke.
- Quest cut and PCVR cut of the same bake.
- Lyrics overlay, tracklist overlay, you are 3 of 15.
- Concert mode: album bake plus a looping visualizer world.

### Outlandish, still grounded

- A Listen world that is a record shop: latest 20 on the wall, search terminal, request booth wired to Lidarr.
- OSC from the world back to the desk: pick album in VR, mint, load player.
- Audience-reactive bake: crowd energy from Discord reactions picks the next Instant Mix seed.
- Generative visualizer from the actual FFT of our file, unique per album, cached.
- Needle-drop stingers between Watch titles and Listen sets.
- A local LLM DJ that only talks about files we own.
- Spatial club: four baked streams, four rooms, one five-second load scheduler.
- Archive.org, Jamendo, and ccMixter as extra legal shelves next to Lidarr.
- A weekly new-arrivals radio baked every night from the latest 20, always ready to paste.

## Paths

Each path is a pickable direction. Mix them. Sequence still matters: Desk first if the catalog stays a landfill.

| Path | What it ships | Depends on | Kill criterion |
|------|---------------|------------|----------------|
| **Desk** | Collapse duplicate albums, bake a single track, album and genre radio, remint, duplicate-aware search | Shipped Listen | If people still cannot find a complete album in two searches, Desk is unfinished |
| **Want** | Empty search opens Lidarr lookup, queue, Discord ready ping, optional auto-bake | Desk search, Lidarr API | Request-to-paste measured in hours with no ETA |
| **YouTube paste** | Search copies an official watch URL and tells the room to use AVPro | AVPro worlds | Nobody uses it because lounge worlds are Unity-only |
| **YouTube acquire** | yt-dlp-style acquire into the library, then the same bake and paste URL | Desk bake | Acquire is flaky, wrong video, or slower than Lidarr for titles we can actually get on disk |
| **Signal** | Spotify or MusicBrainz title maps to have / request / YouTube acquire, never Spotify playback | Want or YouTube acquire | Mapping misses more often than Lidarr lookup by hand |
| **Sets** | Pre-baked mixes, genre radio, nightly latest-20 radio, Discord request line | Desk bake | Mix bake slower than just pasting the album |
| **Visual bake** | Per-track cover in a concatenated mix, then spectrum or waveform burned into the MP4 | Desk bake | Quest playback stutters or people mute the picture anyway |
| **Lounge ops** | Discord now-playing, group queue, explicit/hour filters | Desk mint | Discord noise with no extra pastes |
| **Listen world** | AudioLink club, record-shop walls, OSC mint from VR | Desk URLs, a world project | World never ships, paste desk still does the real work |
| **Live decks** | Two AVPro players, Udon mixer, five-second load scheduler | Listen world | Sync and late-join failures in a real instance |
| **Open shelves** | Archive.org, Jamendo, ccMixter as extra legal sources | Desk bake | Catalog too thin or licenses too messy for lounge paste |
| **Closed** | Spotify restream | None | Terms. Do not implement |

```mermaid
flowchart TD
  now["Shipped Listen: latest 20, search, album bake"]
  desk["Desk: clones, track bake, album and genre radio, remint"]
  want["Want: Lidarr request desk"]
  yt["YouTube paste: AVPro watch URL"]
  acquire["YouTube acquire: yt-dlp style into the library"]
  signal["Signal: Spotify or MusicBrainz to have, request, or acquire"]
  sets["Sets: prebaked mixes, genre radio, nightly radio"]
  visual["Visual bake: per-track cover, then spectrum"]
  ops["Lounge ops: Discord, queue, filters"]
  world["Listen world: AudioLink, OSC, record shop"]
  decks["Live decks: two AVPro players"]
  shelves["Open shelves: Archive.org, Jamendo, ccMixter"]
  closed["Closed: Spotify restream"]

  now --> desk
  desk --> want
  desk --> sets
  desk --> visual
  desk --> ops
  desk --> yt
  desk --> acquire
  want --> signal
  acquire --> signal
  acquire --> sets
  acquire --> visual
  desk --> world
  world --> decks
  desk --> shelves
  signal -.-> closed
```

## Suggested first pick

**Desk**, then **Want**. That turns Listen from a working album MP4 into a desk. **YouTube acquire** is the total-selection path that still ends in a Unity-safe MP4. **YouTube paste** is the cheap AVPro shortcut when the world already plays watch URLs.

Cheapest falsification: one YouTube hit acquired into the library, then the existing album bake. If that file pastes and plays in a Unity world, acquire is real. If the room only uses AVPro watch URLs, paste is enough and acquire can wait.

## Current library notes

Search for Enigma MCMXC still returns fourteen rows, including blank covers, short copies, and Bonus Disc clones. The catalog is large and uneven. Latest-20 plus search is the right default. Collapse is the next Desk job.
