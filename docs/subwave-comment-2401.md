Confirming this is live on v1.35.0. A non-Pro key gets a 403 from `artist.getTopTags` with:

```json
{"message":"Pro Required - The owner of this API key must have an active Pro subscription to call this method","error":33}
```

A tagging run then logs one 403 per artist and enriches nothing:

```
[lastfm] artist.getTopTags → 403 for "Bob Dylan"
[lastfm] artist.getTopTags → 403 for "Van Halen"
Metadata fetched for 41 tracks (0 Last.fm, 0 lyrics, 0 original years)
```

Stored tags survive (thanks to #2295). The no-key fallback (Navidrome's `getArtistInfo2`) returns a biography and similar artists but no tags.

On the question of free alternatives, two that need no key:

- **MusicBrainz genres and tags:** `/ws/2/artist/{mbid}?inc=genres+tags`, and the same for release groups. SUB/WAVE already queries MusicBrainz for original years at 1 req/s, and Navidrome supplies the MBIDs. Coverage is thinner than Last.fm's crowd tags for small artists, but the genres are curated.
- **Deezer album genres:** `/artist/{id}/albums` gives each album a `genre_id`, and `/genre/{id}` gives the name. They're coarse (R&B, Pop, Rap/Hip Hop and so on), but present even for artists whose files carry no genre tags. A request-radio sidecar I run against SUB/WAVE uses them for exactly that case, and they've worked well.

Separately: error 33 could be handled as a known state rather than a failure. Log it once per run ("Last.fm lookups need a Pro key; skipping") and skip the remaining artists, instead of trying each one.
