<!-- Filed as https://github.com/perminder-klair/subwave/issues/2644 -->

## The DJ credits a request to a listener who doesn't exist

**Version:** 1.37.0 (`subwave-aio-heavy:latest`), LLM on the native Ollama provider (qwen3.5:9b).

### What happened

The six o'clock `hourly-check` line (2026-12-19 01:00 UTC) said:

> Just turned six in the evening and there's no finer way to unwind than with a request from Elena, which keeps us right where we like it: dancing in the twilight.

Nobody called Elena made a request. The only listener names that day were Jazzy Jeff and Platter Pete. Searching the station's event logs for "elena" finds this line and otherwise only the track "Helena Beat" (Foster the People) in tool results:

```
$ cat /var/sub-wave/stations/main/logs/events-2026-12-1*.jsonl | grep -oi ".\{0,80\}elena.\{0,60\}" | sort | uniq -c | sort -rn
     43 …"title":"Helena Beat","artist":"Foster the People"…
      …
      1  six in the evening and there's no finer way to unwind than with a request from Elena, …
```

So the name wasn't in any request, persona text or listener list the DJ was given: the model made it up (possibly drifting from "Helena Beat" in its context).

### Why it matters

Crediting a request nobody made is the one thing a real DJ never does: listeners who did ask wonder why someone else was thanked, and the station sounds fake.

### Suggestion

For lines that aren't answering a request (hourly checks, links, IDs), either tell the model not to mention requesters at all, or pass the actual recent requesters and reject or rewrite a line that names someone else (a cheap post-check: any "request from X" / "for X" where X isn't in the recent requester list).

Possibly related: #1347 (the DJ never named requesters). If its fix encourages naming the requester, a line with no real requester in context may be where the model fills one in.
