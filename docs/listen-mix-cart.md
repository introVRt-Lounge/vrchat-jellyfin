# Listen mix cart

## Why this is here

Listen could bake a whole album or a generated radio mix. A hand-picked set — these
twelve tracks, in this order — had no home. The mix cart is that running order: add
tracks from an album or from track search, reorder them, then bake the order into one
`/v/:id` capability URL for the VRChat video player.

Out of scope on purpose: crossfades, beatmatching, harmonic climb, live decks
(issues #141, #142, #144). The cart hands an ordered track list to the existing bake
path and stops there.

## The order is the data

A cart bake key carries its track ids:

```
cart1:<trackId>,<trackId>,…           still-art bake
cart1:<trackId>,<trackId>,…:viz2      with MilkDrop visuals (#149)
```

Nothing about a cart lives in server state. Three consequences worth knowing:

- **Reuse is free.** Baking the same order twice hits the existing capability instead
  of re-encoding — `findReusableBake` already matches on the key.
- **A cart is a value, not a session.** It travels in a link (`?cart=id,id,id`) or in a
  POST body, so a cart can be handed to somebody else or built by a script.
- **Reordering makes a different mix.** `cart1:a,b` and `cart1:b,a` are distinct keys,
  because the order is the point.

Ceiling: 100 tracks (`CART_MAX`, matching radio's `MIX_MAX`). Each cart track gets its
own still, the same as radio mixes — a cart usually spans albums.

## UI

| Where | What |
|-------|------|
| Album page | **Add to cart** per track, **Add album to mix cart** for the whole record |
| Listen library page | Track search results with **Add to cart**, plus **Paste or import a tracklist** (written list or an `.m3u` drop) |
| Summary bar (all Listen pages) | Track count, total runtime, **Review & record**. Holds no rows — editing happens in the editor |
| Review & record | Cue sheet, cover contact sheet, reuse banner, reorder, **Record this tape** |

### Review as proof

Recording is slow and one-way, so the review screen is a proof to check rather than a
warning to dismiss:

- **Cue sheet** — each track with the offset it starts at (`0:00`, `3:42`, `7:42`) and, since
  the player has no seeking, the wall-clock end: *If you start now, it ends at 23:14*. A set
  with any unknown track length says the end time is a guess instead of inventing one.
- **Contact sheet** — the exact stills, in order, as the room will see them.
- **Already recorded** — `GET /listen/cart/reuse` runs before the record button, so an order
  that already exists offers its live link instead of implying a fresh encode.
- **Runtime ceiling** — one bake caps at `CART_MAX_RUNTIME_MS` (4 hours) as well as 100
  tracks, because ten long tracks outweigh a hundred short ones.

Reorder works three ways for three contexts: drag on desktop, tap-to-pick-up then
tap-a-row-to-drop on touch, and move-to-top / move-to-end for long jumps. Every mutation is
undoable once.

### After recording

- The silence skip is stated, not buried: *Recorded without "Interlude" — it was silence.*
- Expiry reads in clock terms: *Anyone with this link can play it until Tuesday 23:40.*
- **Kill this link** revokes early via `POST /streams/:id/revoke`, deleting the capability and
  its file. That route sits outside `/v/*` deliberately — `/v/*` is Cloudflare Access bypass so
  VRChat can fetch it, and a revoke there would be callable by anyone holding the link.

The cart lives above the routes (`client/MixCartContext.tsx`) and is mirrored to
`localStorage`, so building a cart across an album page and a search does not lose it.

## API (people and agents use the same endpoints)

All three sit behind Cloudflare Access on the UI host, like the rest of the mint
surface. Track ids are Jellyfin item ids.

### `POST /listen/cart/resolve`

Written tracklist → ordered track ids. Post either free `text` (one track per line,
`Artist - Title`; set-list numbering and timestamps are stripped) or an explicit
`queries` array. `libraryId` is optional and scopes the search to one music library.

`text` also accepts an exported **M3U / M3U8** playlist — the kind rekordbox, Serato,
foobar2000 and VLC produce. It is detected by its `#EXTM3U` header or `#EXTINF:` lines, and
only the titles are read: a file path describes someone else's disk, so paths and other
directives are ignored. The UI takes one by drop or file pick; both post it here as text.

```bash
curl -X POST https://host/listen/cart/resolve \
  -H 'Content-Type: application/json' \
  -d '{"text":"01. Burial - Archangel\nBoards of Canada - Roygbiv [04:12]"}'
```

```json
{
  "tracks": [{ "itemId": "…", "name": "Archangel", "artist": "Burial", "query": "Burial - Archangel" }],
  "unmatched": ["Boards of Canada - Roygbiv"]
}
```

Lines that do not clear the match floor come back in `unmatched` rather than being
bent onto the nearest track. A long paste is searched a few lines at a time (bounded
pool) so a 100-line list answers well inside Cloudflare's ~100s origin timeout, while
selection stays in written order.

### `GET /listen/cart/tracks?ids=a,b,c`

Ids → ordered track rows. Rehydrates a shared cart link, and lets a caller confirm what
a cart actually contains before baking.

### `GET /listen/cart/reuse?ids=a,b,c`

Has this exact order already been recorded under this render profile? Returns
`{ reused: false }` or `{ reused: true, proxyId, recordedAt, expiresAt }`. Accepts the same
`visualize` and `crossfade` parameters as the bake, since those are part of a bake's identity.

### `POST /streams/:id/revoke`

Kill a capability before its TTL: deletes the proxy record and its baked file, and marks the
ledger entry revoked.

### `GET /listen/ledger/recent?limit=20`

Automatic history, newest first. See the ledger section below.

### `POST /listen/cart/stream`

The posted order → one baked MP4 behind a capability URL.

```bash
curl -X POST https://host/listen/cart/stream \
  -H 'Content-Type: application/json' \
  -d '{"trackIds":["…","…"],"ttlHours":24,"visualize":false}'
```

Responds `202` with an audio job (`statusUrl`, poll `GET /albums/jobs/:jobId`) or `200`
with a reused capability. TTL rules are the shared ones in
[capability-urls.md](capability-urls.md).

A cart takes the same DJ options as any other bake, and each one composes into
the bake key so a different combination is a different capability:

| Field | Key | Effect |
|---|---|---|
| `crossfade` | `:xf6` | Overlap the joins instead of hard cutting |
| `beatmatch` | `:bm1` | Align the grids so the beat holds across a join |
| `continuous` | `:cm2` | Phrase-aligned cue points - a continuous set, not outro into intro |
| `reorder` | `:ro0` | Let the analysis choose the running order rather than keeping yours |
| `visualize` | `:viz2` | Render MilkDrop visuals instead of cover art |

`beatmatch` and `continuous` need the DJ analyser; `visualize` needs a visual
baker. What happens when either is unavailable is set out in
[dj-sets.md](dj-sets.md) - in short, the bake degrades rather than failing.

### Text tracklist to one VRChat URL

```
POST /listen/cart/resolve   → ordered ids (+ anything the library is missing)
POST /listen/cart/stream    → jobId
GET  /albums/jobs/:jobId    → proxyId → https://host/v/<proxyId>
```

## The bake ledger

Every bake is recorded automatically — album, track, radio, genre, and mix cart alike —
because recording happens in the job lifecycle rather than at each route. Nothing asks the
user to save anything.

**An entry records the manifest, not just the request.** A bake key names the order that was
*asked for*; silent tracks are dropped during the encode, so an entry stores `requested`,
`recorded`, and `skipped` separately. Without that split the history would lie about itself.

**Entries outlive their capability.** When a link expires or is killed, the row stays and
explains itself (`live` / `expired` / `revoked` / `failed`) instead of leaving a bare 404, and
offers to record the same order again. Status is derived at read time from `expiresAt`, so a
stored row never goes stale.

The **Recent tapes** shelf on the Listen library page shows what a tape was, how many
tracks actually made it, when it was recorded, how much life the link has left, and whether it
carried visuals or crossfades — with copy, kill, and *Edit this order* (which refills the cart,
since the entry already holds the running order).

Reuse and the ledger cannot disagree: liveness comes from the capability record in both cases,
and the ledger only adds what it remembers on top.

| Setting | Default |
|---------|---------|
| `LISTEN_LEDGER_PATH` | `listen-ledger.json` beside `PROXY_STORE_PATH` |
| Retained entries | 200 (`LEDGER_MAX_ENTRIES`) |

### Named sets

A name is what turns a tape into a set you keep — "sleep", "afterparty", "last Friday".
Naming is a label on a ledger entry rather than a separate store, which has one consequence
worth stating plainly: **a named set is never pruned**. History rolls over at
`LEDGER_MAX_ENTRIES` unnamed tapes, and naming one exempts it, because naming is the act of
saying "keep this". Clearing the name lets it age out again.

Recalling a set records the same running order through the ordinary bake path, so it mints the
same kind of capability URL as any other mix — and an unchanged order hits the reuse fast path
instead of re-encoding.

| Endpoint | Purpose |
|----------|---------|
| `POST /listen/ledger/:id/name` | `{ "name": "afterparty" }` to name, `{ "name": "" }` to clear |
| `GET /listen/ledger/recent?named=true` | Named sets only |

## Where the code is

| Concern | File |
|---------|------|
| Bake key, id/query normalising, tracklist parsing + matching | `src/audio/listenCart.ts` |
| Cue times, runtime totals, runtime cap | `src/audio/listenCue.ts` |
| Bake history | `src/audio/listenLedger.ts`, `client/components/RecentTapesShelf.tsx` |
| Render profile in the bake key (one helper for bake + reuse) | `src/audio/bakeReuse.ts` (`composeBakeKey`) |
| Tracklist → tracks against the library (search injected) | `src/audio/listenCartResolve.ts` |
| Cart key → tracks at bake time | `src/audio/albumStream.ts` (`resolveBakeSource`) |
| Routes | `src/webserver/index.ts` |
| Cart state | `client/MixCartContext.tsx` |
| Dock, paste box | `client/components/MixCartPanel.tsx`, `MixCartPastePanel.tsx` |
| Tests | `test/listenCart.test.js` |
