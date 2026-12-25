# Docker Deployment

This project includes a `docker-compose.yml` file for easy deployment.

## Environment Variables

Required:
- `JELLYFIN_HOST`
- `JELLYFIN_USERNAME` 
- `JELLYFIN_PASSWORD`

Optional (see `.env.example` for defaults):
- `AUDIO_BITRATE`, `VIDEO_BITRATE`, `MAX_AUDIO_CHANNELS`, `MAX_HEIGHT`, `MAX_WIDTH`
- `AUDIO_BAKE_HOST_DIR` — host directory for Listen bakes (see below)

## Bake storage

Listen bakes are the only large thing this app writes: roughly 1.7 GB per hour
of visualised mix. Keeping them in the `/data` volume put them on the system
disk, so compose bind-mounts a host directory at `/bakes` and sets
`AUDIO_BAKE_DIR=/bakes`. Override the host side with `AUDIO_BAKE_HOST_DIR`,
and give each stack its own directory — the app treats the bake directory as
its own and deletes anything in it that its proxy store does not know about,
so two stacks sharing one would collect each other's mixes.

## Deployment

1. Set environment variables
2. Deploy with Docker Compose

Service runs on port 4000.
