# Album requests

On a Listen library, after a search finishes, a quiet **Request** control appears under the results. Empty search is the usual path: the library has nothing, so the desk can still queue the album.

## Flow

1. Search the music library first.
2. If the album is missing, keep the query and hit **Request**.
3. Pick the matching album (title / artist / year / cover).
4. The server queues the grab and shows a coming-soon row with an ETA.
5. Opaque ack in UI; the request channel posts `@user requested Title - queued for Listen.`
6. When every track is on disk, the channel posts `@user - Title is ready in Listen.`

The panel only shows once a search query is active and the search is not in flight.

## Public surface

The browser never talks to the acquisition backend. Lookup, queue ETA, ready state, and covers go through `/api/album-requests*`. Responses carry album title, artist, year, a same-origin cover path, and a human ETA. They do not carry acquisition hostnames, API keys, indexer names, download-client names, or filesystem paths.

## Env (all required to enable)

| Variable | Purpose |
|----------|---------|
| `LIDARR_URL` | Acquisition API base, including any URL base path |
| `LIDARR_API_KEY` | Acquisition API key |
| `LIDARR_QUALITY_PROFILE_ID` | Default `3` (Standard) |
| `LIDARR_METADATA_PROFILE_ID` | Default `1` (Standard) |
| `LIDARR_ROOT_FOLDER` | Default `/data/music` |
| `DISCORD_REQUEST_READY_WEBHOOK_URL` | Channel webhook for queued + ready pings |
| `ALBUM_REQUEST_STORE_PATH` | Pending JSON store (default beside proxies.json) |
| `ALBUM_REQUEST_POLL_MS` | Poll interval (default 60000) |

Secrets stay in the estate env file. Do not commit them. Do not put the acquisition API on a public hostname for this desk.

## Identity

Requester Discord snowflake comes from the Cloudflare Access JWT claim `custom.id`, the `CF_Authorization` cookie, or `/cdn-cgi/access/get-identity` when Access trims custom JWT claims. Without a snowflake, lookup/request return 401.

## Auth lifecycle

- Access JWT: short-lived; user re-auths via Access login when expired. No app-side refresh.
- Webhook URL: long-lived secret; rotate in Discord channel integrations if leaked, then update env and recreate the container.
- Acquisition API key: rotate in the acquisition app; update env the same way.
