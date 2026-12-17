# Handoff: Watch Together plan and spec

## Parent
- HAPI: [/sessions/7ea6cf39-f608-487a-be56-25a2cdcad6d1](/sessions/7ea6cf39-f608-487a-be56-25a2cdcad6d1)
- Host: proxmox
- Repo: introVRt-Lounge/vrchat-jellyfin
- Worktree: `/home/heavygee/coding/worktrees/vrchat-jellyfin-99-watch-together`
- Branch: `docs/issue-99-watch-together`
- Issue: https://github.com/introVRt-Lounge/vrchat-jellyfin/issues/99

## Operator request (verbatim)
> I need you to spawn a peer for a new feature to be PLANNED and specced out - watch together, but without a jellyfin login. the idea- a visitor to this utility can choose to create a "watch together" "session" where a url is minted that when visited will entitle the user to watch a specific show/movie - with one user able to resync for all other participants. this is to be accomplished just on the web, not in any oother place/app

## Intake DONE (orchestrator)
- Issue #99 filed
- Clean worktree + docs branch created from upstream/master
- Peer remit delivered

## Peer-owned (this session)
1. Research SOTA web watch-together / shared playback patterns (capability URLs, host control, resync, WebRTC vs SSE vs websocket, room codes). Prefer import of existing patterns over invention.
2. Write a concrete plan + technical spec under `docs/` (suggested: `docs/watch-together.md` or `docs/plans/YYYY-MM-DD-watch-together.md`).
3. Cover at least:
   - User journeys: create session, join via minted URL, host resync, leave/expire
   - No Jellyfin login for guests; how identity/capability is minted and enforced
   - What "resync for all" means (seek, play/pause, rate, episode switch?) and who may control
   - Media path: reuse existing `/v/:id` capability streams vs new session-scoped tokens
   - Sync transport on the web only (no VRChat world, no native app, no Discord bot)
   - Auth lifecycle: TTL, revoke, abuse, eavesdropping, hotlink
   - Estate constraints relevant to this product (OOS lounge; Access on UI host; `/v/*` bypass pattern)
   - Open questions + cheapest falsification tests before build
   - Acceptance criteria for a later implementation issue/PR
4. Open a PR for the plan docs only. Do not implement the feature.
5. When done or blocked: ping parent `/sessions/7ea6cf39-f608-487a-be56-25a2cdcad6d1` with From/Name header + one-paragraph verdict, then emit AGENT_NOTIFY_SUMMARY.

## Do not
- Do not implement Watch Together runtime code in this pass
- Do not create a VRChat world or native app path
- Do not require Jellyfin login for guests on the join URL
- Do not edit the dirty shared checkout at `/home/heavygee/coding/vrchat-jellyfin`
- Do not start host previews with production device id `jellyfin-vrchat`
- Do not print secrets

## Estate
- Scope: OOS personal lounge product (vrchat-jellyfin)
- Public git artifacts stay professional; operator voice elsewhere
