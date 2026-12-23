**Title:** A now-playing dig airs at the end of its track but is worded as its intro ("And now…")

**Version:** v1.39.0 (aio), Ollama qwen3.5:9b

## What happened

From the booth log (times are when each item reached air):

```
6:30:33  "Hey Boy Hey Girl" by The Chemical Brothers   play   (after I skipped the track before it)
6:35:13  now-playing-dig
         "And now, from the chemical fog of '99, The Chemical Brothers' Hey Boy Hey Girl. …"
6:35:32  "Bullet Proof" by Morcheeba                    play
```

The line introduces "Hey Boy Hey Girl" ("And now…"), but it aired 19 seconds before that track ended, at the boundary into Morcheeba. Listeners hear an intro for a song that's finishing.

## Why it happens (as far as I can tell from the source)

`now-playing-dig` digs on the track on air when the skill runs (`services.nowPlaying()` in its `tool.mjs`). A skill segment is then held for the **next track boundary** (`runCapability` in `skills/_agent.ts`: "a held segment is queued … until its boundary"). So a dig that runs during track A airs at the end of A, on the way into B, while the model writes it as if A were just starting.

The skip before this track doesn't seem to matter: any dig that runs mid-track lands at that track's end.

Airing at the end of its own track is what #2275 asked for, and it's the right place. What's left is the wording: the line still reads as an intro. #1301's fix banned describing a track as playing, starting or coming up in the feature, intro and outro prompts; the dig's line got through with "And now".

## What a real DJ would do

Either of these:

1. **Back-announce it:** "That was the Chemical Brothers, …". The dig knows it will air at the end of the track it's about, so the prompt could say so: the track is ending, write it as a back-announce.
2. **Dig the next track instead,** and air it as that track's intro at the same boundary. It's then truthful at the moment it airs.

Option 1 is probably the smaller change. Either way, "And now" for a track that's about to end shouldn't be possible.
