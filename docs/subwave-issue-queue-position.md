### Context

I'm running a "Request Radio" show on SUB/WAVE: a small sidecar listens to the `request.received` and `track.play` webhooks, and uses `POST /dj/queue-track` to keep the show built around whatever listeners last asked for (an artist becomes "&lt;artist&gt; radio", a song becomes radio built around its sound). It works really well — thank you for the API, webhooks and MCP tools.

### What I needed, and what I found

I wanted a listener's request to play **next**. Requests go to the back of the queue, and with `transitions.pairDrain` on the station keeps next + successor queued, so a request was waiting one or two tracks behind my own picks.

The Connect API doesn't list a way to remove a single queued track. Reading `routes/dj.ts`, though, I found **`DELETE /dj/queue/:trackId`** (admin), which removes a not-yet-aired track and returns 409 `already-playing` once it has left Liquidsoap's `dj_queue`. That's exactly what I needed. When a request lands behind my picks, I remove them and the request moves up. It works well.

### Requests

1. **Document `DELETE /dj/queue/:trackId`** in the Connect API / OpenAPI export, with its 409 reasons (`already-playing`, not queued). It's very useful for external tools, and right now you have to read the source to find it.
2. **Document the extra `/state` fields.** Upcoming items include `subsonic_id`, `queuedAt`, `sent` and `airsAt`, but the OpenAPI example for `/state` only shows `title`, `artist`, `requestedBy`, `duration` and `airsAt`. `subsonic_id` matters most, because it's the id `DELETE /dj/queue/:trackId` takes.
3. *(Nice to have)* an optional `position: "next"` on `POST /dj/queue-track`, to insert ahead of not-yet-sent rows instead of appending. Operator-only and opt-in, so FIFO stays the default for listener requests. With 1 and 2 this is only a convenience. Remove-and-refill already gets the same result.

### Environment

SUB/WAVE all-in-one container on Unraid, Navidrome library, DJ-mode persona with `transitions.pairDrain: true`.
