**Title:** Now-playing dig states a sample the sources don't mention ("Hey Boy Hey Girl" built on "The Great Gig in the Sky")

**Version:** v1.39.0 (aio), Ollama qwen3.5:9b, default web search provider

## What happened

```
6:35:13  now-playing-dig
         "And now, from the chemical fog of '99, The Chemical Brothers' Hey Boy Hey Girl. It's built on a sample from a track called 'The Great Gig in the Sky', …"
```

That's wrong. "Hey Boy Hey Girl" samples the intro of "The Roof Is on Fire" by Rock Master Scott & the Dynamic Three. Wikipedia, MusicBrainz and Songfacts all agree, and nothing connects it to Pink Floyd.

The skill's own brief says "use only what the search tool actually surfaces … never guess". The search for this track should easily have surfaced "The Roof Is on Fire", so either the results said nothing about a sample and the model filled one in, or it swapped in a famous title from memory. Either way, an invented fact made it onto air with a confident "it's built on".

Related: #1301 (an ungrounded feature segment fabricating facts), whose fix added a certainty rule to the generic prompts. This one came through the grounded dig skill, so the rule in the prompt isn't enough on its own with a small model.

## Suggestions

- **A post-check for named works.** When the line names a song, album or sample in quotes, that name should appear in the `answer` or `sources` the tool returned. If it doesn't, drop the line (the skill already stands down when nothing usable comes back). A small model can't be trusted to stick to its sources, but a string check can.
- **MusicBrainz for samples.** MusicBrainz records sample relationships on the recording. Here it lists "samples: The Roof Is on Fire by Rock Master Scott & The Dynamic Three". For "a sample it's built on" specifically, that's a structured, reliable source next to the web search.

I don't have the search results from that run. If there's a log level or raw capture that records the tool's results for a dig, I can turn it on and catch the next one.
