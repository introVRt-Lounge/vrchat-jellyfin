# YouTube on Listen

Listen search can also look up YouTube. Two lounge routes:

- **Paste:** copy the official watch URL. AVPro worlds can play that URL. Unity players still need a baked MP4.
- **Acquire:** private lounge location shift. The server lands audio in the configured library inbox, then Listen search can find the parent album by track title and bake the same capability URL once Jellyfin sees the files.

This desk is private. It is not a public rip front door.

## Env

| Variable | Purpose |
|----------|---------|
| `YOUTUBE_PASTE` | Default on. Set `0` to hide the YouTube panel |
| `YOUTUBE_API_KEY` | Optional official search key. If unset, the server uses the local acquire tool for search |
| `YTDLP_PATH` | Acquire/search binary. Default `yt-dlp` |
| `YOUTUBE_ACQUIRE` | Set `0` to disable acquire even when an inbox is configured |
| `YOUTUBE_ACQUIRE_DIR` | Writable inbox Jellyfin can scan. Acquire stays off until this is set |

## Identity

Search and acquire require the same Discord Access snowflake as movie and album requests.

## Auth lifecycle

- Access JWT: short-lived; re-auth via Access login when expired.
- YouTube API key, if used: rotate in the Google cloud project, update env, recreate the container.
