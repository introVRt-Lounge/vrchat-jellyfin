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
| Listen library page | Track search results with **Add to cart**, plus **Paste a tracklist** |
| Cart dock (all Listen pages) | Running order, track count + total duration, drag or arrow-key reorder, remove, **Copy cart link**, **Bake this mix** |

The cart lives above the routes (`client/MixCartContext.tsx`) and is mirrored to
`localStorage`, so building a cart across an album page and a search does not lose it.

## API (people and agents use the same endpoints)

All three sit behind Cloudflare Access on the UI host, like the rest of the mint
surface. Track ids are Jellyfin item ids.

### `POST /listen/cart/resolve`

Written tracklist → ordered track ids. Post either free `text` (one track per line,
`Artist - Title`; set-list numbering and timestamps are stripped) or an explicit
`queries` array. `libraryId` is optional and scopes the search to one music library.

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

### `POST /listen/cart/stream`

The posted order → one baked MP4 behind a capability URL.

```bash
curl -X POST https://host/listen/cart/stream \
  -H 'Content-Type: application/json' \
  -d '{"trackIds":["…","…"],"ttlHours":24,"visualize":false}'
```

Responds `202` with an audio job (`statusUrl`, poll `GET /albums/jobs/:jobId`) or `200`
with a reused capability. `visualize: true` routes the bake through the lumibake
visualizer; TTL rules are the shared ones in [capability-urls.md](capability-urls.md).

### Text tracklist to one VRChat URL

```
POST /listen/cart/resolve   → ordered ids (+ anything the library is missing)
POST /listen/cart/stream    → jobId
GET  /albums/jobs/:jobId    → proxyId → https://host/v/<proxyId>
```

## Where the code is

| Concern | File |
|---------|------|
| Bake key, id/query normalising, tracklist parsing + matching | `src/audio/listenCart.ts` |
| Tracklist → tracks against the library (search injected) | `src/audio/listenCartResolve.ts` |
| Cart key → tracks at bake time | `src/audio/albumStream.ts` (`resolveBakeSource`) |
| Routes | `src/webserver/index.ts` |
| Cart state | `client/MixCartContext.tsx` |
| Dock, paste box | `client/components/MixCartPanel.tsx`, `MixCartPastePanel.tsx` |
| Tests | `test/listenCart.test.js` |
