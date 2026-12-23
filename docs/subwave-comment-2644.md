Thanks Parminder. I'm on 1.39.0 now and will keep an eye on the hourly checks.

I found the call in `events-2026-12-19.jsonl`. It was `generateHourlyTime` at 01:00:02 UTC (qwen3.5:9b, 2.3 s). Elena is in the response only: not in the system prompt, not in the prompt. The prompt, trimmed:

```
Day: Friday, 18 December 2026 (winter)
Local time: 6:00 pm · after dark
Time of day: in the evening (end of the workday)
On now: the show "Request Radio" — Request Radio: a listener-driven show. … every request sets what the next run is built around … Keep inviting requests and credit whoever asked by name. … Stay loosely on its theme.
Listeners tuned in right now: 1.
Task: a brief top-of-the-hour time check, in character. 1 sentence. The time to announce is "just turned six in the evening" …

Tone for this segment: Note what this hour usually means — the kettle hour, the last-push hour, the winding-down hour — then land the time inside it.
```

Response:

> Just turned six in the evening and there's no finer way to unwind than with a request from Elena, which keeps us right where we like it: dancing in the twilight.

So the trigger looks like my own show brief: "credit whoever asked by name" reached a segment with no request in it, and the model supplied a name to credit. The 1.39.0 line telling the hourly check that no request is attached addresses exactly this. I'm also rewording the brief so it only asks to credit a name that came with a request.

One more thing the log showed: after that, Elena was in the prompt of every call for the next hour (12 of them: segments, idents and the 02:00 check), because the DJ's recent lines are fed back as context. None of those repeated her, but one invented name stays in the model's context for a while. If a check on named requesters is ever added, a line that fails it could also be kept out of the recap.
