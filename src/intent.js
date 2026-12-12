import { fetchJson } from './http.js';
import { log } from './log.js';

// Turn a free-text request into an intent.
//   { kind: 'steer', adjust }                         "even more", "mix it up", "more like this"
//   { kind: 'artist', artist, adjust? }               "just Foster the People", "more Bowie"
//   { kind: 'song', title, artist? }                  "Houdini by Foster the People"
//   { kind: 'name', name, adjust? }                   "play Foster the People" — artist or song, resolved against the library
//   { kind: 'unknown' }
// adjust ∈ just | more | less | like-this | closer | looser

const FILLER = [
  /\b(please|pls|plz|thanks|thank you|cheers|mate|dj)\b/g,
  /^(hey|yo|hi|ok|okay)\b[,!]?\s*/,
  /^(can|could|would|will) (you|u|ya)\s+/,
  /^(i'?d (like|love)|i want|i wanna|let'?s (have|hear)|gimme|give (me|us)|how about|what about|got any|have you got|do you have)\s+/,
  /^(play|spin|put on|throw on|queue( up)?|hit (me|us) with)\s+(me\s+|us\s+)?/,
  /^(some|any|a bit of|a little|a couple of|a few)\s+/,
  /^(anything|something|songs?|tracks?|tunes?|stuff|music)\s+(by|from)\s+/,
  /^(the\s+)?(song|track|tune)\s+/,
];

const PRONOUN = /^(this|that|these|those|them|him|her|it|the same|this artist|that artist|this guy|this band|that band)$/;

function clean(s) {
  let t = s.toLowerCase().replace(/[“”"!?.]+/g, ' ').replace(/\s+/g, ' ').trim();
  let prev;
  do {
    prev = t;
    for (const re of FILLER) t = t.replace(re, '').trim();
    t = t.replace(/[,\s]+$/, '');
  } while (t !== prev);
  return t;
}

// Keep the user's original casing for names where we can.
function original(raw, lowered) {
  const i = raw.toLowerCase().indexOf(lowered);
  return i >= 0 ? raw.slice(i, i + lowered.length).trim() : lowered;
}

export function parseRules(raw) {
  const t = clean(raw);
  if (!t) return { kind: 'unknown' };

  // Pure steering.
  if (/^(even |a lot |way |much )?more( of (this|that|them|him|her|it))?( please)?$/.test(t) || /^keep (it|them|em|'em) (coming|going)$/.test(t))
    return { kind: 'steer', adjust: 'more' };
  if (/^(less( of (this|that|them|him|her|it))?|mix it up|switch it up|change it up|something else|enough( of (this|that|them))?)$/.test(t))
    return { kind: 'steer', adjust: 'less' };
  if (/^more (like|in the vein of|along the lines of) (this|that|it)( (one|song|track|vibe))?$/.test(t) || /^(same|similar) (vibe|stuff|again)$/.test(t))
    return { kind: 'steer', adjust: 'like-this' };
  if (/^(stick |stay |keep it )?(closer|tighter)( to (that|this|the) (sound|vibe))?$/.test(t)) return { kind: 'steer', adjust: 'closer' };
  if (/^(loosen( it)? up|looser|go wider|branch out|wider)$/.test(t)) return { kind: 'steer', adjust: 'looser' };

  // Artist with a weighting.
  let m = t.match(/^(just|only|all|nothing but|wall to wall|non ?stop)\s+(.+)$/);
  if (m && !PRONOUN.test(m[2])) return { kind: 'artist', artist: original(raw, m[2]), adjust: 'just' };
  if (m && PRONOUN.test(m[2])) return { kind: 'steer', adjust: 'just' };
  m = t.match(/^(even |a lot |way )?more\s+(.+)$/);
  if (m && !PRONOUN.test(m[2]) && !/^(like|of)\b/.test(m[2])) return { kind: 'name', name: original(raw, m[2]), adjust: 'more' };
  m = t.match(/^less\s+(.+)$/);
  if (m && !PRONOUN.test(m[1])) return { kind: 'artist', artist: original(raw, m[1]), adjust: 'less' };

  // "Title by Artist"
  m = t.match(/^(.+?)\s+by\s+(.+)$/);
  if (m) return { kind: 'song', title: original(raw, m[1]), artist: original(raw, m[2]) };

  // "Artist - Title"
  m = t.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  if (m) return { kind: 'song', title: original(raw, m[2]), artist: original(raw, m[1]) };

  // Short, plain remainder: a name we'll resolve against the library. Long sentences go to the LLM.
  if (t.split(' ').length <= 6) return { kind: 'name', name: original(raw, t) };
  return { kind: 'unknown' };
}

const SYSTEM = `You classify a radio listener's song request. Reply with ONE JSON object only, no prose.
Schema: {"kind":"artist"|"song"|"steer"|"unknown","artist":string|null,"title":string|null,"adjust":"just"|"more"|"less"|"like-this"|"closer"|"looser"|null}
- "song": a specific track (title, optionally artist).
- "artist": an artist/band. adjust "just" if they want only that artist, "more"/"less" to change how much.
- "steer": no new artist or song, just changing the current run ("more", "mix it up", "more like this", "stick closer to that sound", "go wider").
- "unknown": a mood/genre request or anything else.
Context: the station is currently playing CONTEXT.`;

export async function parseLlm(raw, llmCfg, context) {
  try {
    const j = await fetchJson(`${llmCfg.url}/chat/completions`, {
      method: 'POST',
      timeoutS: llmCfg.timeoutS,
      body: {
        model: llmCfg.model,
        temperature: 0,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: SYSTEM.replace('CONTEXT', context || 'nothing in particular') },
          { role: 'user', content: raw },
        ],
      },
    });
    const text = j.choices?.[0]?.message?.content || '';
    const o = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
    if (!['artist', 'song', 'steer', 'unknown'].includes(o.kind)) return { kind: 'unknown' };
    const out = { kind: o.kind };
    if (o.artist) out.artist = o.artist;
    if (o.title) out.title = o.title;
    if (o.adjust) out.adjust = o.adjust;
    if (out.kind === 'artist' && !out.artist) return { kind: 'unknown' };
    if (out.kind === 'song' && !out.title) return { kind: 'unknown' };
    if (out.kind === 'steer' && !out.adjust) return { kind: 'unknown' };
    return out;
  } catch (e) {
    log.warn('intent LLM failed', { err: e.message });
    return { kind: 'unknown' };
  }
}

export async function parseIntent(raw, llmCfg, context) {
  const r = parseRules(raw);
  if (r.kind !== 'unknown') return { ...r, via: 'rules' };
  if (!llmCfg?.url) return { kind: 'unknown', via: 'rules' }; // no model configured
  const l = await parseLlm(raw, llmCfg, context);
  return { ...l, via: 'llm' };
}
