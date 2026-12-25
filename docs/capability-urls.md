# Capability stream URLs

Public `/v/:id` links are **capability URLs** (W3C TAG finding): possession of the URL is authorization to stream that item until expiry. They compensate for Cloudflare Access Bypass+Everyone on `/v/*` (required for VRChat bare HTTPS GET).

Album Listen mints use the same `/v/:id` path. Those records point at a baked MP4 under `AUDIO_BAKE_DIR` (see [Bake storage](#bake-storage)). After the URL TTL the file is deleted with the capability. Remint from the album page.

Hand-picked sets mint the same way: the **mix cart** carries its running order in the bake key and posts it to `POST /listen/cart/stream`. Spec: [docs/listen-mix-cart.md](listen-mix-cart.md).

**Watch Together** adds Access-bypass join/host pages (`/w/*`) and a WebSocket control plane (`/ws/watch/*`). Guest media prefers **OCI HLS fan-out** (seekable); progressive `/v/:id` is not seekable for HTML5 scrub (see falsification spike). Spec: [docs/watch-together.md](watch-together.md).

### Cloudflare Access Bypass checklist (Watch Together)

| Path | Policy | Notes |
|------|--------|-------|
| `/v/*` | Bypass + Everyone | Existing VRChat mint |
| `/w/*` | **New** Bypass + Everyone | Join + host player shells + `GET /w/:id/session` bootstrap JSON |
| `/ws/watch/*` | **New** Bypass + Everyone | WebSocket Upgrade (hostname Access app, not Worker destination) |
| `POST /api/watch-together` | Allow (Access) | Create / revoke stay Access-gated |

Coordinate Bypass apps like the original `/v/*` accepted-risk path. Spike proved Upgrade headers already reach Express on `/v/*` Bypass.

## Auth lifecycle

| Layer | What | Lifetime | After expiry |
|-------|------|----------|--------------|
| Capability id | Path segment `/v/{id}` (192-bit `crypto.randomBytes` / base64url) | **Per URL** at mint time (default `PROXY_TTL_MS` = 24h; admins may choose longer up to `PROXY_TTL_MAX_MS`) | **No refresh.** Remint via Access-gated `POST /i/:id` in the UI. |
| Jellyfin session | Server-side SDK token used when proxying | Managed by this process | Retried on startup; mint/stream return 503 until ready |

HMAC query params are **not** required: the path token already has high entropy. Optional HMAC would lengthen VRChat-pasted URLs without materially reducing enumeration risk.

## Choosing duration (mint UI)

The subtitle / mint modal offers a **URL lifetime** select (24h, 3d, 7d, 14d, 30d by default).

- Default selection = `PROXY_TTL_MS`.
- Longer options are stored on that capability record (`ttlMs` in the proxy store).
- Optional gate: set `STREAM_URL_EXTENDED_ROLE_IDS` to Discord role snowflakes (comma-separated). When set, minting beyond the default requires Access JWT claim `roles:<DISCORD_GUILD_ID>` to include one of those IDs. When unset, anyone who already passed Access may pick longer TTLs.
- Success UI shows **Expires …** — after that time `/v/:id` 404s; remint.

## Persistence

- File: `PROXY_STORE_PATH` (default `./data/proxies.json`)
- Each entry may include `ttlMs`; legacy rows without it use global `PROXY_TTL_MS`
- Survives container restart within that URL's TTL
- Mount a volume in compose so Watchtower recreates do not drop active links

## Bake storage

An hour of visualised mix is about 1.7 GB, so bakes do not belong on the
system disk. `AUDIO_BAKE_DIR` says where they go; unset, they land in
`audio-bakes/` beside `PROXY_STORE_PATH`, which is where they used to pile up
inside the `/data` volume. Compose binds the host side through
`AUDIO_BAKE_HOST_DIR`, and each stack needs its own directory.

The app owns that directory. A bake is deleted when its capability is revoked,
when the hourly cleaner finds it expired, and now when it is loaded from the
store already expired - that last case is the one that leaked, because a
capability that lapsed while the container was down was dropped from the store
with the MP4 left behind. On startup, once the store is loaded and nothing can
be rendering, anything left in the bake directory that no live capability
points at is deleted too, which collects files whose record was lost
altogether. Only `.mp4` files and job work directories are touched, so a
mistyped `AUDIO_BAKE_DIR` cannot eat a media folder.

### Moving the bake directory on a live install

A capability record keeps the absolute path its bake was written to, so
pointing `AUDIO_BAKE_DIR` somewhere new does not move the files that already
exist. Those older URLs keep serving: a bake is served if it resolves inside
either the configured directory or the legacy `audio-bakes/` beside
`PROXY_STORE_PATH`, and refused otherwise, which is what stops a record naming
something that is not a bake at all. Nothing new is written to the legacy
directory, and the startup sweep never deletes outside the configured one -
each leftover goes when its own capability expires and the app unlinks it by
the path it recorded. Keep the old directory mounted until the longest
outstanding TTL has passed, then it is empty and can go.

## Operator env

```
PROXY_STORE_PATH=/data/proxies.json
AUDIO_BAKE_DIR=/bakes
AUDIO_BAKE_HOST_DIR=/mnt/drives/backup2_1tb/vrchat-jellyfin-bakes
PROXY_TTL_MS=86400000
PROXY_TTL_MAX_MS=2592000000
# Optional: restrict extended durations to these Discord role IDs
# STREAM_URL_EXTENDED_ROLE_IDS=1104016475150352565
DISCORD_GUILD_ID=
JELLYFIN_AUTH_RETRIES=30
JELLYFIN_AUTH_RETRY_MS=5000
```
