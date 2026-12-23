**Title:** Links and idents state a clock time despite the "never the hour" rule, and get it wrong ("ten minutes past ten" at 10:45)

**Version:** v1.39.0 (aio), Ollama qwen3.5:9b

## What happened

Lines from one morning, with the time each was written (from `events-2026-12-23.jsonl`):

| Written | Segment | Said |
|---|---|---|
| 10:00 | hourly check | "Ten in the morning…" (correct) |
| 10:45 | station ident | "Ten minutes past ten finds us drifting…" |
| 10:51 | link | "Ten past eleven drifts into the light…" |
| 10:59 | link | "…as we approach ten…" |

Only the hourly check, which is told exactly what to say, got the time right.

## The 10:45 ident's prompt

The prompt has the right time and a clear rule:

```
Local time: 10:45 am
…
Task: a 2-3 sentence station ident … If you nod to the clock, say only "in the morning" — never the hour and never the minutes (this airs a few minutes after you write it, and the hour may have changed by then).
```

The model broke the rule anyway, and with the wrong time. The recent-speech recap in the same prompt holds two earlier time mentions:

```
- 44m ago [hourly]: "Ten in the morning, …"
- 57m ago [link]: "The morning light settles over North Van as we approach ten, …"
```

So "ten" was the time in its context, and a 9B model reused it rather than following the rule.

Related: #1286 asked for a way to keep the clock out of links and idents. The "never the hour and never the minutes" line in today's ident prompt looks like that rule, and it doesn't hold on a 9B model. The station-wide clock switch (`djSpeakClock`, #1380) would stop this, but it also stops the hourly check, which gets the time right.

## Suggestions

- **A post-check on clock times.** Outside the hourly check, a line that names an hour or minutes ("ten past", "half past", "quarter to", "eleven o'clock", digits like 10:45) gets regenerated or has the phrase removed. A prompt rule alone doesn't hold with a small model (see also #2644, #2756), but a regex does.
- **Take clock times out of the recap.** The recap is there so the DJ doesn't repeat itself, but it also gives the model a stale time to copy. Replacing time phrases in recalled lines with "[time]" would remove the bait.
