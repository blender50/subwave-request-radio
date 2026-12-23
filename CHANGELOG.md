# Changelog

Notable changes to subwave-request-radio. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added
- **Discussions are open.** If you run Request Radio, [say hi](https://github.com/blender50/subwave-request-radio/discussions/1): a line near the top of the README and a Say hi section point there.

### Docs
- **docs/subwave-issue-dj-states-wrong-time.md:** filed as [SUB/WAVE #2763](https://github.com/perminder-klair/subwave/issues/2763). An ident written at 10:45 said "ten minutes past ten" although its prompt had the right time and said never to give the hour; two links got the time wrong too. Suggests a regex post-check and leaving clock times out of the recap.
- **README: a suggested show brief.** Step 4 of Install now has a brief to start from. It credits a listener only by the name their request came with, because the brief reaches every segment, and "credit whoever asked by name" once had the DJ invent a requester in a time check (SUB/WAVE #2644). It also leaves out what plays next (the DJ can't see the sidecar's plans) and inviting requests (the sidecar's own prompts back off over a long quiet).
- **docs/subwave-issue-dig-airs-at-track-end.md:** filed as [SUB/WAVE #2756](https://github.com/perminder-klair/subwave/issues/2756). A now-playing dig aired in the last seconds of "Hey Boy Hey Girl", the right place since #2275, but worded as its intro ("And now…").
- **docs/subwave-issue-dig-invented-sample.md:** filed as [SUB/WAVE #2757](https://github.com/perminder-klair/subwave/issues/2757). The same dig said "Hey Boy Hey Girl" is built on "The Great Gig in the Sky"; it samples "The Roof Is on Fire". Suggests checking that a named work appears in the search results, and MusicBrainz sample relationships.

## [0.15.3] - 2026-12-21

### Fixed
- **The same song back to back.** Christmas radio queued Frank Sinatra's "Silent Night" and then Dean Martin's: each pick follows the sound of the one before, and nothing sounds more like a "Silent Night" than another one. A song (by title, whoever sings it, with "(Remastered)" or " - Live" ignored) now isn't picked again until 25 tracks have aired, in every kind of run. Our picks still in the queue count as already played.

## [0.15.2] - 2026-12-21

### Changed
- **A style run answers its own request.** For "Xmas jazz" the booth queued Beastie Boys' "Flute Loop", and for "Christmas jazz" RAYE live *at Montreux Jazz Festival*: the booth's guess at the style, played before the run started. When a request starts a style, Christmas or country run, the booth's track for it now comes out of the queue, so the run's first pick plays next. Artist and song requests keep the booth's track, which is what was asked for. A removed track that fits the run can still be picked later.

### Fixed
- **"Santa Fe" isn't Christmas.** A title with "Santa" counted as a Christmas song, so Christmas Jazz radio played Van Morrison's "Santa Fe" and Harry Connick, Jr.'s "On the Atchison, Topeka and the Santa Fe". Santa as a place (Santa Fe, Santa Monica, Santa Cruz, Santa Barbara…) no longer counts.

## [0.15.1] - 2026-12-21

### Fixed
- **Christmas jazz was Bob Dylan and Blue Rodeo.** v0.15.0 counted anyone with a single jazz-tagged track as a jazz player, and loose album tags made Dylan and Blue Rodeo qualify, so "play Christmas jazz" queued "I'll Be Home for Christmas" and "If We Make It Through December". An artist now plays a style when a third or more of their other tracks carry it. A Christmas track also counts if one tag says both ("Christmas Jazz"). With too few of those, it's the jazz run with them mixed in, as before.

## [0.15.0] - 2026-12-21

### Added
- **Christmas in a style.** "Christmas jazz", "jazzy Christmas", "country Christmas" and "holiday blues" used to fall through to a name lookup and come back not found. Now they're a Christmas request in that style: the Christmas songs by artists who play it in your library (a jazz player's Christmas album counts, even tagged only "Christmas"), or tagged with it, as Christmas Jazz radio. With fewer than 8 of those, it's the style's own run with its Christmas songs mixed in; with too little of the style too, plain Christmas radio. It works in any month, like any Christmas request.

### Changed
- **README: moving to the Unraid template.** Under Updating: point the template's Data at the folder that holds `state.json`, because a path one level off starts the sidecar empty without an error, and how to move the files if that happened.

## [0.14.11] - 2026-12-20

### Fixed
- **The era marked down a contemporary.** v0.14.10 judged a pick by its track's year, so Tony Bennett, Oscar Peterson's exact contemporary, fell from 1.00 to 0.24 because the track it found was from his 2006 *Duets*; Van Morrison and Jeff Beck dropped too. A pick outside the seed's era is now let off when the artist's own studio albums overlap that era: a contemporary, whatever year this track is from. Only an artist whose whole studio career lies outside it is marked down (Midnight Oil, The Police, Level 42, Beastie Boys still are).

### Changed
- **Contemporaries by their whole discography.** The era check now asks Lidarr for a candidate's full discography (every studio album, monitored or not, from MusicBrainz) to decide whether they're the seed's contemporary, instead of only the albums of theirs in the library: owning just Tony Bennett's 2006 *Duets*, he's still a 1950s artist. The seed's own era still comes from the albums you own, which keeps it tight. A soundtrack's track artist or a duet credit (not Lidarr artists) falls back to the library's albums.

## [0.14.10] - 2026-12-20

### Changed
- **The era counts in the style match.** Tags alone can't tell Midnight Oil's "Rock, Jazz" album from a jazz record, and after v0.14.9 Oscar Peterson radio still let in Midnight Oil, Beastie Boys and Level 42. The year can. The seed's era is the span of their **studio albums** in the library (original release year where tagged; compilations, live records and soundtracks left out), with 8 years' grace either side; a pick from further off has its style match faded (to 30% some 28 years out). No era when the years can't be trusted: an artist owned only as later compilations (Robert Johnson's 1930s recordings) gets none, and a pick from a compilation or live album isn't marked down (a 1990 Billie Holiday collection is still 1950s jazz). Relatives still qualify outright; the era only changes their rank. Navidrome's OpenSubsonic album fields (release types, compilation flag, original release date) supply all of it.

## [0.14.9] - 2026-12-20

### Changed
- **Fewer request prompts to an empty room.** A muted player overnight was asked for requests every six tracks, about every 25 minutes, until morning. The sidecar now asks after `PROMPT_FOR_REQUESTS_EVERY` quiet tracks, then after twice that, then four times (6, 12, 24 by default), then stays quiet until a request comes in, which starts the count again.

### Fixed
- **Style match, tightened further (Oscar Peterson radio).** After v0.14.8, Midnight Oil ("Rock, Jazz") and Blue Rodeo still matched a seed tagged just "Jazz" well. Two changes: a profile of only one or two of the artist's own tags is filled out with their MusicBrainz tags (bebop, swing, cool jazz…), which also widens the genre fill to those; and on the candidate's side every tag counts alike, with a tag that is a kind of the seed's genre ("Vocal Jazz", "Nu Jazz") counting as the seed's sound and "Rock" not. Real jazz (Max Roach, St Germain, Tony Bennett) now ranks above a rock album that lists Jazz.

## [0.14.8] - 2026-12-20

### Fixed
- **Oscar Peterson radio played The Beatles, Van Morrison and The Police.** Style match only asked how much of the seed's sound a candidate shares. Oscar Peterson's album is tagged just "Jazz"; Abbey Road's tracks carry all 24 of its album tags, Jazz among them, so they matched perfectly (1.00), as did most of a library whose albums list many genres. It's now two-way: it also asks how much of the candidate is that sound (rarity-weighted), so Tony Bennett (Vocal Jazz, Jazz, Traditional Pop) still qualifies and a rock album with a stray Jazz tag doesn't. Relatives you own still qualify outright.

### Docs
- **docs/subwave-issue-test-corrections-voice.md:** filed as [SUB/WAVE #2675](https://github.com/perminder-klair/subwave/issues/2675). Test corrections speaks in the station's default engine (Piper), not the DJ persona's voice (Kokoro), so a respelling or a pause can't be judged before it airs.

## [0.14.7] - 2026-12-19

### Fixed
- **"Radiohead is on order" after Radiohead had landed.** In a set in a missing artist's vein, the artist landed eight minutes in and "All I Need" was queued, but the set's held line ("Radiohead is on order and not in the stacks yet, so here's a set in that vein") was still waiting and went out around their own track. v0.14.4 covered runs built on a stand-in, not sets in a missing artist's vein. Now, when the artist's first track is queued there, a line still waiting is dropped and the DJ says "Radiohead just came into the stacks, so here's the one you asked for" over it.

## [0.14.6] - 2026-12-18

### Fixed
- **The Avett Brothers as Gang of Four's closest sound.** With none of an artist's relatives in the library, the closest sound was judged from Deezer's album genres, broad families ("Rock", "Alternative") that take in stray library tags ("Alternative Folk"): Gang of Four's stand-in run was The Avett Brothers, and Yeah Yeah Yeahs' opened with them too. The artist's MusicBrainz tags now come first: specific, community-voted ("post-punk", "dance-punk", "new wave"), and matched to the library's own genre names (Post-Punk, New Wave), so the closest sound is from the same scene. The tags of relatives you own still come first for a set in a missing artist's vein; Deezer's families are the last resort. Tools → Similar artists shows `genre(musicbrainz)`.

### Docs
- **docs/subwave-issue-invented-requester.md:** filed as [SUB/WAVE #2644](https://github.com/perminder-klair/subwave/issues/2644). SUB/WAVE's DJ credited "a request from Elena" in an hourly check-in; no such listener exists (the logs hold only the track "Helena Beat").

## [0.14.5] - 2026-12-18

### Changed
- **The library is checked for an ordered artist every 3 minutes, not 10** (Settings → Artist radio, `ARRIVAL_CHECK_MINUTES`, 1–30). Alice Merton's album was in Navidrome two minutes after Lidarr added it, and Sinatra's sat there a few minutes before the 10-minute check found him. A run waiting on a requested artist (a set in their vein, or a run on a stand-in) now notices them sooner, so they take over sooner. Each check is one Navidrome search.

## [0.14.4] - 2026-12-18

### Fixed
- **Two contradictory lines when the requested artist arrives at once.** Alice Merton's album reached Navidrome two minutes after Lidarr added it, so the run moved to her before its first track aired, and the DJ read the held stand-in line and the arrival line together: "…let's roll with Beck for now… Alice Merton just came into the stacks…". When the run moves to the requested artist, a stand-in line still waiting to be said is now dropped; the arrival line says it all.

## [0.14.3] - 2026-12-18

### Changed
- **The requested artist takes over the run when they land.** Asked for Frank Sinatra (not in the library), the run was built on Joe Jackson; when *The World We Knew* reached Navidrome, "Somethin' Stupid" played with "Frank Sinatra just came into the stacks…", and then it was Joe Jackson radio again (Bryan Ferry, Roxy Music). WWARDJD: the stand-in only stood in because Sinatra wasn't there. Now, when the requested artist arrives mid-run, the run becomes theirs: "Frank Sinatra radio", their share and their relatives, the same run carrying on (one set list) with no new Lidarr pass. The DJ adds "We'll stay with Frank Sinatra a while."

## [0.14.2] - 2026-12-18

### Fixed
- **A two-minute wait after the booth's cooldown refusal.** "play Frank Sinatra": the booth read the name as CAKE's song, which had aired an hour before, and refused it ("'Frank Sinatra' just spun"). Nothing was queued, but it isn't recorded as a no-match, so the sidecar waited out `REQUEST_MATCH_TIMEOUT_S`. A refusal by the booth's repeat cooldown (`pickSource …:cooldown` in SUB/WAVE's request log) now ends the wait at once, like a no-match.
- **A Christmas album fetched for a crooner.** Lidarr's Popular pick added Nat King Cole's *The Christmas Song*: Deezer's top tracks follow recent listening, so in December they're Christmas songs. Christmas tracks are now left out of that count, and a Christmas album is never the pick (Popular, Newest, or the vote fallback) unless it's the artist's only album.

## [0.14.1] - 2026-12-18

### Fixed
- **"play Frank Sinatra" became CAKE's song "Frank Sinatra".** With no Sinatra in the library, a bare name fell through to a title match, so the run was song radio on CAKE, Lidarr looked around CAKE, and Sinatra was never ordered. WWARDJD: a DJ hears the artist. A name that isn't an artist in the library is now checked against Deezer first: a well-known artist by exactly that name (50,000+ fans, so an obscure act called "Holiday" doesn't take over Madonna's song) is a miss for that artist: a set in their vein, the closest relative or sound, and Lidarr. Wording settles it too: "some Frank Sinatra", "music by…", "anything by…", "the artist/band…" and "… radio" always mean the artist and never match a title; "the song Frank Sinatra" means the song.

## [0.14.0] - 2026-12-18

### Changed
- **No two-minute wait after the booth finds nothing.** The booth said "No Eminem found" at 5:48 and the run on his closest relative started at 5:50: the sidecar waited out `REQUEST_MATCH_TIMEOUT_S` for a stand-in that wasn't coming. With SUB/WAVE #2630 (a named artist or song the library lacks now always ends as no-match), that would have been every missed artist. While a request waits, the sidecar now reads SUB/WAVE's own request log (`GET /requests`, admin; what its Dash Requests card shows): as soon as the booth ends that listener's request as no-match (or it fails), the sidecar falls back at once (a set in the artist's vein, the closest relative, or the closest sound). The timeout stays as the safety net.

## [0.13.7] - 2026-12-17

### Fixed
- **Daily report: "501 5.1.7 Bad sender address syntax".** With *Report: from* set to `Request Radio steve@…` (no angle brackets), the whole string went to the mail server as the sender address. Unraid's template page hides `<…>` in a hint, so its example ("Request Radio <radio@example.com>") showed without them. The sender and recipients are now read with or without the brackets (or as a bare address), the From/To headers are written properly, and a value with no address at all is reported as such. The template's hint now shows the brackets.

### Docs
- **docs/subwave-issue-piper-phoneme-map.md:** filed as [SUB/WAVE #2623](https://github.com/perminder-klair/subwave/issues/2623). SUB/WAVE's bundled Piper (2023 binary) fails on the default voice's current phoneme map ("aɪ is not a single codepoint"), so Piper, the default engine and Kokoro's fallback, can't speak lines with that vowel.

## [0.13.6] - 2026-12-17

### Security
- **Every web UI API call needs the `X-SRR` header, reads included.** CodeQL flagged server-side request forgery (`js/request-forgery`): Settings → Request parsing's List models and Test fetch the model server address given in the request. That's intended (a signed-in admin naming their own server), and was already behind sign-in, a `SameSite=Strict` session cookie and an http(s)-only, no-credentials check; but read requests didn't need the header that write requests did, so the cookie was the only guard against another site triggering them. Now every API call needs the header, which another site can't make a browser send. The live feed is exempt (a browser's `EventSource` can't add headers).

## [0.13.5] - 2026-12-16

### Fixed
- **Song radio became one artist's radio.** Asked for "Can't Hold Us", the queue filled with Macklemore & Ryan Lewis: the requested song's artist skipped the artist spacing (meant for artist radio, where the artist has their own share) and also ranks highest among the sound-alikes. In song radio they're now spaced like anyone else (`MIN_ARTIST_GAP`, 3 by default), so the run is songs that sound like the request, with its artist back now and then.

## [0.13.4] - 2026-12-16

### Fixed
- **A late answer dropped by the next request.** Eminem landed and "Without Me" was queued for Platter Pete's earlier request; then he asked for "Can't Hold Us", and clearing the old run's picks took "Without Me" out too (with its "just came into the stacks" line). A track queued because a requested artist arrived is now a request answer, not filler: it keeps its place when a newer request, or a run started from the web UI, clears the old run. The show ending, or Clear on the Live page, still clears it.

## [0.13.3] - 2026-12-16

### Fixed
- **The listener's spelling, reused.** "play eminem" went to the DJ ("I can't find eminem in the stacks"), the Suggestions list and Lidarr as "eminem". A missed artist now goes by their own spelling from Deezer ("Eminem"; "Yeah Yeah Yeah's" → Yeah Yeah Yeahs). Only the same name spelled differently is replaced (case, spacing, punctuation, a letter or two), never a different name.
- **Four tracks from one soundtrack.** Paul Oakenfold's *Swordfish* tags every track Electronic, Breaks, Trance, Hip Hop…, so its tracks all scored alike and genre fill kept returning to it (Lemon Jelly, Patient Saints, Jan Johnston, the John Travolta intro). Other artists' picks now take one track per album (folder) per run; the requested artist's own albums, and a relative's own album, aren't held to it.

## [0.13.2] - 2026-12-16

### Fixed
- **Intros and an 18-minute live mix as picks.** Apollo 440 radio's genre fill queued John Travolta's "Swordfish (intro)" and The Orb's 18-minute "Ultraworld" live mix. No pick is now a skit, interlude, or "(intro)"/"(outro)" cut (a song simply called "Intro" still plays; Settings → Artist radio → Skip intros, skits and interludes, `SKIP_FILLER`, on by default). Other artists' tracks must run between 90 seconds and `MAX_FILL_MINUTES` (Settings → Artist radio, 10 by default, 0 for no limit); the requested artist's own tracks can be any length, so a Minutemen run keeps its 80-second songs.

## [0.13.1] - 2026-12-16

### Fixed
- **No relatives owned, an unrelated stand-in kept.** Asked for Macklemore, with none of his Deezer relatives in the library, the run became William Shatner radio: the booth's stand-in was kept because there was no relative to judge it by. Now the stand-in is judged by sound (the requested artist's style, as Tools → Similar artists scores it): if it doesn't fit and something in the library does, it makes way and the run is built on the best fit (the Beastie Boys, say), leaning toward the requested artist and playing them once they land. Runs with no booth track (web UI, timeout) do the same instead of saying "can't find".
- **An artist billed with someone.** "Macklemore & Ryan Lewis" (where "Thrift Shop" lives) didn't count as Macklemore: a request for him missed it, and its arrival in the library wasn't noticed. A request, and the library check for a missing or on-order artist, now count "X & Y", "X feat. Y" and "X with Y" as X. Artists are spaced apart by the act, so "Elvis Costello" and "Elvis Costello & The Attractions" don't play back to back.
- **A Lidarr add that failed.** Lidarr timed out adding Macklemore, and he was never tried again or suggested. A failed add is now tried once more two minutes later; if that fails too, the artist goes on the Suggestions list, and a later request tries again. Adds that failed before this release count as untried.

## [0.13.0] - 2026-12-16

### Added
- **Set lists, saved as playlists.** Each run keeps what it played, in order: the booth's track for the request, then the run's picks (station picks in between stay out). The Live page lists the last 20 runs, with their tracks; **Save as playlist** creates a Navidrome playlist named after the run, requester and day, which shows up in SUB/WAVE's Playlists to rename, reorder, pin to a show or put on air. A run still on air can be saved again as it grows (a new playlist, so edits to the earlier one stay). Settings → Playlists: save every run automatically when it ends (`PLAYLIST_AUTO_SAVE`, off), the shortest run to save (`PLAYLIST_MIN_TRACKS`, 4), and public playlists (`PLAYLIST_PUBLIC`, on: needed if SUB/WAVE signs in to Navidrome as another user). Set lists survive the show ending.

### Changed
- **"monitored again after its refresh" says why nothing was searched:** `reason: has files` (already downloaded) or `reason: album not found` (the album to fetch isn't under that artist in Lidarr).

## [0.12.3] - 2026-12-16

### Changed
- **A stand-in's run leans toward who was asked for.** Lou Reed's run, built on Bob Dylan, followed Dylan's relatives into country (Johnny Cash). WWARDJD: asked for Lou Reed with none in the crate, reach for the nearest thing to *Lou Reed*. In a run on a stand-in, a candidate's style now counts half the stand-in's sound and half the requested artist's (the tags of their other relatives you own), and being one of the requested artist's relatives adds to the score. The stand-in's own tracks and the bar to qualify are unchanged.

## [0.12.2] - 2026-12-16

### Added
- **The requested artist, once they land.** Asked for Lou Reed (two relatives owned), the run became Bob Dylan radio while Lidarr fetched *Transformer*, and Lou Reed would never have joined it. A run built on a stand-in now checks the library every 10 minutes; when the requested artist arrives, one of their top tracks plays next, once, and the DJ says "Lou Reed just came into the stacks, so here's the one you asked for, Platter Pete."

- **A stand-in's run leans toward who was asked for.** Lou Reed's run, built on Bob Dylan, followed Dylan's relatives into country (Johnny Cash). WWARDJD: asked for Lou Reed with none in the crate, reach for the nearest thing to *Lou Reed*. In a run on a stand-in, a candidate's style now counts half the stand-in's sound and half the requested artist's (the tags of their other relatives you own), and being one of the requested artist's relatives adds to the score. The stand-in's own tracks and the bar to qualify are unchanged.

### Fixed
- **An open web UI tab after an update.** The version badge showed the new release while the page still ran the old code (missing the new "isn't in the library" note, for one). The page now reloads itself when the sidecar's version changes (checked every 10 minutes).

## [0.12.1] - 2026-12-16

### Fixed
- **A missing artist under the listener's spelling.** "Play Yeah Yeah Yeah's" ran as "Yeah Yeah Yeah's radio": Lidarr couldn't find the band, and the library check would never have matched them. The run now takes the proper name from Deezer (Yeah Yeah Yeahs) for the label, the DJ, Lidarr and the library check.
- **"A set in Yeah Yeah Yeah's's vein".** The DJ now says "A set in the vein of the …".
- **Genre fill ahead of relatives.** The set opened with The Avett Brothers (genre fill) rather than one of the band's relatives. In a missing-artist run, relatives you own now come first; genre fill only when none is free.
- **Odd genre fill.** Deezer's broad families ("Rock", "Electro") mapped onto stray library tags (Christian Rock, Ambient House). For a missing artist, the fill now searches the tags their owned relatives carry.
- **Tools → Similar artists** works for artists not in the library: it shows the relatives a run for them would draw on.
- Two runs for different missing artists could share one candidate list.

### Changed
- A set in a missing artist's vein needs at least three relatives you own (was two); with fewer, the run is built on the closest one.

## [0.12.0] - 2026-12-16

### Added
- **A set in a missing artist's vein.** Asked for PJ Harvey (not in the library), the show became "The Kills radio": the closest relative we own took the centre, with its own share and its own relatives (The Raconteurs is close to The Kills, further from PJ Harvey). Now, when at least two of the requested artist's relatives are on the shelves, the run is centred on the requested artist: "PJ Harvey radio" with no PJ Harvey yet, picked from her relatives as ranked in Tools → Similar artists. The DJ says "No PJ Harvey on the shelves yet, so here's a set in that vein", or "PJ Harvey is on order and not in the stacks yet…" when Lidarr has her. Every 10 minutes the sidecar checks the library: once Lidarr's download lands, the artist joins the run, opening the next stretch with one of their tracks, then at the usual share. With fewer relatives owned, the run is built on the closest one, as before.

### Fixed
- **"Slot frees 8:16 AM"** for a slot that frees tomorrow: the Lidarr limit shows the day when it isn't today ("Thu 8:16 AM").

### Added
- **docs/subwave-issue-artist-miss-title-match.md:** filed as [SUB/WAVE #2614](https://github.com/perminder-klair/subwave/issues/2614). An artist request with no library match ("play PJ Harvey") was answered with a title fragment match (Van Morrison's "Whatever Happened to P.J. Proby"), logged as confidence 1 with no artist miss.

## [0.11.1] - 2026-12-16

### Fixed
- **A poor stand-in played first.** Asked for PJ Harvey (not in the library), the booth matched the name to a song title and queued Van Morrison's "Whatever Happened to P.J. Proby". The sidecar already built the run on the closest relative it owns (The Kills), but the booth's track played first. When the booth's stand-in isn't a relative of the requested artist and is still waiting in the queue, it is now taken out, and the run's first track answers the request (Settings → Queue → *Replace a poor stand-in with the closest relative*, `REPLACE_POOR_STANDIN`, on by default). A stand-in the mixer already has plays out, with the "here's a little …" line as before. Song requests are left alone.
- **"line up some The Kills".** Names starting with "The" read "line up The Kills".

## [0.11.0] - 2026-12-15

### Added
- **A run can end on its own.** Settings → Show → *End a run after this many minutes without a new request* (`RUN_MAX_MINUTES`). 0, the default, keeps a run until the next request, as before. Steering counts as a request. When it ends, our queued picks play out, the station's picker takes over, and the DJ opens the request line: "That's our Elvis Costello & The Attractions radio stretch. Requests are open…". One request had steered the show for two hours.
- **Christmas songs only when asked.** Settings → Christmas → *Christmas songs only when someone asks for them* (`CHRISTMAS_ONLY_WHEN_ASKED`): kept out of every other run, even in the season ("Must Be Santa" turned up in an Elvis Costello run on December 15). Asking for Christmas music, or for a Christmas song by name, still plays them.

### Changed
- **The request-radio skill talks about the music, not the run.** Once a run is on air, its brief tells the DJ not to announce it again ("we glide into…"), recount who asked or count tracks, and to talk about the artist and the records instead; the run can be named in passing. Its cooldown is 30 minutes (was 15), and it no longer passes the track count. Copy the updated skill to SUB/WAVE (README, Install step 3), keeping your `SIDECAR_URL`.

## [0.10.5] - 2026-12-15

### Fixed
- **"Can't find" for an artist Lidarr had just added.** The DJ's line for a stand-in is written when the run is set up, and the librarian adds the requested artist to Lidarr alongside, a few seconds later. So by the time the line aired, The Style Council was already on order, but the DJ still said "I can't find The Style Council in the stacks". The line is checked again when it airs: "The Style Council is on order and not in the stacks yet, so here's a little Portishead while I line up some Elvis Costello."

### Changed
- **Tools → Lidarr limit** says how many artists were added by hand (from the Suggestions list) in the last 24 hours, which the limit doesn't count.

## [0.10.4] - 2026-12-15

### Added
- **Popular / Newest on the Suggestions list.** Each suggestion has two checkboxes (your Lidarr album setting ticked by default); Add gets each ticked album, once if both are the same record. The choice is kept for the album retries.

### Fixed
- **No album for artists that only have compilations.** Adding Muddy Waters or John Lee Hooker monitored nothing: an add takes a studio album, and Lidarr's metadata for early blues artists is mostly compilations, so none was ever chosen, retries included. With no studio album, the best-known compilation is chosen by the same rules (never a live album or a single). Adds still waiting for an album pick this up at their next retry.

## [0.10.3] - 2026-12-15

### Fixed
- **A requested artist already in Lidarr but not yet playable counted as one you have.** Asked for Robert Johnson while Lidarr was still downloading him: the librarian saw him in Lidarr and applied "relatives of an artist you already have" (suggest), so Muddy Waters and the rest were only suggested. What decides is whether the station can play the artist: not in Navidrome means missing. The artist isn't added again but takes one of the request's slots, so with two per request the top relative is added.
- **Start run waited two minutes for a booth that never answers.** A run started from the web UI (or a test request) for an artist not in the library waited `REQUEST_MATCH_TIMEOUT_S` for a stand-in from the booth, which only answers requests from players. It now goes straight to the nearest artist you own.

### Changed
- **"On order."** When the requested artist is in Lidarr but not in the library yet, the DJ says so ("Robert Johnson is on order and not in the stacks yet…") instead of "can't find".
- **Relatives not added become suggestions.** The closest missing relatives a request didn't add (no slot left, or the daily limit) go on the Suggestions list, not only those the limit held back.

## [0.10.2] - 2026-12-15

### Fixed
- **The station's picker could slip a track into a run.** SUB/WAVE's picker starts choosing the next track when a song begins and can take several seconds; a run started in that window (a Start run three seconds after a track began, here) got the station's pick queued in the middle of it. While a run is on, a station automatic pick that appears is now taken out and the slot filled by the run: never a listener's request or a track queued by hand, and a row the mixer won't give back is left alone after one try, so it isn't retried on every poll.

## [0.10.1] - 2026-12-15

### Fixed
- **A run started from the web UI waited behind the station's leftover pick.** Start run removed the sidecar's own old picks but not the station's automatic ones (after a takeover, the previous show's), so one more of them played before the run. Now they make way too, as they do for a request that starts a run: only automatic station picks, never a listener's request or a track queued by hand, and nothing the mixer has already taken.
- **The DJ said "we're into" a run that hadn't started.** `/status` now has `airing`: "up-next" until the run's first track plays, then "on-air". The skill passes it on, and its brief tells the DJ to say the run is coming up rather than describe a change that hasn't happened. Copy the updated skill to SUB/WAVE (README, Install step 3), keeping your `SIDECAR_URL`.

## [0.10.0] - 2026-12-15

### Added
- **Take over from the Live page.** The On air cell has a **Take over** button: it puts the show on air now, until the schedule changes or for 30 minutes to 4 hours, through SUB/WAVE's own takeover (`POST /api/schedule/override`), so it switches at the next track and appears on SUB/WAVE's Schedule page like one started there. While it runs, the cell shows when it ends and an **End takeover** button. It only ends a takeover of this show; one of another show is replaced only if you start this one.

## [0.9.1] - 2026-12-15

### Added
- **Dismissed list, with Restore,** under Suggestions on the Tools page.
- **Reset the count** (Tools → Lidarr limit): frees every slot in the 24-hour limit at once. The adds stay in the history, marked as no longer counting.

### Changed
- **What Dismiss means.** A dismissed artist is never suggested or added automatically, a listener asking for it by name included. Asking for it yourself with Start run is a deliberate choice: it lifts the dismissal and follows "When a requested artist is missing". Before, a dismissal blocked even that, and couldn't be undone from the web UI.

## [0.9.0] - 2026-12-15

### Added
- **Add or suggest, separately for missing artists and for relatives.** Settings → Lidarr has two new choices. *When a requested artist is missing*: add (the artist, then its closest missing relatives, up to "Artists added per request") or suggest. *Relatives of a requested artist you already have*: add (as before), suggest, or off. Before, every artist or song request added relatives, so the daily limit filled up with relatives of artists already in the library. `LIDARR_WHEN_MISSING` and `LIDARR_RELATIVES` set the starting values; the defaults keep the old behaviour.
- **Suggestions list** on the Tools page: artists not added automatically (set to suggest, held back by the daily limit, or a listener request while adds are limited to the operator), most often suggested first, with why. **Add** gets one album as an automatic add does and doesn't count towards the daily limit; **Dismiss** keeps an artist off the list for good. The daily report lists new suggestions.

### Changed
- **The daily limit counts automatic adds only.** Adds made from the Suggestions list are listed, marked "by hand", but don't use a slot.
- **Tools → Library gaps** says what a request for that artist would do now: add, suggest, or nothing.

## [0.8.4] - 2026-12-14

### Fixed
- **A superseded request's booth track jumped the newer run.** Seconds after a listener asked for an artist the library lacks, a run was started from the web UI; the older request stopped waiting, as it should, but when the booth's stand-in arrived it was moved to play next, ahead of the new run. Runs started from the web UI have no booth track, but the operator's name matched the listener's, so the stand-in was taken for the web-UI run's own. Now a web-UI run never claims a booth track, and a superseded request's booth track plays where the booth put it.
- **Start run could start a run twice** (a double click, or Enter then a click). The button is disabled until the first press is answered.

## [0.8.3] - 2026-12-14

### Added
- **The version is visible.** The web UI's top bar shows the running version, linked to its release notes; `/health` answers `{"ok":true,"version":"…"}`; the start-up log line includes it.
- **Update hint.** Once a day the sidecar asks GitHub for the newest release and shows "vX.Y.Z available" beside the version (helpful outside Unraid, which has its own update check). `UPDATE_CHECK=false` turns it off.

### Fixed
- **Two requests from one listener a minute apart got crossed.** The booth tags its tracks only with who asked, so while one request was still waiting for the booth (two songs fit "Coffee"), the booth's track for the next one (Feist's "My Moon My Man") was taken as the first one's stand-in: the run was reseeded and a gap lookup ran for the wrong artist. A booth track now goes to the request it answers, never to another of that listener's requests, and a request still waiting when a newer one has started a run stops waiting: the newest request wins.

## [0.8.2] - 2026-12-14

### Fixed
- **"That Sarah Harmer song about coffee" made the DJ apologise for the right song.** The plain rules read the whole phrase as an artist name; SUB/WAVE's booth found "Coffee Stain", the sidecar treated it as a stand-in for that "name", and the DJ said "I can't find that Sarah Harmer song about coffee, but maybe we can roll with…" over the very song asked for. Now a booth track that answers the request (by the requested artist, and for a song request holding every word asked for) is taken as the answer: song radio built on it, announced as a plain hit.
- **Descriptions go to the model.** A short request that describes a song ("that … song about …", "the one with …", "called …") is still tried against the library as a name, so titles like "This Charming Man" keep working without a model, but it's flagged: a configured request-parsing model reads it first.
- **No Lidarr lookups for descriptions.** Lidarr was asked for an artist called "that Sarah Harmer song about coffee"; flagged phrases are never treated as artist names to fetch.

### Changed
- **One place for each setting.** Start-up values (connections, passwords, keys, the container) stay in the environment or the Unraid template; everything about how the show behaves is set in the web UI's Settings page. `.env.example` is now in two sections: the start-up values, then the adjustable settings as commented-out defaults (the defaults are unchanged, so an existing `.env` behaves the same). The Unraid template drops the 13 adjustable fields; an existing install keeps its saved values as starting values until you remove them.
- **README: Install covers every way to run it,** side by side: Unraid (Community Applications), Docker Compose, `docker run`, and from source with Node, then the same webhook, skill, show and Settings steps; a Configuration section explains start-up values versus Settings and which wins.

## [0.8.1] - 2026-12-14

### Fixed
- **Half-remembered song titles.** "That Sarah Harmer song about coffee" came back from the model as "Coffee", which isn't a title in the library, so the request fell back to an artist run. When a song request names the artist and no title matches exactly, the sidecar now looks through that artist's songs for the one whose title holds every word ("Coffee" → "Black Coffee"). Versions of one song (live, remastered, a demo) count once and the plain one plays; if two different songs fit, or the artist isn't in the library, it doesn't guess. Applies to the plain rules too ("play Coffee by Sarah Harmer").

## [0.8.0] - 2026-12-14

### Added
- **Settings → Request parsing.** The model server, the model and its timeout for requests the plain rules can't read are now set on the Settings page, like SUB/WAVE's own LLM setup. **↻ List** fills the model drop-down from the server (`GET /models`, works for Ollama, LM Studio and llama.cpp); **Test** sends a sample request, saved or not, and shows how it was understood and how long it took. The server URL refuses embedded credentials. `INTENT_LLM_URL` and `INTENT_MODEL` still work as the starting values.

### Changed
- **Thinking is off for request parsing.** Calls send `reasoning_effort: "none"`, the only switch Ollama's `/v1` honours for thinking models like qwen3.5 and gemma4; a server that rejects the field is asked again without it, and remembered.
- **No default model.** `INTENT_MODEL` was `gemma4:latest` when left empty, which could load a third model on Ollama and push out the DJ's. Now an empty model means rules only until one is chosen, and Connections says so.

## [0.7.0] - 2026-12-14

### Added
- **Choose who can add to Lidarr** (`LIDARR_ADD_FROM`, or Settings → Lidarr → *Adds come from*). `everyone` (the default, as before): any request can add, the requested artist when the library lacks it and its closest missing relatives. `operator`: only runs started from this web UI add; requests from SUB/WAVE's players still log their gaps to the shopping list but never touch Lidarr.
- **Releases follow the image.** A version tag's workflow run now creates the GitHub Release (notes from that version's CHANGELOG section) after the image is published, and refuses to publish anything if the tag doesn't match `package.json` or has no CHANGELOG section.
- **docs/subwave-issue-request-intro-backannounce.md:** filed as [SUB/WAVE #2595](https://github.com/perminder-klair/subwave/issues/2595). A request's intro can back-announce the track queued ahead of it; when the sidecar moves the request and removes that track, the intro names a song that never played, because SUB/WAVE's stale-link check skips request intros.

## [0.6.2] - 2026-12-14

### Fixed
- **Picks kept coming after the show ended.** When a poll noticed the show change, the sidecar removed its queued picks, but the rest of that poll read the state from before the reset: still on air, still seeded. It queued new picks into the next show, and lost track of them, so they were never removed. Seen when a Request Radio takeover was stopped: two Sarah Harmer-run tracks played into Sunrise Service.
- **A pick the sidecar couldn't remove is now logged** (`could not remove our pick`, with the reason). Only successful removals were logged before.

### Added
- **Listed in SUB/WAVE's Community Apps directory** (getsubwave.com/apps). `docs/img/card.png` is the directory card's screenshot, a 16:10 crop of the Live page.

## [0.6.1] - 2026-12-13

### Fixed
- **The "middle song" before a request.** A request queued behind the station's own pick (with nothing of ours queued, e.g. right after a restart or between runs) waited one song. The sidecar now moves a listener's request to play next past the station's automatic picks as well as ours. When the request starts a run, what it jumped no longer belongs: the station's automatic picks and our picks from the earlier run are removed, so the new run follows the request directly. A request the booth handles on its own (a mood, say) still plays next, but nothing is removed. Other listeners' requests and tracks queued by hand are never jumped or removed, and the track the mixer has already taken still plays out.

## [0.6.0] - 2026-12-13

### Changed
- **Requests move to play next instead of displacing our picks** (SUB/WAVE 1.36+). When a listener's request lands behind picks of ours, the sidecar now moves the request with `POST /dj/queue/move` (`to: "next"`) in one call; our picks stay queued behind it, with no re-picking. On an older SUB/WAVE it removes our picks as before. Suggested by SUB/WAVE's maintainer in [#2550](https://github.com/perminder-klair/subwave/issues/2550).
- **Removing our picks targets the exact queue row** (show end, a new run from the web UI): `DELETE /dj/queue/:trackId` with the row's `qid` and the queue's revision. The bare form removes the first row with that track, which could have been a listener's request for the same song. A queue that changed mid-edit is retried once against the new order.

## [0.5.2] - 2026-12-13

### Fixed
- **Unraid showed "not available" for updates.** The image is now published without build attestations, which added unknown-platform entries to its manifest that Unraid's update check can't read.

## [0.5.1] - 2026-12-13

### Added
- **PUID / PGID as environment variables.** Started as root with `PUID` set (an Unraid template, or `docker run -e PUID=99 -e PGID=100`), the container gives its data folder to that user and drops to it before starting. Compose's `user: PUID:PGID` works as before.

## [0.5.0] - 2026-12-13

### Added
- **Published image** on GitHub's container registry, `ghcr.io/blender50/subwave-request-radio`, for amd64 and arm64. A GitHub Actions workflow runs the tests on every push and pull request; a push to `main` publishes `:edge`, and a `vX.Y.Z` tag publishes `:X.Y.Z`, `:X.Y` and `:latest`.
- **docs/subwave-issue-ollama-thinking.md:** a draft SUB/WAVE issue. With the OpenAI-compatible provider pointed at Ollama, Chain-of-thought Off doesn't stop thinking, and a forced `tool_choice` breaks tool calls; the native Ollama provider fixes both.

### Changed
- **docker-compose.yml pulls the published image** (`IMAGE_TAG`, default `latest`) instead of building it. Updating is `docker compose pull && docker compose up -d`. Building from source is still a one-line switch (`build: .`).

## [0.4.0] - 2026-12-12

### Added
- **Country requests.** "Some Canadian music", "music from Australia", "CanCon" or "Aussie rock" turns the show into Canadian (Australian, …) radio: library artists from that country, each pick a sound-alike of the one before. A style word ("Canadian rock") narrows it when the library has enough tracks in that style. The DJ says "We're on Canadian radio now." A band named after a country (America, Japan) still wins when it's in the library.
- **Artist countries from MusicBrainz**, built in the background (one lookup a second, retrying when MusicBrainz is busy), kept in `data/countries.json` and checked every 3 hours for new artists (Lidarr's adds reach Navidrome at once; with nothing new a check costs one Navidrome call). Artists without a MusicBrainz id are matched by exact name, only when every match agrees. Fix any by hand in Settings → Show or `COUNTRY_FIXES` (`Sarah Harmer=CA; Air=FR`).
- **Genre requests.** "Some jazz", "blues radio" or "new wave music" turns the show into Jazz (Blues, New Wave) radio, from the library genre with that exact name, when it has at least 15 tracks. An artist with that exact name still wins.
- **Christmas radio.** "Christmas music", "xmas songs", "holiday music" or "carols" plays Christmas tracks: Christmas genre tags, tracks on Christmas albums and clearly Christmas titles. "Canadian Christmas" keeps a country run to Christmas songs. A bare "Holiday" is still treated as a song title.
- **No Christmas songs out of season.** Outside `CHRISTMAS_SEASON` (default 11-15..12-31), Christmas tracks are kept out of every other run unless someone asks for Christmas music or a Christmas song by name. Settings → Christmas, or `CHRISTMAS_OFF_SEASON` / `CHRISTMAS_SEASON`.
- **Web UI for country and genre runs:** the steering buttons that weight one artist are disabled (only "More like this track" applies), the share gauge reads "every artist", and Activity shows each pool's size ("Christmas pool: 140 tracks"). Pick sources read `country:sound`, `genre:style` and so on.
- **App icon** (`docs/icon.png`, `docs/icon.svg`), shown for the container on Unraid's Docker page through the `net.unraid.docker.icon` label.

### Fixed
- **The same artist could play twice in a row** when both queue slots were filled at once: the second pick was chosen before the first aired, so the "tracks before an artist can repeat" rule didn't see it. Our picks still waiting in the queue now count as the most recent plays. (Seen on a Canadian run: two Blue Rodeo tracks back to back.)

## [0.3.0] - 2026-12-12

### Added
- **Operator name** (Settings → Show, or `OPERATOR_NAME`). Runs you start from the web UI are credited as studio picks, for example "Sam in the studio picked The Kills. We're on The Kills radio now.", never as a listener's request. They show as "Sam (web UI)" in Activity and the daily report; with no name set, they show as "studio (web UI)".

### Changed
- **README:** the Development section notes that every change adds a `CHANGELOG.md` entry under Unreleased.

### Security
- **Web UI login compares passwords with scrypt** (a salted, deliberately slow hash) instead of SHA-256. This was flagged by GitHub code scanning (CodeQL). The password was never stored hashed; the hash only made the comparison constant-time, but scrypt also makes guesses expensive.
- **A test's URL check now compares the host exactly** instead of a prefix (CodeQL "incomplete URL substring sanitization", test code only).

## [0.2.0] - 2026-12-12

### Added
- **Connections panel** (Settings tab). It shows each service the sidecar uses (SUB/WAVE, Navidrome, Lidarr, email, the request-parsing model, Deezer, ListenBrainz, Last.fm) with its address, whether it's set up and whether it answers right now, plus **Send test email**. No password, key or token is ever shown.
- **One-step Lidarr add for `LIDARR_ALBUM_PICK=newest`.** The artist is added with Lidarr's own "Monitor: Latest Album" and an immediate search, so Lidarr's post-add refresh has nothing to undo.
- **The Activity feed shows what the DJ said**, and how many quiet tracks led to each request reminder.

### Changed
- **A run started from the web UI takes over straight away.** The old run's queued picks make way, so the new run starts after the current song, and "We're on X radio" waits until X is actually on air.
- **Re-monitoring a new Lidarr artist after Lidarr's refresh is now routine (info), not a warning.** It warns only if the same artist needs it more than twice.

### Fixed
- **ListenBrainz (and other distant hosts) failing with `ETIMEDOUT`** on hosts without IPv6 routing. Outbound connections now prefer IPv4 and allow 2.5 s per attempt instead of 250 ms. ListenBrainz timeouts also allow for its slow answers.
- **The Activity feed stuck on "Reconnecting…" after a sidecar restart.** It now checks the session, shows the sign-in when needed, reconnects, and skips lines it has already shown.

## [0.1.0] - 2026-12-12

First public release.

### Added
- **Request Radio show:** a listener request turns the show into artist radio (that artist plus similar artists from your library) or song radio (built around one song's sound), until the next request. Steering covers more, less, only them, mix it up, more like this, closer and wider.
- **DJ behaviour:**
  - the request plays before any of the sidecar's picks, and is promoted past them;
  - credits the listener and owns misses ("can't find X, but maybe we can roll with Y");
  - tolerates typos;
  - hands back to the station when nothing in the library fits;
  - asks for requests after quiet stretches, in rotating phrasings.
- **Similar artists:** Deezer relatives you own, Navidrome's similar songs, SUB/WAVE's CLAP sound-alikes (with genre tags looked up in Navidrome) and rarity-weighted genre overlap. Untagged artists borrow their genres from Deezer. ListenBrainz similar artists serve as a second opinion. Same-named artists on Deezer are told apart by MusicBrainz ID, by overlap with the albums you own, or by fan count.
- **Lidarr (optional):** fills library gaps around requests (the requested artist if missing, then its closest relatives), one studio album each, with a rolling 24-hour limit. Every add is tagged, and checked for a week to make sure it stays monitored.
- **Web UI:**
  - **Live:** steering, gauges, the queue and an activity feed;
  - **Settings:** tuning changes apply live, without a restart;
  - **Tools:** similar-artist explorer, library gaps, the Lidarr limit, a daily report preview, and SUB/WAVE library holds with a recommended answer.
- **Daily email report:** requests, Lidarr adds, misses and errors, and any waiting SUB/WAVE library hold.
- **SUB/WAVE skill** (`request-radio`), so the DJ's own links know what the show is built around.
- **Deployment:** Docker Compose for any host, with Unraid notes, a fully commented `.env.example`, and an MIT licence.

[Unreleased]: https://github.com/blender50/subwave-request-radio/compare/v0.6.0...HEAD
[0.6.0]: https://github.com/blender50/subwave-request-radio/compare/v0.5.2...v0.6.0
[0.5.2]: https://github.com/blender50/subwave-request-radio/compare/v0.5.1...v0.5.2
[0.5.1]: https://github.com/blender50/subwave-request-radio/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/blender50/subwave-request-radio/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/blender50/subwave-request-radio/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/blender50/subwave-request-radio/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/blender50/subwave-request-radio/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/blender50/subwave-request-radio/releases/tag/v0.1.0
