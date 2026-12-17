# Watch Together Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.
>
> **Planning issue:** [#99](https://github.com/introVRt-Lounge/vrchat-jellyfin/issues/99) (this document closes planning).
> **Implementation:** [#101](https://github.com/introVRt-Lounge/vrchat-jellyfin/issues/101) — do not implement runtime in the planning PR.
>
> Public product plan path: `docs/watch-together.md` (not `docs/plans/` — that tree is estate-private on other repos).

**Goal:** Let an Access-authenticated visitor create a web Watch Together session for one movie or episode, mint a join URL that entitles guests to watch that title without a Jellyfin login, and let one host resync playback for everyone — web only.

**Architecture:** Extend the existing capability-URL media model (`/v/:id` via `ProxyManager`) with a session row, an Access-bypass join page (`/w/:sessionId`), a separate host secret for control, and a server-canonical WebSocket control plane. Import OpenWatchParty / Syncplay sync ideas; do not ship the OpenWatchParty Jellyfin plugin (it requires every guest to have a Jellyfin account).

**Tech Stack:** Express (existing), `ws` (new control plane), React/HeroUI mint UI (existing), HTML5 `<video>` (+ hls.js when media is a fan-out playlist), JSON persistence beside the proxy store.

---

## 1. Product summary

### What ships

1. Host (Discord Access) opens **Share**, picks **Watch Together** (not VRChat mint), then common fields (version, subtitles, TTL).
2. App returns a **host URL** immediately; **join URL** only once HLS is playable.
3. Guests open the join URL in a browser, watch that title, and follow host play/pause/seek/resync.
4. Guests never log into Jellyfin and never pass Cloudflare Access.

### Non-goals (v1)

- VRChat world, native app, or Discord bot surfaces
- Guest playback control, host transfer, chat, queue, episode auto-advance
- Guests browsing the library
- Embedding or deploying OpenWatchParty

### Why not OpenWatchParty wholesale

[OpenWatchParty](https://openwatchparty.com/) is the closest Jellyfin-native SOTA (JSON WebSocket rooms, host play/pause/seek, scheduled `target_server_ts`, invite tickets). Its FAQ requires every participant to have an account on the same Jellyfin server. That contradicts the operator ask. This plan **imports** OWP control-plane patterns and Syncplay latency/ignore-on-the-fly ideas, and **reuses** this app's W3C capability-URL media model ([docs/capability-urls.md](capability-urls.md)).

---

## 2. User journeys

### Create (Access-gated)

1. Host browses Movies / TV as today and opens the mint / subtitle modal for an item.
2. Chooses **Watch Together** (alongside today's "mint stream URL" paths).
3. Picks TTL with the existing duration select (default `PROXY_TTL_MS`).
4. Server mints:
   - one media capability (`ProxyManager.createProxy` → `/v/{streamId}`), or a seekable fan-out playlist when falsification requires it
   - one session id (`sessionId`, 192-bit)
   - one host secret (`hostSecret`, 192-bit)
5. UI shows:
   - **Host immediately:** `https://{host}/w/{sessionId}/host?host={hostSecret}` (opens prepare pie while HLS bakes)
   - **Join only when playable:** `https://{host}/w/{sessionId}` (withheld until fan-out head-start / mediaUrl binds)
   - **Expires …** (same clock as the bound stream)

### Join (no Access, no Jellyfin)

1. Guest opens the join URL.
2. Page loads the Watch Together player shell (Access Bypass).
3. Client opens WebSocket, authenticates with session capability only (guest role).
4. Client sets `<video>` (or HLS) `src` from the session's bound media URL.
5. Client applies server-canonical playstate; soft-corrects small drift.

### Host control / resync

1. Host opens the host URL once; browser stores `hostSecret` in an HttpOnly cookie scoped to `/w/{sessionId}` (strip secret from the address bar after first load).
2. Host play / pause / seek emits WebSocket commands; server updates canonical state and broadcasts with a target server timestamp.
3. **Resync everyone** forces a hard seek to the canonical position for all members (ignore stale guest state).
4. Guest local scrub is allowed for personal catch-up but is overwritten on the next host command or Resync.

### Leave / expire / revoke

| Event | Effect |
|-------|--------|
| Tab close | Member leaves WS room; session continues |
| TTL expiry | Session 410; WS closed; bound `/v` deleted |
| Host Revoke | Immediate delete session + `ProxyManager.deleteProxy(streamId)` |
| Remint host link | New `hostSecret`; old secret rejected; join URL unchanged |

---

## 3. Sync model

### Canonical state (server-owned)

```ts
type WatchPlayState = {
  positionSec: number;
  paused: boolean;
  rate: number; // normally 1
  atServerMs: number; // when positionSec was true
  rev: number; // monotonic; clients ignore stale rev
};
```

Projected position at server time `t`:

`positionSec + ((t - atServerMs) / 1000) * rate` while playing; hold while paused.

### Transport

- **WebSocket** JSON at `/ws/watch/{sessionId}` (add `ws` package; none present today).
- Bidirectional: host commands in, state broadcasts out.
- Reject SSE as primary (one-way). Reject WebRTC SFU for v1 control plane (overkill).

### Message sketch

| Type | Who | Purpose |
|------|-----|---------|
| `hello` | client | `{ role: "guest" }` or `{ role: "host", hostSecret }` |
| `hello_ok` | server | `{ playState, mediaUrl, title, expiresAt, participantCount }` |
| `play` / `pause` / `seek` | host | update canonical state; broadcast |
| `resync` | host | force hard seek + current paused flag for all |
| `state` | server | canonical `WatchPlayState` + optional `targetServerMs` |
| `error` | server | `NOT_HOST`, `EXPIRED`, `REVOKED`, `ROOM_FULL`, … |

### Drift correction (guests only)

Import OpenWatchParty / Syncplay habits. **Host is the authority and must never apply room `state` to local media** — re-applying own broadcasts causes seek storms that look like ~2 fps.

1. Ping/pong to estimate server clock offset (guests).
2. Soft-correct with `playbackRate` when drift is under ~1.5s (guests).
3. Hard seek when drift is large, on host `seek`, or on `resync` (guests).
4. Suppress feedback loops: applying a room `state` must not re-emit host commands; host `seeked` is debounced and ignored while applying.
5. hls.js: `enableWorker`, `capLevelToPlayerSize`, `capLevelOnFPSDrop`, sane `maxBufferLength` / `backBufferLength` (VOD, not LL-HLS).

### Resync meaning (locked)

**Resync** is an explicit host action that snaps every participant to the server-canonical position and play/pause flag. Continuous host play/pause/seek still applies between resyncs. Guests cannot control the room in v1.

---

## 4. Capability / auth model

### Layers

| Layer | What | Who mints | Lifetime | After |
|-------|------|-----------|----------|-------|
| Join capability | `/w/{sessionId}` | Access host create | Session TTL | 404/410 |
| Host capability | `hostSecret` (query → HttpOnly cookie) | Same create | Session TTL; rotatable | Commands rejected |
| Media capability | `/v/{streamId}` (or fan-out playlist URL) | Bound at create | Same TTL | 404; revoke deletes |
| Access JWT | Cloudflare Discord | Host only | Short-lived CF | Re-login to create/revoke from UI |
| Jellyfin SDK | Server-side | App process | Process-managed | Guests never see it |

### Create gate

- `POST` create remains behind Access + existing Jellyfin-ready checks (same class as `POST /i/:id`).
- Guests never call create.

### Enforcement

- Join page and WS guest role require only a live session id.
- Host commands require valid `hostSecret` for that session.
- Media GETs continue to authorize solely via `/v/:id` possession (existing model).
- Soft cap: **8** concurrent WS members per session (`ROOM_FULL`).

### Cloudflare Access (ops)

| Path | Access policy |
|------|----------------|
| `/` mint UI, create API | Allow Discord (existing) |
| `/v/*` | Bypass + Everyone (existing) |
| `/share` | Bypass (existing OG) |
| `/w/*` | **New** Bypass + Everyone |
| `/ws/watch/*` | **New** Bypass + Everyone (WebSocket Upgrade) |

Document Bypass changes in deploy notes; coordinate like the original `/v/*` accepted-risk path.

---

## 5. Media path: reuse `/v/:id`

### Locked default

Session create calls the same mint path as today's stream links:

- `ProxyManager.createProxy(itemId, proxyOptions, ttlMs)`
- Store `streamId` on the session row
- Player uses `GET /v/{streamId}`

Do **not** invent a second media token system.

### Seek / multi-viewer risk

`GET /v/:id` for Jellyfin video pipes upstream headers; only baked audio explicitly sets `Accept-Ranges`. Browser seek may fail on progressive proxy streams. Group (3+) viewing already has OCI HLS fan-out for VRChat mint UX ([docs/handoffs/2026-10-15-fanout-decisions.md](handoffs/2026-10-15-fanout-decisions.md)).

**Implementation rule:**

1. Spike seek on `/v/:id` in Chrome (falsification test A).
2. If seek fails or N concurrent `/v` viewers melt origin, bind Watch Together sessions to a **ready** fan-out VOD playlist URL instead (hls.js in the player).
3. Kill-criteria: if neither path seeks reliably, do not ship continuous seek sync — ship play/pause + Resync that reloads from a seekable source, or pause the feature.

### Item scope

One Jellyfin item (movie or single episode) fixed at create. Episode change = new session.

---

## 6. API / storage sketch

### Persistence

- File: `WATCH_TOGETHER_STORE_PATH` (default `./data/watch-together.json`)
- Same atomic JSON pattern as [`src/jellyfin/proxy/proxyStore.ts`](../src/jellyfin/proxy/proxyStore.ts)
- Survive container restart within TTL

### Session record (illustrative)

```ts
type WatchSession = {
  id: string; // sessionId
  hostSecretHash: string; // store hash, not raw secret
  itemId: string;
  streamId: string; // ProxyManager id, or playlist URL marker
  mediaKind: "proxy" | "fanout";
  mediaUrl: string; // /v/... or https://...m3u8
  title: string;
  createdAt: string;
  ttlMs: number;
  revokedAt?: string;
  playState: WatchPlayState;
  createdByDiscordId?: string; // from Access JWT when present
};
```

### HTTP (illustrative)

| Method | Path | Auth | Purpose |
|--------|------|------|---------|
| `POST` | `/api/watch-together` | Access + Jellyfin ready | Create session; body `{ itemId, ttlHours, subtitleStreamIndex?, mediaSourceId? }` |
| `GET` | `/w/:sessionId` | Capability (Bypass) | Player shell |
| `POST` | `/api/watch-together/:id/revoke` | Access host **or** hostSecret | Revoke |
| `GET` | `/api/watch-together/:id` | session id (Bypass) | Public metadata for player bootstrap (no host secret) |

Exact route names may match repo conventions at implement time; behavior above is normative.

---

## 7. Threat notes

Aligned with [W3C Good Practices for Capability URLs](https://www.w3.org/TR/capability-urls/) and existing [docs/capability-urls.md](capability-urls.md):

- HTTPS only; high-entropy ids (≥120 bits; match 192-bit `/v` ids).
- `Referrer-Policy: no-referrer` on `/w/*`.
- No third-party scripts on the join page that can read `location.href`.
- Rate-limit WS `hello` and `/v` by IP.
- Identical 404/410 for unknown vs revoked sessions.
- Log hashed id prefixes only (extend `safeLog` habits).
- Join URL leak grants watch, not control; host URL leak grants control — treat like a password.
- Discord / OG for `/w/*`: static card or no-unfurl; do not embed the stream URL or autoplay media in previews.
- Capability URLs are high exposure risk (history, referrers, shorteners); TTL + revoke are mandatory, not optional polish.

---

## 8. Estate / product constraints

- OOS personal lounge product (`introVRt-Lounge/vrchat-jellyfin`).
- UI host remains Cloudflare Access; public paths are deliberate Bypass exceptions.
- Do not start host previews with production `JELLYFIN_DEVICE_ID=jellyfin-vrchat`.
- Do not edit the shared dirty checkout; use the issue worktree / branch.
- Web only for this feature — in-world paste URLs remain the existing `/v` mint path.

---

## 9. Open questions (resolved defaults)

| Question | Locked default | Revisit if |
|----------|----------------|------------|
| Guest Jellyfin accounts? | No | Policy allows temp Jellyfin users → reconsider OWP |
| Host transfer? | No in v1 | Operators ask for it after first ship |
| Max participants | 8 | Fan-out media + measured WS load |
| Create without Access? | No — create stays Access | Explicit operator change |
| Chat / reactions | No | Separate issue |
| Continuous Syncplay democracy | No — single host | Product change |

---

## 10. Cheapest falsification tests (before build)

| ID | Test | Pass | Fail → |
|----|------|------|--------|
| A | Mint `/v/:id` for a real movie; `<video src>` in Chrome; seek scrub | Seek works | Spike fan-out HLS + hls.js before sync UI |
| B | WebSocket Upgrade on lounge host with Access Bypass path | WS connects end-to-end | Fix Traefik/CF first; do not invent long-poll unless Upgrade is permanently blocked |
| C | Three concurrent `/v` viewers ~2 minutes | Origin CPU/egress acceptable | Require fan-out media for Watch Together create |

**Steelman / kill-criteria:** If seekable guest playback cannot be proven (A) within a short spike, pause implementation and reconsider temporary Jellyfin accounts + OpenWatchParty instead of shipping a broken HTML5 sync UX.

### Results (2026-12-17, `vrchat-dev`)

| ID | Verdict | Evidence |
|----|---------|----------|
| A | **FAIL** | Progressive `/v` returns `Accept-Ranges: none` and ignores `Range` (Jellyfin transcode). `static=true` returns **206** + byte ranges but serves MKV (not Chrome `<video>`). |
| B | **PASS (edge)** | `Upgrade: websocket` on Bypass `/v/*` reaches Express (**404** app body, not Access **302/403**). Full **101** needs `/ws/watch/*` Bypass app at deploy. |
| C | **PASS** | Three concurrent `/v` clients ~2 minutes, zero hard errors, p50 latency ~0.2s. |

**Locked media decision:** Watch Together create prefers **OCI HLS fan-out + hls.js**. Progressive `/v` remains for VRChat mint, not HTML5 seek sync.

---

## 11. Acceptance criteria (implementation issue)

1. Access user creates a session for one movie/episode; receives join URL + host URL; no Jellyfin credentials shown to anyone.
2. Guest on join URL watches that title in-browser without Access or Jellyfin login.
3. Host play/pause/seek updates all connected guests within ~1s under normal LAN/WAN.
4. Host **Resync** snaps all guests to canonical position even after local guest scrub.
5. TTL expiry and host revoke stop join page, WS, and bound media.
6. Leaking join URL does not grant host control.
7. Automated tests cover session mint/join authz, host-only commands, expiry/revoke, and a sync state machine unit test.
8. Docs update Access Bypass checklist for `/w/*` and `/ws/watch/*`.

---

## 12. Suggested implementation task order

### Task 1: Seek / media spike (falsification A–C)

**Files:** spike notes under `docs/handoffs/`; no feature UI yet.

Prove media path before building sync UI.

### Task 2: Session store + create/revoke API

**Files:**

- Create: `src/watchTogether/sessionStore.ts`, `src/watchTogether/types.ts`
- Modify: `src/webserver/index.ts` (create/revoke routes)
- Test: `test/watchTogetherSession.test.js`

TDD: mint session binds `ProxyManager` proxy; revoke deletes both; expiry 410.

### Task 3: WebSocket control plane

**Files:**

- Create: `src/watchTogether/wsServer.ts`, `src/watchTogether/playState.ts`
- Modify: HTTP server listen attachment for `ws`
- Test: `test/watchTogetherSync.test.js`

Host-only commands; guest reject; rev monotonicity; resync broadcast.

### Task 4: Join player page (Access Bypass)

**Files:**

- Create: client watch route / shell under `client/` (match SPA conventions)
- Modify: Cloudflare/ops docs for `/w/*` Bypass
- Test: SPA path allowlist tests if applicable

### Task 5: Mint UI entry

**Files:**

- Modify: `client/components/SubtitleModal.tsx` (or sibling) — Watch Together action, copy join/host URLs, revoke

### Task 6: Access Bypass + deploy notes

**Files:** deploy / AGENTS / capability docs; verify Bypass with curls (no secrets printed).

### Task 7: E2E smoke

Two browsers: host + guest; play/pause/seek/resync; revoke; confirm 410.

---

## 13. References

- Issue [#99](https://github.com/introVRt-Lounge/vrchat-jellyfin/issues/99) (planning)
- Issue [#101](https://github.com/introVRt-Lounge/vrchat-jellyfin/issues/101) (implementation)
- [docs/capability-urls.md](capability-urls.md)
- [OpenWatchParty architecture](https://openwatchparty.com/technical/architecture/) / [protocol](https://openwatchparty.com/technical/protocol/) / [FAQ](https://openwatchparty.com/product/faq/)
- [Syncplay protocol](https://syncplay.pl/about/protocol/)
- [W3C Good Practices for Capability URLs](https://www.w3.org/TR/capability-urls/)
- [Web-SyncPlay](https://github.com/Web-SyncPlay/Web-SyncPlay) (room control + presence patterns)
- Local mint: `POST /i/:id`, `GET /v/:id` in `src/webserver/index.ts`
- Fan-out decisions: [docs/handoffs/2026-10-15-fanout-decisions.md](handoffs/2026-10-15-fanout-decisions.md)
