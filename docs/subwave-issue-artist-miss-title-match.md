An artist request with no library match is answered with a title fragment match (confidence 1, artistMiss null)

**Version:** v1.37.0 (subwave-aio-heavy). Request matching: Agent-assisted. Model: ollama:qwen3.5:9b.

**What happened**

A listener asked for an artist the library doesn't have: "play PJ Harvey please". The booth queued Van Morrison's "Whatever Happened to P.J. Proby", apparently on the "P.J." in the title, and reported it as a confident match.

From `requests.log`:

```
"text":"play PJ Harvey please","status":"resolved","path":"agent","classification":"named-song-or-artist",
"stages":["classified","local-literal"],"candidateCount":8,"confidence":1,"artistMiss":null,"outcome":"matched",
"track":{"title":"Whatever Happened to P.J. Proby","artist":"Van Morrison"},
"ack":"Platter Pete, you asked for PJ Harvey, but we're spinning Van Morrison's tribute to P.J. Proby instead. …"
```

From `events-*.jsonl` (same trace):

```
navidrome search3 "PJ Harvey" (songs 100 / 25 / 25, artists 5)   → count 0, three times
navidrome search3 "PJ Harvey" / "pj" / "harvey" (artists 10)       → count 0, each
llm djAgentRequest  via ai-sdk:agent:recovery  ok 7.6 s
tool searchLibrary {"query":"PJ Harvey"}  → resultCount 8
tool topSongsByArtist {"artist":"PJ Harvey"}
llm djAgentRequestRepick  ok 3.4 s
pick.repicked  agent request  to 65eUzJY5…  candidates 8
```

Every Navidrome lookup for the artist returned nothing, yet `searchLibrary` handed the agent 8 candidates, and the re-pick chose one whose title contains "P.J.". The request is then logged as `outcome: matched`, `confidence: 1`, `artistMiss: null`.

The intro written for it also stated that P.J. Proby is "the legendary singer-songwriter from Belfast" (he is American; Van Morrison is from Belfast), but that is the model, not the matcher.

**Expected**

When a request names an artist and the library has no track by them (every artist and song lookup empty), it's an artist miss: `artistMiss` set, confidence below 1, and the answer chosen from similar artists the library does have (the way a DJ would: "no PJ Harvey on the shelves, here's something in that vein"), or an honest "not in the library". A song whose title merely contains part of the artist's name shouldn't count as a match for an artist request.

**Possible fixes**

- Don't let a title-token match from `searchLibrary` satisfy a request the classifier marked as a named artist, unless the artist lookups also found that artist.
- When the artist lookups are all empty, set `artistMiss` and steer the agent to similar artists, rather than the loose candidates.

Context: I run a sidecar (Request Radio, https://github.com/blender50/subwave-request-radio) that builds a run on the closest relative of a missing artist. It now takes out a stand-in like this when it's still in the queue, but other stations would get the title match.

Filed as https://github.com/perminder-klair/subwave/issues/2614
