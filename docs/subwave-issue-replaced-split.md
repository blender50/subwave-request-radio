## Replaced-file hold: let the operator answer each signal separately

**What happens now.** A walk finds files replaced at the same path by two signals: a **size** change (any Subsonic server) and Navidrome's **change time** (same size). Above the mass-hold threshold the walk holds, and the operator answers with `--accept-replaced` or `--confirm-replaced`. That answer applies to **every** candidate, whichever signal found it (`walkNavidrome` in `src/music/tag-library/flags.ts`: one `candidates` map, one `decideReplacedClear`).

**Why that's awkward.** The two signals usually have different causes:

- **Change time, same size:** almost always a tag write in place. Examples: Lidarr's "keep in sync with MusicBrainz" option, or a tagger "save all" that fits in the existing padding. The audio is unchanged, so accepting is right.
- **Size:** often a real replacement, such as a quality upgrade at the same path (Lidarr upgrading a lossy release) or a re-rip. Confirming is right.

A real hold here was `832 change(s) read …; 67 by size, 222 by change time`. Accepting keeps stale analysis for up to 67 replaced files. Confirming re-analyses 222 files whose audio never changed. And because the first answer consumes every candidate (new size stored, measured-at stamped, change mark saved), the operator can't run two passes to split them.

**Suggestion.** Let the answer name a signal:

```
--confirm-replaced=size      # clear the size-changed ones; accept the change-time ones
--accept-replaced=time       # same thing, phrased the other way
```

The bare flags would keep their current meaning (all candidates). The same option would apply to the admin route that starts a reconcile (`confirmReplaced` / `acceptReplaced` in the request body), so a UI or an external tool can offer "accept tag-only changes, re-analyse replaced files" as a single action.

It would also help to expose the held split (`bySize`, `byChangeTime`) on the tagger status API, alongside the hold message, so a UI can recommend the answer without parsing logs.
