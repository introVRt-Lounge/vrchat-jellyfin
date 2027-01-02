# Discord Activity (prototype)

Play recorded tapes together inside Discord: everyone in the Activity hears the
same moment, and anyone can play, pause, seek or jump to a track.

Built on the [Embedded App SDK](https://docs.discord.com/developers/activities/overview),
following Discord's starter sample for sign-in.

## Making a new tape

Under **Make a new tape**, everyone in the Activity builds one together: search the
library, preview, add and reorder tracks, hear any join and vote on it. Each
track shows who added it. You can remove your own tracks and the host can remove
any. A song appears once, whichever version.

**✨ Make a mix from this song**, on a search result, fills the mix with about
half an hour of related tracks, starting with that one. Anyone may do this while
the mix is empty. Once it holds tracks only the host may, which replaces them,
and **Undo** brings them back along with anything added by hand since.

Rough joins are fixed as the mix changes, by shifting a key or moving a track. A
track somebody moved by hand stays where they put it.

The host records it, and it goes on the shelf for everyone. Set
`DISCORD_ACTIVITY_HOST_ROLE` to the server roles that may host, as names or ids
separated by commas. Without it nobody can record. The host is whoever with such
a role has been there longest; a host who drops out keeps the seat for a minute.

The tape is recorded in the order shown, as a DJ mix when the analyser is
configured.
The tape also appears in the web app's tape history. Votes are shown in the room
only. The mix itself is held in memory: it goes ten minutes after the room
empties, or when the server restarts, which the update check waits for while
anyone is in a room with a mix.

Limits: 30 tracks, 10 added by hand per person; 4 mixes from a song a minute per
person; 20 searches in 10 seconds and 6 previews a
minute per person; 3 previews at once; one join rendering per room; one recording
at a time, 5 minutes apart.

A track whose file has gone from the media server is marked not available: it
cannot be previewed or added, and a mix holding one cannot be recorded until it
is removed.

## Visuals

MilkDrop visuals play over a tape, drawn on each listener's own device by
[Butterchurn](https://github.com/jberg/butterchurn). The server renders nothing.

- **Turn visuals off** hides them, and the choice is remembered. Phones, and any
  device set to reduce motion, start with them off. They move and can flash.
- Everyone in the room sees the same preset for the same track. It is not the
  preset a baked video of that tape would show: the baker picks at random.
- 2,228 presets from Cream of the Crop, the pack LumiBake paints with. The other
  7,563 in the pack did not convert, or were screened out for washing out, staying
  dark or still, flashing more than about once a second, or rendering slowly.
  `scripts/activity-presets` rebuilds the set.
- They draw at 640x360, 30 frames a second. Nothing is downloaded while they are off.
- No `eval` is needed: preset equations compile to WebAssembly.

## The shelf

The Activity opens on a shelf of tapes. It holds the tapes recorded in the
Activity and those put there with **Show in Discord** in the web app's tape
history, and nothing else from that history. Each shows its name, tracks, date,
time left and the pictures of who made it; no links or file paths are sent.

While nothing is playing, anyone can put a tape on. While one plays, only the
host can change it, or anyone if there is no host.

A tape leaves the shelf when its link expires, and returns if it is extended or
recorded again with the same tracks and settings. **Hide from Discord**, or turning
its link off, takes it away.

On first start after upgrading, the newest live tape named `discord` (or
`DISCORD_ACTIVITY_TAPE`) is put on the shelf.

## What is reachable

The Activity runs on its own port (`DISCORD_ACTIVITY_PORT`), separate from the
web app. Only that port is meant to be routed publicly, and it has no other
routes.

| Route | Who | What |
| --- | --- | --- |
| `GET /`, `GET /assets/*` | anyone | the Activity page and its licences |
| `GET /presets/*` | anyone | visual presets |
| `GET /api/config` | anyone | the Discord client id |
| `POST /api/session` | anyone, answers members only | sign in with a Discord OAuth code |
| `GET /api/tapes/<session>` | signed in | the tapes on the shelf |
| `GET /api/mix/<session>/search?q=` | signed in | music tracks: title, artist, tempo, length, item id |
| `GET /media/<session>/preview/<item>` | signed in | 30 seconds of a track, passed through the server |
| `GET /media/<session>/join/<number>?rev=` | signed in | one join of the current mix |
| `GET /media/<session>/<tape>` | signed in | a tape on the shelf |
| `WS /ws/<session>` | signed in | the shared play position and the shared mix |

A sign-in also reads the name the server shows for you, held in memory to label
your tracks, and whether you hold a host role.

A session is given only when the user is a member of `DISCORD_GUILD_ID` and
Discord's activity instance API lists them in the instance they named.

## Auth lifecycle

The Discord access token is used once for those checks and is not stored by the
server. The session token is held in memory for six hours. When it lapses, or
the server restarts, the page signs in again by itself. Someone removed from the
server keeps an existing session until it lapses.

## Deploying

The web app's container needs `DISCORD_ACTIVITY_PORT`, `DISCORD_APP_ID`,
`DISCORD_CLIENT_SECRET`, `DISCORD_BOT_TOKEN` and `DISCORD_GUILD_ID` (and
`DISCORD_ACTIVITY_HOST_ROLE` for recording), and a
route from the Activity hostname to that port. Unsigned sign-ins are counted by
`CF-Connecting-IP`, with an overall cap in case that header is forged.

## Sign-in limits

Turn on **proxy authentication** (Activities > Settings, beta) and set
`DISCORD_PUBLIC_KEY`: requests signed by Discord's proxy are then limited per
user, apart from anyone calling the hostname directly. Without it, a determined
stranger can use up the shared allowance and make members wait.

## Portal setup

1. **Activities > Settings**: enable Activities, and tick web, iOS and Android.
2. **Activities > URL Mappings**: `/` to the public Activity hostname.
3. **OAuth2 > Redirects**: add `https://127.0.0.1` (required, not used).
4. **App Testers** (or the developer team): add each tester.
5. **Installation**: the default "Launch" entry point command is created when
   Activities is enabled.

## Limits

Until Discord verifies the app, the Activity is visible only to the developer
team and invited testers, and only launches in servers with fewer than 25
members, DMs and group DMs
([Discord support](https://support-dev.discord.com/hc/en-us/articles/26576097154199)).
Membership is still checked against `DISCORD_GUILD_ID`, wherever it is launched.
