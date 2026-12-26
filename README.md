# vrchat-jellyfin

[![Docker](https://github.com/introVRt-Lounge/vrchat-jellyfin/actions/workflows/docker-publish.yml/badge.svg)](https://github.com/introVRt-Lounge/vrchat-jellyfin/actions/workflows/docker-publish.yml)

a Jellyfin client designed for VRChat

> [!NOTE]
>
> ### What ships today
>
> Browse Jellyfin libraries in a HeroUI web UI, pick subtitles, and mint a **capability stream URL** (`/v/<id>`) you paste into VRChat / ChilloutVR / Resonite. Artwork is proxied through this app (`/img/...`) so browsers never see Jellyfin hostnames or API keys. Optional Widgetbot event chat (env `DISCORD_GUILD_ID` + `DISCORD_CHANNEL_ID`) and a Lounge cyberpunk skin (`UI_THEME=lounge`) are configured at runtime via `GET /config`. Optional **movie requests** from the Movies library (Radarr + Discord channel webhook) — see [docs/movie-requests.md](docs/movie-requests.md). Optional **album requests** from an empty Listen search — see [docs/album-requests.md](docs/album-requests.md). Listen search can also copy a YouTube watch URL, and can acquire into a private library inbox — see [docs/youtube-listen.md](docs/youtube-listen.md).
>
> **Listen:** open the Listen tab, pick a music library, then search or pick from the 20 newest albums and **Make one stream**. Search matches album, artist, or track title. Clone albums collapse to the longest copy. From the album page you can bake one track or an Instant Mix radio. Radio shuffles that album with local tracks from ListenBrainz similar artists, the same similarity source Jellyfin's ListenBrainz plugin uses. The mix modal lists the tracks and asks whether to add another 20, up to 100. Bake uses the shuffled list on screen. A still-valid bake remints the same capability URL. Empty Listen search can queue a missing album and show a coming-soon ETA. Search can also copy a YouTube watch URL for AVPro, or acquire the audio into the library inbox. The library page does not load the whole catalog. After a container restart, Listen and Watch keep the loading state and retry catalog requests until Jellyfin authentication is ready. The server joins tracks into one still-art H.264/AAC MP4 and mints the same kind of `/v/<id>` URL. VRChat video players take one pasted URL, so the album has to be one file before it goes in-world. A **mix cart** assembles a hand-picked set instead: add tracks from an album or from track search, drag the running order, then bake that order into one stream. The cart shows track count and total duration, travels in a `?cart=` link, and takes a pasted tracklist — `POST /listen/cart/resolve` matches written lines to library tracks and reports what is missing, so a script or agent can go from a text set list to one VRChat URL. See [docs/listen-mix-cart.md](docs/listen-mix-cart.md). Later Listen directions live in [docs/listen-brainstorm.md](docs/listen-brainstorm.md).
>
> ### Still aspirational
>
> Jellyfin cast / Chromecast-style remote control of the in-world player is **not** implemented. Seeking and splash/instruction streams are also open.

handles requesting media from jellyfin in a format that can be played in VRChat, as well as proxying stream and image URLs so Jellyfin API keys never reach the browser


## Discord link preview (Open Graph)

Paste **`https://vrchat.introvrtlounge.com/share`** into Discord (not the Access-gated `/`). That path is Cloudflare Access Bypass so Discordbot gets HTTP 200 HTML with `og:*` tags and `/og.png` (1200×630). The mint UI at `/` stays behind Discord Access.

## Tips
- If the player has a switch between **Video** and **Stream**, use **Stream**
- **Group (3+) links:** wait until the mint UI says the bake is ready before pasting. An early "playable" playlist is live-edge HLS (random start, no scrub, A/V drift). Ready = seekable VOD with `#EXT-X-ENDLIST`.
- I've personally had better luck with the Unity video player over the AVPro one, but both should work
- If you change the video encoding settings, 720p (the default) works best for most devices. I wouldn't go above 1080p unless you have a smaller group or high upload bandwitdh.

## Supported Platforms

- [x] VRChat
- [x] Chillout VR
- [x] Resonite

*These are just platforms that have been tested, feel free to PR with other platforms if you've tested on them*

## Docker

A docker image is provided for easy deployment:

### Running

Docker Compose (recommended):

```yaml
version: '3'
services:
  vrchat-jellyfin:
    image: ghcr.io/introvrt-lounge/vrchat-jellyfin:master
    container_name: vrchat-jellyfin
    restart: unless-stopped
    ports:
      - 4000:4000
    volumes:
      - vrchat-jellyfin-data:/data
    environment:
      JELLYFIN_HOST: <http[s]://URL>
      JELLYFIN_USERNAME: <USERNAME>
      JELLYFIN_PASSWORD: <PASSWORD>
      PROXY_STORE_PATH: /data/proxies.json
      AUDIO_BITRATE: 128000
      VIDEO_BITRATE: 3000000
      MAX_AUDIO_CHANNELS: 2
      MAX_HEIGHT: 720
      MAX_WIDTH: 1280
volumes:
  vrchat-jellyfin-data:
```

Docker CLI:

```bash
docker run -d \
--name vrchat-jellyfin \
--restart unless-stopped \
-p 4000:4000 \
-v vrchat-jellyfin-data:/data \
-e JELLYFIN_HOST=<http[s]://URL> \
-e JELLYFIN_USERNAME=<USERNAME> \
-e JELLYFIN_PASSWORD=<PASSWORD> \
-e PROXY_STORE_PATH=/data/proxies.json \
-e AUDIO_BITRATE=128000 \
-e VIDEO_BITRATE=3000000 \
-e MAX_HEIGHT=720 \
-e MAX_WIDTH=1280 \
ghcr.io/introvrt-lounge/vrchat-jellyfin:master
```

Capability stream URLs: see [docs/capability-urls.md](docs/capability-urls.md).

### Local Development

For testing local changes, use the provided `docker-compose.local.yml`:

```bash
# Build and run locally
docker-compose -f docker-compose.local.yml up --build

# Or to run in background
docker-compose -f docker-compose.local.yml up -d --build

# To stop
docker-compose -f docker-compose.local.yml down
```

This will build the image locally from your current code instead of pulling from the registry.

Host `node dist/index.js` processes must set `JELLYFIN_DEVICE_ID` to something other than `jellyfin-vrchat`. Jellyfin logs out the previous token when the same user signs in again with that production device id. If a catalog call still gets 401, the server re-authenticates with the stored username and password and retries once.

## Installation (No Docker)

Install Node.js and npm

```bash
npm install
npm run build
```

Rename the `.env.example` file to `.env` and fill in the required fields.  

It's reccommended to use a process manager like pm2 to keep it running:

```bash
pm2 start dist/index.js --name vrc-jellyfin
pm2 save
```
Make sure to do `pm2 startup` if you haven't already so it autostarts

## Sample Caddy config

Caddy can be used to allow streaming to the web over HTTPS.

```
media.example.com {
        # VRChat (AVPro) doesn't like tls1.3
        tls {
                # Due to a lack of DHE support, you -must- use an ECDSA cert to support IE 11 on Windows 7
                ciphers TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256 TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256 TLS_ECDHE_ECDSA_WITH_AES_256_GCM_SHA384 TLS_ECDHE_RSA_WITH_AES_256_GCM_SHA384 TLS_ECDHE_ECDSA_WITH_CHACHA20_POLY1305_SHA256 TLS_ECDHE_RSA_WITH_CHACHA20_POLY1305_SHA256
        }

        header Strict-Transport-Security "max-age=63072000"
        header X-Content-Type-Options nosniff

        header Content-Security-Policy "
        default-src 'self';
        style-src 'self';
        script-src 'self';
        font-src 'self';
        img-src data: 'self';
        form-action 'self';
        connect-src 'self';
        frame-ancestors 'none';
        "

        # Videos don't require sign-in, just the interface
        @auth {
                not path /v/*
        }

        basicauth @auth {
                vrcuser MY_PASSWORD_HASH # Password can be obtained with `caddy hash-password`
        }

        reverse_proxy 1.2.3.4:4000 {
        }
}
```

## Usage

Go to the web interface (default port is 4000), select media, and copy the link. Paste the link into the vrchat client to play the media.

For albums: **Listen** → music library → latest 20 or search → album → **Make one stream**. Wait until the mint sheet shows the URL (the bake has to finish). Paste that URL into the video player. Unity players need the MP4; they do not play a bare MP3 link.

## Progress

- [x] Jellyfin stream proxy (capability URLs)
- [x] Image proxy (`/img/:itemId` — no API keys in the browser)
- [x] Transcoding
- [x] Subtitle track selection (+ bake via encode)
- [ ] Audio track selection
- [x] HeroUI web interface (libraries → items → mint URL)
- [x] Listen: latest 20 albums plus search, bake one album into a single MP4 stream URL
- [x] Listen mix cart: hand-picked running order → one bake: [docs/listen-mix-cart.md](docs/listen-mix-cart.md)
- [x] DJ sets: crossfade, beat-matched and continuous joins, harmonic running order: [docs/dj-sets.md](docs/dj-sets.md)
- [x] Beat grids analysed once and kept, so a pre-warmed library bakes without the analyser
- [ ] A live frame from the renderer while a visual bake runs (#218)
- [ ] Publish bakes as HLS to OCI while they render (#219)
- [x] Listen brainstorm map: [docs/listen-brainstorm.md](docs/listen-brainstorm.md)
- [ ] Jellyfin cast API / Chromecast-style remote (aspirational)
- [ ] Video stream generation (splash screen with instructions, etc)
- [x] Docker / GHCR (`ghcr.io/introvrt-lounge/vrchat-jellyfin`)
- [ ] Seeking (not sure if this is possible)
