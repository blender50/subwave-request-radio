# subwave-request-radio

A **Request Radio** show for [SUB/WAVE](https://github.com/perminder-klair/subwave). The show starts on
the station's normal rotation, and the DJ invites requests:
- **Request an artist** and the show becomes **&lt;artist&gt; radio**: that artist plus similar artists.
- **Request a song** and it becomes radio built around **that song's sound**, from any artist.
- **Ask for a country** ("some Canadian music", "Aussie rock") and it becomes **Canadian radio**: artists from that country, picked to flow.
- **Ask for a genre** ("some jazz", "Christmas music") and it becomes **Jazz radio** or **Christmas radio**.

It stays that way until the next request.

**Running it?** I'd love to hear from you, even just a "works here". [Say hi in Discussions](https://github.com/blender50/subwave-request-radio/discussions/1).

![The Live tab during a Tragically Hip run: what the show is built around, steering, gauges, the queue and the activity feed](docs/img/live.png)

It runs as a small sidecar container next to SUB/WAVE and talks to it over its API and webhooks; SUB/WAVE itself is unchanged. Tested against SUB/WAVE **v1.35.0** with Navidrome 0.65. This is an independent add-on, not part of SUB/WAVE, and provided as-is.

## The rule: WWARDJD

*What would a real DJ do?* Every judgement call follows it:

- **Play the request first.** None of our picks goes ahead of the booth's track for a request. The DJ says *"Zero 7 is coming up next"*, then *"We're on Zero 7 radio now"* once it actually airs.
- **Credit the listener.** *"That one's for Alex."*
- **Shape the run.** About 1 in 3 tracks is by the requested artist, with similar artists between. No track repeats in a show, and similar artists are spaced out.
- **Stay in style.** Similar artists must share the seed's *specific* genres. If nothing qualifies, play more of the requested artist rather than filler.
- **Own the misses.** *"Hey, I can't find Empire of the Sun, but maybe we can roll with MGMT."* Typos aren't misses: "Sarah Garner" plays Sarah Harmer.
- **Keep it moving.** If nobody has requested anything for a while, the DJ asks for requests.

## What listeners can say

| Request | Effect |
|---|---|
| `play Foster the People` | Foster the People radio at about 30% Foster |
| `just Foster the People` | Only Foster the People. When every track has played, the DJ eases out to similar artists |
| `more Foster` / `even more` / `keep them coming` | Raises the share: 15 → 30 → 50 → 70 → 100% |
| `less Foster` / `mix it up` | Lowers the share |
| `Houdini by Foster the People` | Plays Houdini, then sound-alikes from any artist |
| `stick closer to that sound` / `loosen it up` | Song radio: narrows or widens the pool of sound-alikes |
| `more like this` | Reseeds from whatever is on air |
| `some Canadian music` / `music from Australia` / `CanCon` | Canadian (Australian, …) radio: library artists from that country |
| `Canadian rock` / `British synth pop` | The same, kept to that style when the library has at least five tracks in it |
| `some jazz` / `blues radio` / `new wave music` | Genre radio, from the library genre with that exact name (at least 15 tracks; otherwise the booth handles it) |
| `Christmas music` / `xmas songs` / `carols` | Christmas radio, any time of year |
| `Canadian Christmas` | Canadian artists, Christmas songs only |
| `Christmas jazz` / `jazzy Christmas` / `country Christmas` | Christmas songs in that style; with only a few, that style's run with them in it |

Requests are parsed by plain rules first. Requests the rules can't handle can go to a model: set it up in **Settings → Request parsing** (or `INTENT_LLM_URL` and `INTENT_MODEL`). The model server is any OpenAI-compatible endpoint, including `/v1` (Ollama: `http://<host>:11434/v1`); **↻ List** fills the model drop-down from the server, and **Test** shows how a sample request is understood and how long it took. Choose the model your DJ already uses and Ollama never has to swap models. Thinking is switched off (`reasoning_effort: "none"`, the switch Ollama's `/v1` honours); a server that rejects that field is asked again without it. With no server or no model, the rules alone are used.

## How it works

```
SUB/WAVE ──webhook: request.received, track.play──▶ sidecar :7711 ──/api/dj/queue-track, /api/dj/say──▶ SUB/WAVE
              ▲                                         │   ├─ Navidrome  (search, top songs, similar songs, genres)
              └──── skill "request-radio" GET /status ──┘   ├─ SUB/WAVE   (/similar-tracks: CLAP sound-alikes)
                                                            ├─ Deezer     (related artists, top tracks, genres; no key)
                                                            ├─ ListenBrainz (similar artists by MBID; no key)
                                                            ├─ Lidarr     (optional: fill library gaps)
                                                            └─ Ollama     (request parsing, fallback only)
```

### Show gating

The sidecar only acts while `/api/now-playing` reports an `activeShow` whose name matches the show name in Settings → Show (`SHOW_MATCH`). `activeShow` has `name`, `persona` and `guests`, with no id, so renaming the show in SUB/WAVE means renaming it there too. All state resets when the show starts and when it ends, and again whenever `DRY_RUN` changes. When the show ends, the sidecar also removes its picks that haven't started yet (`CLEAR_ON_SHOW_END`), so the next show begins on its own music right after the current song.

### Set lists and playlists

Each run keeps its set list: the booth's track for the request, then every track the run played, in order (station picks in between stay out). The Live page lists the last 20 runs; **Save as playlist** makes a Navidrome playlist ("Pretenders radio · Platter Pete · Wed, Dec 16"), which SUB/WAVE's Playlists page shows, ready to rename, reorder, edit, pin to a show or put on air. A run still on air can be saved again later (a new playlist, so edits to the first are kept). `PLAYLIST_AUTO_SAVE=true` saves every run of at least `PLAYLIST_MIN_TRACKS` when it ends. Playlists are public by default (`PLAYLIST_PUBLIC`), so SUB/WAVE sees them even when it signs in to Navidrome as another user.

### Requests

- **Hit:** the sidecar finds the artist or song in Navidrome itself (typo-tolerant for names of 5+ letters, up to 2 letters off) and reseeds at once. It queues nothing until the booth's own track for the request appears in the queue, so the request always plays before our picks. The booth's track counts as the first seed play.
- **Miss:** the sidecar waits up to `REQUEST_MATCH_TIMEOUT_S` for the booth's own match, reading SUB/WAVE's request log as it goes: when the booth ends the request as no-match, it stops waiting at once (a run started from the web UI doesn't wait at all: no booth track is coming).
  - **An artist we don't have, with at least three relatives we own:** a set in their vein. The run is centred on the requested artist under their proper name (Deezer's spelling: "Yeah Yeah Yeah's" becomes Yeah Yeah Yeahs), not on whichever relative we own. Their relatives play first, ranked as in Tools → Similar artists (which works for missing artists too); genre fill comes only when no relative is free, and searches the tags those relatives carry, and the DJ says so ("No PJ Harvey on the shelves yet, so here's a set in that vein", or "…is on order…" when Lidarr has them). Every few minutes (`ARRIVAL_CHECK_MINUTES`, 3) the sidecar checks the library; once Lidarr's download lands, the artist joins the run, opening the next stretch, then at the usual share. The booth's stand-in stays if it's one of those relatives; otherwise it makes way (`REPLACE_POOR_STANDIN`).
  - **The booth picked a stand-in:** it becomes the seed, and the DJ says so. If the requested artist is on order, the sidecar checks the library every `ARRIVAL_CHECK_MINUTES` (3); when they land mid-run, one of their top tracks plays next ("Lou Reed just came into the stacks, so here's the one you asked for") and the run becomes theirs. Meanwhile the run leans toward the requested artist: candidates that are their relatives, or share the sound of their other relatives you own, rank higher than the stand-in's relatives alone would put them.
  - **The booth found nothing:** the sidecar takes the nearest artist (or track) you own, via Deezer.
  - **Nothing close:** the DJ says so, and the current seed carries on.
- **A style, Christmas or country run** ("Christmas jazz", "some Canadian music"): the run answers the request itself, so the booth's track for it (its guess at the style) is taken out of the queue and the run's first pick plays next. If that track fits the run, it can still come up later.
- **Steering** ("more", "mix it up", "more like this"): adjusts the current seed; the queue is not held.
- **Requester names:** the player shortens them ("testy t."), so they're matched on the first word.

### Queue timing (why a request waits one track)

SUB/WAVE has no way to reorder or remove a single queued track. A listener request always goes to the **back** of the queue. With `transitions.pairDrain` on (the default for DJ-mode personas), the station keeps **next + successor** queued. Its picker fills the successor about 120 s before the on-air track ends, so the DJ can script the link.

The sidecar fills both slots (`QUEUE_AHEAD=2`) as soon as they open, so the station's picker never slips a random track into a seeded run. An empty slot is an invitation: the station's LLM pick starts well before its ~120 s deadline. Keep pair-drain **on**. If you turn it off, set `QUEUE_AHEAD=1`.

**Request promotion:** when the booth's track for a listener's request lands behind any of our picks or the station's own automatic picks that haven't started, the sidecar moves the request to play next with SUB/WAVE's `POST /dj/queue/move` (`to: "next"`, SUB/WAVE 1.36+), so it plays **right after the current song**. If the request starts a run, the station's picks and our picks from the earlier run that it jumped are removed, so the new run follows the request; otherwise they keep their places behind it. Other listeners' requests and hand-queued tracks are never jumped or removed. On an older SUB/WAVE it removes our picks ahead of the request instead (`DELETE /dj/queue/:trackId`); they go back in the pool and the refill queues behind the request. Every edit names its queue row (`qid`) and the queue's revision (`expectRev`) from `/state`, so a listener's request for the same track is never the row that moves or goes, and an edit made against a queue that just changed is retried once against the new order. Turn it off with `PROMOTE_REQUESTS=false`. The sidecar then falls back to holding the successor slot open until `SUCCESSOR_LEAD_S` before the on-air track ends, so a request arriving earlier can claim it. It still can't jump the track Liquidsoap has already taken; that one plays out.

### Picking

- **Artist radio:**
  - The artist's own tracks: top songs first.
  - **Similar artists:** candidates come from Deezer peers you own (plus ListenBrainz's similar artists, which rank higher but must still clear the style bar, since ListenBrainz leans towards popular names), Navidrome's similar songs, CLAP sound-alikes of the artist's tracks (their genre tags are looked up in Navidrome, since CLAP returns none), and library tracks in the artist's own genres. Each is scored by **rarity-weighted genre overlap**: "Country Folk" counts a lot, "Rock" (thousands of tracks) almost nothing. A Deezer peer you own gets a strong bonus.
  - A non-peer must reach `SIMILAR_MIN_GENRE`. Navidrome's list includes unrelated library tracks when it doesn't know an artist's neighbours, and sound-alikes cross genres freely, so neither is trusted alone.
  - **Untagged artists:** if the requested artist's files carry no genre tags, the profile is borrowed from Deezer (the artist's album genres, or its closest relatives'), mapped onto your library's genre names. Those picks show as `genre(deezer)`.
  - **Nothing qualifies:** the run plays `MAX_SEED_ONLY` (1) more track by the requested artist, then hands back to the station. The DJ says so over that last track ("one of a kind, nobody in the stacks sounds quite like that…").
- **Country radio:** library artists from the requested country. Each pick is a CLAP sound-alike of the track before it, by an artist from that country if there is one; otherwise a track sharing its genres. Artists rotate.
  - **Where artists are from** comes from MusicBrainz: the country on the artist's MusicBrainz id (Navidrome supplies it), or its region ("CA-ON" → Canada). Artists without an id are found by exact-name search, used only when every exact match agrees on the country. Built in the background at about one lookup a second after start-up, kept in `data/countries.json`, and checked every 3 hours for new artists.
  - **Fix an artist by hand** in Settings → Show (or `COUNTRY_FIXES`): `Sarah Harmer=CA; Air=FR`. A fix wins over MusicBrainz.
  - A band named after a country (America, Japan) wins over the country if it's in the library.
- **Genre radio:** tracks tagged with that library genre (an artist with that exact name wins: "Blues" the band over the blues). Picked the same way as country radio.
- **Christmas:** Christmas radio draws on Christmas genre tags, tracks on Christmas albums, and clearly Christmas titles ("Jingle Bells", "Silent Night"). **Outside the season** (`CHRISTMAS_SEASON`, default 11-15..12-31), Christmas tracks are kept out of every other run, so a Johnny Cash run in July never lands on "Silent Night". Asking for Christmas music, or for a Christmas song by name, plays it any time. Turn this off with `CHRISTMAS_OFF_SEASON=false` or in Settings → Christmas. It applies to the sidecar's picks only; the station's own picker is SUB/WAVE's.
- **Song radio:** the requested song, then CLAP sound-alikes **re-ranked** by genre overlap and artist similarity. Sound alone would happily follow Morcheeba with Stone Temple Pilots.

### Talking

Announcements are held for a track boundary, never mid-song. `ANNOUNCE_MODE=raw` reads them verbatim in the DJ's voice. `styled` lets the LLM rewrite them, which can lose the meaning: "coming up next" turned into a line implying the track was already on air.

The `request-radio` skill gives the DJ the current mode, so her own links can mention it.

### Reliability

Webhooks fire once with no retries, so the sidecar also polls `/api/state` every `STATE_POLL_S` seconds. State is saved to `/data/state.json`. Every request outcome, stand-in, fallback and queued track (with the reason it was chosen) goes to `/data/events.jsonl`.

## Filling library gaps (Lidarr)

When a request seeds an artist, the librarian looks at the artist's Deezer peers you have neither in Navidrome nor in Lidarr. A requested artist you don't own at all goes **first**.

- **`LIDARR_MODE=suggest` (default):** logs them to `/data/library-gaps.jsonl`, as a shopping list.
- **`LIDARR_MODE=add`:** also adds the closest missing one to Lidarr:
  1. adds the artist **unmonitored** (`monitor: none`, `searchForMissingAlbums: false`), so no back catalogue is grabbed;
  2. waits for Lidarr's metadata refresh;
  3. monitors and searches **one** studio album (live albums, compilations and singles are skipped). With `LIDARR_ALBUM_PICK=popular` it's the album holding most of the artist's Deezer top tracks, falling back to Lidarr's rating votes, then the newest. With `newest`, Lidarr does it in one step instead: the artist is added with Lidarr's own **Monitor: Latest Album** and an immediate search, so there's no separate monitoring step for Lidarr's refresh to undo. Keep the metadata profile studio-only (`LIDARR_METADATA_PROFILE`) so "latest" means the newest studio album rather than a single or live record.
- **Keeping it monitored:** Lidarr's own refresh of a newly added artist often sets it back to unmonitored a minute later, and an unmonitored artist downloads nothing. For a week after each add, the sidecar checks every 5 minutes, monitors the artist again, and repeats the album search if no files have arrived (`lidarr: monitored again after its refresh` in Activity).
- **Deezer only:** Lidarr adds use Deezer's relatives alone, never ListenBrainz's, to stay conservative.
- **Add or suggest:** two cases, each set in Settings → Lidarr. *When a requested artist is missing* (`add`, the default, or `suggest`): add the artist, then its closest missing relatives, up to `LIDARR_ADDS_PER_REQUEST`; with 2, that's the artist and its top relative. *Relatives of a requested artist you already have* (`add`, the default, `suggest` or `off`). Anything not added (set to suggest, held back by the daily limit, or a listener request with adds limited to the operator) goes on the **Suggestions** list on the Tools page: the requested artist and a few closest relatives, most often suggested first, each with **Add** (one album, as an automatic add, and not counted towards the daily limit) and **Dismiss**. A dismissed artist is never suggested or added automatically, a listener's request included; the **Dismissed** list below it shows them, with **Restore**, and asking for one yourself with Start run lifts the dismissal. New suggestions are in the daily report too.
- **Resetting the limit:** Tools → Lidarr limit → **Reset the count** frees every slot at once. The adds stay in the history.
- **Who can add:** `LIDARR_ADD_FROM=everyone` (default) lets any request add, from SUB/WAVE's players or from this web UI. `operator` limits adds to runs you start from the web UI's Live page; listener requests still log their gaps to the shopping list (`lidarr add skipped: listener request`). Settings → Lidarr → *Adds come from* changes it live.
- **Limits:** `LIDARR_ADDS_PER_REQUEST` (1) and `LIDARR_MAX_ADDS_PER_DAY` (3). An artist is never tried twice. Every add is tagged `LIDARR_TAG` (`request-radio`), so you can filter or undo them.
- **Name matching:** Lidarr lookups need an exact name match. Adding the wrong artist is worse than adding none.
- **Same-named artists on Deezer** (two "Loony"s): the one MusicBrainz links to the library artist's MBID; failing that, the one whose albums and top tracks overlap what you own; failing that, the one with the most fans. Logged as `deezer artist match`.
- **Who triggers it:** listener requests (named or anonymous) and runs started from the web UI. `/simulate-request` never does.

Check what it would do, with no side effects: `GET /debug/gaps?artist=…` (see Endpoints).

## Web UI

Open `http://<host>:7711/` (on Unraid, the **WebUI** link on the container in the Docker tab), and sign in with `UI_PASSWORD`. The running version sits in the top bar, linked to its release notes; once a day the sidecar asks GitHub for the newest release and shows **vX.Y.Z available** beside it when there is one (`UPDATE_CHECK=false` turns that off). Leave `UI_PASSWORD` empty to keep the web UI switched off. It's styled to sit alongside SUB/WAVE's own dashboard.

- **Live:** a **Take over** button in the On air cell puts the show on air now, until the schedule changes or for 30 minutes to 4 hours (SUB/WAVE's own takeover, switching at the next track), and **End takeover** goes back to the schedule; what the show is built around, steering (more / mix it up / only them / more like this; closer / wider in song radio), start a run from any artist or song (it takes over straight away: the old run's queued picks make way, so the new run starts after the current song, and the DJ announces it when its first track airs), clear the run (runs you start are credited to the operator name in Settings, as a studio pick), the artist share, tracks since the last request, the Lidarr limit, the queue (who queued each track: sidecar, request or station, with progress), and a live activity feed.
- **Settings:** a **Connections** panel listing each service the sidecar uses (SUB/WAVE, Navidrome, Lidarr, email, the request-parsing model, Deezer, ListenBrainz, Last.fm) with its address, whether it's set up and whether it answers, plus **Send test email**. Below it, the show's settings, applied the moment you save, with no restart, and saved to `data/settings.json` (see [Configuration](#configuration)). Passwords, keys and tokens are start-up values only and never appear in the page; the one address there, the request-parsing model server, refuses embedded credentials.
- **Tools:** the similar-artist explorer, library gaps (and what Lidarr would add), the Lidarr limit with recent activity, and a daily report preview with **Send now**.

![Settings: the Connections panel, then the tuning knobs](docs/img/settings.png)

![Tools: the SUB/WAVE library panel, similar-artist explorer, and Lidarr adds with the rolling daily limit](docs/img/tools.png)

Sessions last 30 days and are cleared on restart. Five wrong passwords lock an address out for 10 minutes. Changes need the session cookie (`SameSite=Strict`) and an `X-SRR` header, so another site can't make them.

## SUB/WAVE library holds

When a SUB/WAVE library scan finds more than 200 files changed at the same path since it analysed them, it stops and waits for an answer. This often follows Lidarr's "keep in sync with MusicBrainz" tag writing, or quality upgrades. Every 15 minutes the sidecar asks SUB/WAVE's admin API whether anything is held, reads its tagger run logs for the details, and shows any hold under **Tools → SUB/WAVE library**:

- **The split:** how many changed **size** (possibly new audio, such as an upgrade or re-rip) and how many changed **without** changing size (tag rewrites).
- **A recommendation:** *accept* (keep the analysis) when nearly all kept their size, otherwise *confirm* (re-analyse).
- **Buttons:** each takes two clicks and sends the answer to SUB/WAVE's `POST /api/library/reconcile`, plus **Run analysis now**.

SUB/WAVE applies one answer to every held file, so it can't keep some and re-analyse others (`docs/subwave-issue-replaced-split.md`, filed upstream, asks for that). Runs started from the command line (`docker exec … npm run tag`) write no run log, so the panel trusts SUB/WAVE's own list of holds and uses the logs only for the size/change-time split. A waiting hold also heads the daily email report.

## Daily email report

Every day at `REPORT_TIME` (container local time; skipped if nothing happened, unless `REPORT_SKIP_EMPTY=false`), the sidecar emails `REPORT_TO` a digest of the last `REPORT_HOURS` (24):

- **Requests:** who asked for what, and the outcome (artist or song radio, stand-in, nothing found, steering).
- **Added to Lidarr:** requested artists and related artists, separately, each with its album.
- **Not found / errors:** request misses, and Lidarr adds with no exact match, no studio album, or an error.
- **Most-missed related artists** across the day's requests.

It sends through any SMTP server (STARTTLS on 587, TLS on 465). On Unraid you can reuse the server from Settings → Notification Settings → SMTP. Preview it in a browser with `GET /report` (`?format=text` for plain text), or send one now with `POST /report`.

![The daily report: requests and their outcomes, and what was added to Lidarr](docs/img/report.png)

## Install

**You need:** SUB/WAVE (with an admin login) and the Navidrome it plays from. Lidarr, SMTP and an LLM endpoint are optional. The sidecar runs anywhere SUB/WAVE can reach it, in whichever of these ways suits your setup. They all do the same thing; only where you type the start-up values differs.

### 1. Run the sidecar

Every method needs the same few **start-up values**: `HOOK_TOKEN` (generate one with `openssl rand -hex 24`), `SUBWAVE_URL`, `SUBWAVE_ADMIN_USER`/`PASS`, `NAVIDROME_URL` and `NAVIDROME_USER`/`PASS`, plus `SUBWAVE_STATION_PASS` if the station is private and `UI_PASSWORD` to switch on the web UI. Optional connections (Lidarr, SMTP, Last.fm) are start-up values too. Everything about how the show behaves is set later in the web UI (see [Configuration](#configuration)).

The image is published on GitHub's container registry, `ghcr.io/blender50/subwave-request-radio`, for amd64 and arm64: `:latest` is the newest release, `:X.Y.Z` a fixed one, `:edge` the main branch.

**Unraid (Community Applications).** Search Apps for **subwave-request-radio** and install it. The template asks for the start-up values; passwords and keys are masked. It runs as `99:100` with its data in `/mnt/user/appdata/subwave-request-radio/data`. Updates appear in the Docker tab like any other container.

**Docker Compose.**

```bash
git clone https://github.com/blender50/subwave-request-radio.git
cd subwave-request-radio
cp .env.example .env && chmod 600 .env       # fill in section 1 of it
mkdir -p data && sudo chown 1000:1000 data     # the container runs as PUID:PGID (default 1000:1000)
docker compose pull && docker compose up -d
```

`.env.example` has two sections: the start-up values, and the adjustable settings as commented-out defaults for reference. To build the image yourself, uncomment `build: .` in `docker-compose.yml` and use `docker compose up -d --build`. On Unraid, Compose Manager works too (Compose Source: External folder pointing at the clone; `PUID=99`, `PGID=100`, `DATA_PATH` under appdata).

**`docker run`.** With the same `.env` file:

```bash
mkdir -p data && sudo chown 1000:1000 data
docker run -d --name subwave-request-radio --restart unless-stopped \
  -p 7711:7711 -v "$PWD/data:/data" --env-file .env \
  -e PUID=1000 -e PGID=1000 ghcr.io/blender50/subwave-request-radio:latest
```

Started as root with `PUID` set, the container gives `/data` to that user and drops to it. (`--env-file` reads values as written, so don't quote them in the file.)

**From source.** Node 22 or later, no dependencies to install:

```bash
git clone https://github.com/blender50/subwave-request-radio.git && cd subwave-request-radio
cp .env.example .env && chmod 600 .env       # fill in section 1
node --env-file=.env src/server.js           # data goes to ./data; set DATA_DIR to move it
```

`npm test` runs the tests. Use a process manager (systemd, pm2) to keep it running.

Then check it: `curl -s http://<host>:7711/health` should answer `{"ok":true,"version":"…"}`, and the log should end with `subwave-request-radio listening` and the version.

### 2. Add the webhook in SUB/WAVE

In System → Connect → Webhooks, add a webhook:

- **URL:** `http://<sidecar host>:7711/hook`
- **Authorization header:** `Bearer <HOOK_TOKEN>` (the bare token also works)
- **Events:** `track.play` and `request.received`

Save, then Send test. The log should show `webhook test received`.

### 3. Install the skill

The skill is in the repository (`skill/request-radio`). Without a clone (on Unraid, say), fetch it:

```bash
curl -L https://github.com/blender50/subwave-request-radio/archive/refs/heads/main.tar.gz | tar xz --strip-components=1 subwave-request-radio-main/skill
```

Edit `SIDECAR_URL` at the top of `skill/request-radio/tool.mjs` to an address SUB/WAVE can reach the sidecar on, then copy the folder into your station's skills folder in SUB/WAVE's data directory:

```bash
cp -r skill/request-radio <subwave-data>/stations/<station>/skills/
```

Then go to Skills → Rescan, enable the skill, and assign it to the show's host DJ. Skills are assigned per DJ, not per show; this one stays silent outside the show.

### 4. Create the show

Name it **Request Radio** (or change the name the sidecar looks for in Settings → Show). Set a brief (a suggested one is below), and leave the following empty: preparation skill, programme, music filters and playlist anchor. The host persona's **Language** should be English only: a second writing language (e.g. `pt-BR`) makes the DJ write whole lines in it, which an English voice reads as gibberish.

A brief that works well:

> Request Radio: a listener-driven show. It opens on the station's regular rotation, and every request sets what the next run is built around: an artist becomes that artist plus similar acts, a song becomes music that sounds like it, and a style or a country becomes a run of it. When a listener's request comes in, credit them by the name it came with. Never name a listener otherwise. Don't promise what will play next or what's in the library: the show's own announcements cover that. If we don't have what someone asked for, say so warmly. Make every change of direction feel like a smooth handover, never a hard cut. Keep links short and let the music carry the show.

The brief goes into the prompt of **every** segment in the show, including time checks and station IDs that have nothing to do with a request. So word any instruction about listeners so it only applies when there is one. A plain "credit whoever asked by name" once made the DJ thank a made-up listener in a time check ([SUB/WAVE #2644](https://github.com/perminder-klair/subwave/issues/2644)).

Two things it leaves out on purpose:
- **What plays next.** The DJ can't see the sidecar's plans (what's queued, what's on order from Lidarr, a style run replacing the booth's guess), so a promise like "let's go to RAYE instead" can name a track that never airs. The sidecar's own lines ("We're on Christmas Jazz radio now", "just came into the stacks…") cover it.
- **Inviting requests.** The sidecar asks for requests itself and backs off over a long quiet. A brief that says "keep inviting requests" puts an invitation in every segment, all night.

Short, plain sentences work best: a small model follows a concrete rule more reliably than tone guidance.

### 5. Set it up in the web UI

Open `http://<host>:7711/`, sign in with `UI_PASSWORD`, and go to **Settings**. The **Connections** panel shows whether each service answers; below it are the show's settings (Lidarr adds, the daily report's recipient and time, request parsing, artist radio, the queue). They apply as soon as you save.

### Configuration

There are two kinds of setting, and each lives in one place:

- **Start-up values** (connections, passwords, keys, the port and data folder, debugging): the Unraid template, or the environment (`.env` for Compose, `docker run --env-file` and from source). Read when the sidecar starts, so a change needs a restart. They never appear in the web UI.
- **Adjustable settings** (everything about how the show behaves): the web UI's **Settings** page. Saved to `data/settings.json`, applied at once, checked when saved.

Every adjustable setting also has an environment variable (the commented-out section of `.env.example`), which only sets its starting value. A value saved in Settings wins over it; **Use default** next to a setting deletes the saved value and goes back to the environment's (or the built-in) value. So, to avoid two places disagreeing, set adjustable things in the web UI, and leave their variables unset.

### Updating

- **Unraid:** the Docker tab's update, like any other container.
- **Compose:** `git pull` (for the compose file and the skill), then `docker compose pull && docker compose up -d`. `IMAGE_TAG` in `.env` picks the tag. `.env` changes need the container recreated (`up -d` does it), because `env_file` is only read when the container is created.
- **`docker run`:** `docker pull ghcr.io/blender50/subwave-request-radio:latest`, then remove the container and run the same command again. `data/` keeps everything.
- **From source:** `git pull`, then restart it.

**Moving to the Unraid template** from a container you set up yourself (or from compose): point the template's **Data** at the folder that holds `state.json`, `settings.json` and `events.jsonl`. If it points one level off, the sidecar starts empty, with no errors, and your settings, set lists and history sit unused in the other folder. To fix it, stop the container, move those files into the Data folder and start it again.

Check the [changelog](CHANGELOG.md) for anything new in the skill: if `skill/request-radio` changed, copy it to SUB/WAVE again.

## Tuning

```bash
TOKEN=$(grep ^HOOK_TOKEN= .env | cut -d= -f2-)   # or paste your HOOK_TOKEN (Unraid: the container's settings)
# How artist radio would rank similar artists (✓ = playable)
curl -s -H "Authorization: Bearer $TOKEN" "http://127.0.0.1:7711/debug/candidates?artist=Sarah%20Harmer&limit=25" \
  | jq -r '"min genre: \(.minGenre)", (.rows[] | "\(if .accepted then "✓" else "✗" end) \(.genre)\t\(.via)\t\(.artist)")'
# What the librarian would add to Lidarr
curl -s -H "Authorization: Bearer $TOKEN" "http://127.0.0.1:7711/debug/gaps?artist=Sarah%20Harmer" | jq
# Inject a request without going through the booth
curl -s -X POST -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"text":"play Foster the People","name":"sam"}' http://127.0.0.1:7711/simulate-request
```

`/simulate-request` skips the booth, so nothing is queued for the request itself. Set `DRY_RUN=true` to log queue and say calls instead of making them. A dry run still reads SUB/WAVE's real queue.

## Endpoints

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/health` | none | Liveness check |
| GET | `/status` | none | Current mode and seed (used by the skill) |
| POST | `/hook` | Bearer | SUB/WAVE webhooks |
| GET | `/debug/candidates?artist=` | Bearer | Similar-artist scoring for an artist |
| GET | `/debug/gaps?artist=` | Bearer | Missing close relatives, and what would be added to Lidarr |
| GET | `/report?hours=&format=text` | Bearer | Preview the daily report (HTML by default) |
| POST | `/report` | Bearer | Email the report now |
| POST | `/simulate-request` | Bearer | Inject a request for testing |
| POST | `/reset` | Bearer | Clear show state (this also forgets the current seed) |

## Known limits

- **A request can't jump a track Liquidsoap has already taken** (usually only in the last seconds of a song). Our own not-yet-playing picks are removed to make room; the station's own picks are left alone.
- **SUB/WAVE rate-limits requests per listener** ("slow down — try again shortly"). A rate-limited request never reaches the sidecar.
- **Show settings like Clean show and excluded album kinds** apply to the station's own picks, not to tracks queued through `/dj/queue-track`.
- **Country radio counts the UK as one country.** "Scottish" or "Welsh" gives British radio: MusicBrainz often records a city rather than the nation, so the sidecar can't reliably tell England from Scotland.
- **Last.fm `artist.getSimilar` / `track.getSimilar` need a Pro subscription,** so Deezer is used instead. If `LASTFM_API_KEY` is set, Last.fm is tried first, and switched off on the Pro error.

## Compatibility

The sidecar leans on a few things SUB/WAVE doesn't document as a stable API, so a SUB/WAVE upgrade can break parts of it:

- **`DELETE /api/dj/queue/:trackId`** (request promotion). It's in SUB/WAVE's `routes/dj.ts` but not its OpenAPI. Without it, set `PROMOTE_REQUESTS=false`.
- **The `/api/state` queue fields** (`requestedBy`, `queuedAt`, `airsAt`) used to tell the booth's tracks from ours.
- **The tagger run-log wording** that the library-health panel reads for the size/change-time split.

`docs/` holds the write-ups filed upstream about these and about Last.fm's Pro requirement (SUB/WAVE #2401).

## Development

```bash
npm test   # rules, engine, picker and Lidarr tests with mocked SUB/WAVE / Navidrome / Deezer / Lidarr
```

No dependencies: Node 22 standard library only.

Every change adds a line to `CHANGELOG.md` under **Unreleased**, in the same commit.

**Releases:** the Image workflow (`.github/workflows/image.yml`) runs the tests on every push and pull request. A push to `main` publishes `:edge`; a `vX.Y.Z` tag publishes `:X.Y.Z`, `:X.Y` and `:latest`. Once that image is up, the same tag run creates the GitHub Release, with its notes taken from the version's CHANGELOG section, so the repo's latest release is always the image Unraid pulls. To release: move the **Unreleased** entries under a new `## [X.Y.Z] - date` heading, set `version` in `package.json`, commit, then push the tag `vX.Y.Z`. The run stops before publishing anything if the tag doesn't match `package.json` or the CHANGELOG has no section for it.

## Changes

See [CHANGELOG.md](CHANGELOG.md).

## Say hi

If you run Request Radio, tell me about it in [Discussions](https://github.com/blender50/subwave-request-radio/discussions/1): your setup, what works, what doesn't, what you'd like next. Bugs go in [issues](https://github.com/blender50/subwave-request-radio/issues).

## License

MIT, the same as SUB/WAVE. See `LICENSE`.
