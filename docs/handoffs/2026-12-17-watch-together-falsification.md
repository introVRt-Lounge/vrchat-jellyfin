# Watch Together falsification A–C (2026-12-17)

Spike before sync UI. Host: `vrchat-dev.introvrtlounge.com` (device `jellyfin-vrchat-dev`). Title: *Bah, Humduck!: A Looney Tunes Christmas* (progressive mint via localhost `POST /i/:id` inside container).

## Results

| ID | Test | Verdict | Evidence |
|----|------|---------|----------|
| A | Mint `/v/:id`; seek scrub / Range | **FAIL** | `GET` and `Range: bytes=1MiB…` both return **200** with `Accept-Ranges: none`; body always starts with the same `ftypisom` prefix. Browser seek cannot work on this progressive path. |
| B | WebSocket Upgrade on Access Bypass | **PASS (edge)** | `Upgrade: websocket` on `GET /v/…` reaches Express origin (**404** app body, not Access **302/403**). Full **101** needs `/ws/watch/*` + Bypass app (Task 6). Traefik already splits `/v/` without auth middleware. |
| C | Three concurrent `/v` viewers ~2 min | **PASS** | 3 clients × ~120s, **0** hard errors; p50 latency ~0.2s; ~10 MiB total pulled in the probe. Origin stayed responsive for this load. |

### A deep dive (why seek dies)

| Upstream | Range | Result |
|----------|-------|--------|
| Jellyfin transcode (`container=mp4&videoCodec=h264…`) — what `/v` uses today | mid-file | **200**, `Accept-Ranges: none`, bytes from start |
| Jellyfin `static=true` | mid-file | **206**, `Accept-Ranges: bytes`, correct `Content-Range` |

Static is seekable at HTTP but for this title is **`video/x-matroska`**, which Chrome `<video>` will not play. So progressive `/v` is the wrong media plane for HTML5 seek sync.

## Locked media decision for implementation

**Prefer fan-out HLS + hls.js** for Watch Together (matches plan rule after A fail). Bind sessions to a **playable/ready** OCI playlist URL. Keep `/v` for VRChat mint; do not rely on it for guest seek.

## Kill-criteria check

Seekable guest playback is proven via the static Range probe + existing OCI HLS fan-out pipeline (`playable`/`ready` + public `playlistUrl`). Implementation proceeds; OpenWatchParty is not required for v1.
