# Handoff: Implement Watch Together (#101)

## Parent
- HAPI: [/sessions/7ea6cf39-f608-487a-be56-25a2cdcad6d1](/sessions/7ea6cf39-f608-487a-be56-25a2cdcad6d1)
- Host: proxmox
- Worktree: `/home/heavygee/coding/worktrees/vrchat-jellyfin-101-watch-together`
- Branch: `feat/issue-101-watch-together`
- Spec: `docs/watch-together.md` (merged via #100)
- Issue: https://github.com/introVRt-Lounge/vrchat-jellyfin/issues/101

## Operator request
Proceed with implementing Watch Together after the plan shipped. Greenlight given after planning peer closed #99.

## Intake DONE (orchestrator)
- Plan merged (`docs/watch-together.md`)
- Implementation issue #101 open
- Clean worktree + feature branch from upstream/master
- Peer remit delivered

## Peer-owned
1. **Before coding:** run falsification tests A–C from the plan (seek on `/v`, WebSocket Upgrade behind Access Bypass, multi-viewer proxy cost). Prefer fan-out HLS if progressive `/v` cannot seek. Record results in the PR.
2. Implement Watch Together per `docs/watch-together.md` and issue #101 acceptance criteria.
3. Factory discipline: this worktree/branch → tests first where practical → PR → green CI → merge → GHCR publish → recreate production `vrchat-jellyfin` (compose in server-setup youtube-inbox worktree; do not edit dirty canonical server-setup).
4. Proof: HAPI inline media + `pr-attach-proof` on issue #101 and the PR. Playwright annotated video when UI is involved.
5. Close the loop: ping parent `/sessions/7ea6cf39-f608-487a-be56-25a2cdcad6d1` with From/Name + verdict, then AGENT_NOTIFY_SUMMARY.

## Acceptance (must all pass)
1. Access user creates a session for one movie/episode; join URL + host URL; no Jellyfin credentials shown.
2. Guest on join URL watches in-browser without Access or Jellyfin login.
3. Host play/pause/seek updates guests within ~1s under normal conditions.
4. Host Resync snaps all guests to canonical position.
5. TTL expiry and host revoke stop join page, WS, and bound media.
6. Leaking join URL does not grant host control.
7. Automated tests: session mint/join authz, host-only commands, expiry/revoke, sync state machine.
8. Docs update Access Bypass checklist for `/w/*` and `/ws/watch/*`.

## Do not
- No VRChat world, native app, Discord bot, guest control, host transfer, chat, OpenWatchParty plugin deploy
- No editing `/home/heavygee/coding/vrchat-jellyfin` shared dirty checkout
- No `JELLYFIN_DEVICE_ID=jellyfin-vrchat` on host previews
- No printing secrets
- No skipping the falsification spike before building sync UI

## Estate
- OOS personal lounge product
- Public git artifacts stay professional
