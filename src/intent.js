import { fetchJson } from './http.js';
import { log } from './log.js';
import { countryWord, countryAdjective } from './countries.js';
import { CHRISTMAS_WORDS } from './seasonal.js';

// Turn a free-text request into an intent.
//   { kind: 'steer', adjust }                         "even more", "mix it up", "more like this"
//   { kind: 'artist', artist, adjust? }               "just Foster the People", "more Bowie"
//   { kind: 'song', title, artist? }                  "Houdini by Foster the People"
//   { kind: 'name', name, adjust? }                   "play Foster the People" — artist or song, resolved against the library
//   { kind: 'country', country, countryName, style? } "some Canadian music", "Aussie rock" — artists from a country
//   { kind: 'genre', genre: 'christmas' }             "Christmas music", "holiday songs", "carols"
//   { kind: 'genre', genre: 'christmas', style }      "Christmas jazz", "jazzy Christmas"
// (Other genres — "some jazz", "blues radio" — arrive as 'name' and are matched against the
// library's genre tags when no artist has that exact name.)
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

// Phrases that describe a song rather than name an artist or title.
const DESCRIBES = /^(that|this|those)\s|^the (one|song|track|tune)\b|\b(song|track|tune|one|number) (about|with|where|that|from|called|they|she|he)\b|\b(about|called|whose)\b/;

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

  // Christmas music. A bare "holiday" is a song title (Madonna, Green Day), so it needs a noun.
  const bare = t.replace(/^(just|only|all|more|nothing but|something|anything)\s+/, '');
  const noun = bare.replace(NOUN, '');
  if (CHRISTMAS_WORDS.test(noun) && (noun !== 'holiday' || noun !== bare)) return { kind: 'genre', genre: 'christmas' };
  // Christmas in a style: "Christmas jazz", "jazzy Christmas", "holiday blues", "country Christmas".
  const xs = christmasStyle(noun);
  if (xs) return { kind: 'genre', genre: 'christmas', style: xs };

  // Artists from a country ("Canadian radio", "music from Canada", "Aussie rock").
  const c = parseCountry(t);
  if (c) return c;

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
  // It may be a description rather than a name ("that Sarah Harmer song about coffee"), or a title
  // that reads like one ("This Charming Man", "Something About Us"): flagged, so a configured model
  // gets the first say, and Lidarr is never asked for it as an artist.
  // The wording can settle artist or song: "some Frank Sinatra", "music by…", "the artist…",
  // "… radio" mean the artist (never a song with that title); "the song…" means a title.
  if (t.split(' ').length <= 6) {
    const said = String(raw).toLowerCase();
    let name = t;
    const artistOnly =
      /\b(anything|something|songs?|tracks?|tunes?|stuff|music)\s+(by|from)\s/.test(said) ||
      /\bthe\s+(artist|band|group|singer)\s/.test(said) ||
      /\b(some|any|a bit of|a little|a couple of|a few)\s+\S+\s+\S+/.test(said) ||
      / radio\s*[.!?]*\s*$/.test(said);
    const songOnly = !artistOnly && /\bthe\s+(song|track|tune)\s/.test(said);
    if (artistOnly) name = name.replace(/^(the\s+)?(artist|band|group|singer)\s+/, '').replace(/\s+radio$/, '');
    return {
      kind: 'name',
      name: original(raw, name),
      ...(DESCRIBES.test(t) ? { describes: true } : {}),
      ...(artistOnly ? { artistOnly: true } : {}),
      ...(songOnly ? { songOnly: true } : {}),
    };
  }
  return { kind: 'unknown' };
}

// Styles a listener might put after a country word. Anything else after it isn't a country request
// ("Canadian Football" is not a style).
const STYLE = /^(christmas|xmas|holiday|carols|rock|pop|folk|country|indie|punk|metal|hip hop|rap|jazz|blues|soul|r ?n ?b|r and b|electronic|dance|alternative|alt rock|new wave|synth ?pop|singer songwriter|reggae|hard rock|classic rock|indie rock|indie pop|folk rock|roots)$/;
// "Christmas jazz" either way round: the style word ("jazzy" counts as jazz), or null.
const STYLE_ADJ = { jazzy: 'jazz', bluesy: 'blues', soulful: 'soul', folky: 'folk', funky: 'funk', rockin: 'rock', rocking: 'rock', swinging: 'swing', swingin: 'swing' };
const MORE_STYLES = /^(funk|swing|big band|lounge|classical|gospel|bluegrass|a cappella|choral|motown|crooner|easy listening)$/;
export function christmasStyle(s) {
  const words = String(s || '').split(' ');
  const style = (w) => {
    const x = STYLE_ADJ[w] || w;
    return !CHRISTMAS_WORDS.test(x) && (STYLE.test(x) || MORE_STYLES.test(x)) ? x : null;
  };
  for (let i = 1; i < words.length; i++) {
    const a = words.slice(0, i).join(' ');
    const b = words.slice(i).join(' ');
    if (CHRISTMAS_WORDS.test(a) && style(b)) return style(b);
    if (CHRISTMAS_WORDS.test(b) && style(a)) return style(a);
  }
  return null;
}
const NOUN = /\s+(music|artists?|bands?|acts?|songs?|stuff|tunes|tracks|radio|content|hits|ones?|classics)$/;

export function parseCountry(t) {
  let s = t.replace(/^(just|only|all|more|nothing but|something|anything)\s+/, '').replace(/^(from|out of)\s+/, '');
  s = s.replace(/^(music|artists?|bands?|songs?|stuff|tunes|tracks)\s+(from|out of)\s+/, '');
  s = s.replace(NOUN, '');
  const words = s.split(' ');
  for (let n = Math.min(3, words.length); n >= 1; n--) {
    const hit = countryWord(words.slice(0, n).join(' '));
    if (!hit) continue;
    const rest = words.slice(n).join(' ').replace(NOUN, '').trim();
    // word: what the listener said, so a band named after a country (America, Japan) can win.
    const word = words.slice(0, n).join(' ');
    if (!rest) return { kind: 'country', ...hit, word };
    if (STYLE.test(rest)) return { kind: 'country', ...hit, style: rest };
    return null;
  }
  return null;
}

const SYSTEM = `You classify a radio listener's song request. Reply with ONE JSON object only, no prose.
Schema: {"kind":"artist"|"song"|"steer"|"country"|"unknown","artist":string|null,"title":string|null,"adjust":"just"|"more"|"less"|"like-this"|"closer"|"looser"|null,"country":string|null,"style":string|null}
- "song": a specific track (title, optionally artist).
- "artist": an artist/band. adjust "just" if they want only that artist, "more"/"less" to change how much.
- "steer": no new artist or song, just changing the current run ("more", "mix it up", "more like this", "stick closer to that sound", "go wider").
- "country": music by artists from one country ("some Canadian tunes", "play me something Australian"). country is the ISO 3166-1 alpha-2 code (CA, US, GB...); style is a genre word if they gave one ("Canadian rock" gives "rock"), else null.
- "unknown": a mood/genre request or anything else.
Context: the station is currently playing CONTEXT.`;

// Servers that refused `reasoning_effort` (an OpenAI model without reasoning, say): asked without it.
const noEffort = new Set();

// One chat call. `reasoning_effort: "none"` is the only switch that stops a thinking model (qwen3.5,
// gemma4) thinking on Ollama's OpenAI-compatible /v1 endpoint; a server that rejects the field is
// asked again without it, and remembered.
async function chat(llmCfg, messages) {
  const body = { model: llmCfg.model, temperature: 0, response_format: { type: 'json_object' }, messages };
  const url = `${llmCfg.url}/chat/completions`;
  if (!noEffort.has(llmCfg.url)) {
    try {
      return await fetchJson(url, { method: 'POST', timeoutS: llmCfg.timeoutS, body: { ...body, reasoning_effort: 'none' } });
    } catch (e) {
      if (e.status !== 400 && e.status !== 422) throw e;
      noEffort.add(llmCfg.url);
    }
  }
  return fetchJson(url, { method: 'POST', timeoutS: llmCfg.timeoutS, body });
}

// The models an OpenAI-compatible server offers (GET /models), sorted. Throws if it can't be reached.
export async function listModels(url) {
  const j = await fetchJson(`${String(url).replace(/\/$/, '')}/models`, { timeoutS: 8 });
  return (j?.data || []).map((m) => m.id).filter(Boolean).sort((a, b) => a.localeCompare(b));
}

// `rethrow`: the settings page's Test button wants the failure, not a quiet "unknown".
export async function parseLlm(raw, llmCfg, context, { rethrow = false } = {}) {
  try {
    if (!llmCfg?.model) throw new Error('no model chosen');
    const j = await chat(llmCfg, [
      { role: 'system', content: SYSTEM.replace('CONTEXT', context || 'nothing in particular') },
      { role: 'user', content: raw },
    ]);
    const text = j.choices?.[0]?.message?.content || '';
    const o = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
    if (!['artist', 'song', 'steer', 'country', 'unknown'].includes(o.kind)) return { kind: 'unknown' };
    if (o.kind === 'country') {
      const code = String(o.country || '').toUpperCase();
      if (!/^[A-Z]{2}$/.test(code)) return { kind: 'unknown' };
      return { kind: 'country', country: code, countryName: countryAdjective(code), ...(o.style ? { style: String(o.style).toLowerCase() } : {}) };
    }
    const out = { kind: o.kind };
    if (o.artist) out.artist = o.artist;
    if (o.title) out.title = o.title;
    if (o.adjust) out.adjust = o.adjust;
    if (out.kind === 'artist' && !out.artist) return { kind: 'unknown' };
    if (out.kind === 'song' && !out.title) return { kind: 'unknown' };
    if (out.kind === 'steer' && !out.adjust) return { kind: 'unknown' };
    return out;
  } catch (e) {
    if (rethrow) throw e;
    log.warn('intent LLM failed', { err: e.message });
    return { kind: 'unknown' };
  }
}

export async function parseIntent(raw, llmCfg, context) {
  const r = parseRules(raw);
  if (r.describes && llmCfg?.url && llmCfg?.model) {
    const l = await parseLlm(raw, llmCfg, context);
    if (l.kind !== 'unknown') return { ...l, via: 'llm' };
  }
  if (r.kind !== 'unknown') return { ...r, via: 'rules' };
  if (!llmCfg?.url || !llmCfg?.model) return { kind: 'unknown', via: 'rules' }; // no model configured
  const l = await parseLlm(raw, llmCfg, context);
  return { ...l, via: 'llm' };
}
