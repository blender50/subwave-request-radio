import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { fetchJson } from './http.js';
import { norm } from './navidrome.js';
import { log } from './log.js';

// Where each library artist is from, by MusicBrainz. Built in the background (MusicBrainz allows
// about one request a second), kept in data/countries.json; new artists are looked up every 3 hours,
// known ones re-checked after 90 days (a band's country doesn't change). Artists Navidrome has no MusicBrainz id for are found by an exact-name search,
// accepted only when every exact match agrees on the country. Manual fixes win over both.

const UA = { 'user-agent': 'subwave-request-radio/1.0 (https://github.com/blender50/subwave-request-radio)', accept: 'application/json' };
const KEEP_FOUND = 90 * 86400e3; // re-check a known country after 90 days
const KEEP_MISSING = 7 * 86400e3; // retry an unknown one after a week

export class Countries {
  constructor({ navidrome, dataDir, overrides = () => '', paceMs = 1200, fetch = fetchJson }) {
    this.nd = navidrome;
    this.file = join(dataDir, 'countries.json');
    this.overrides = overrides; // () => "Artist=CA; Other Artist=GB"
    this.paceMs = paceMs;
    this.fetch = fetch;
    this.map = {};
    try {
      this.map = JSON.parse(readFileSync(this.file, 'utf8')).artists || {};
    } catch {}
    this.running = null;
  }

  save() {
    const tmp = this.file + '.tmp';
    writeFileSync(tmp, JSON.stringify({ artists: this.map }, null, 2));
    renameSync(tmp, this.file);
  }

  // Manual fixes from the setting, keyed by normalised artist name.
  fixes() {
    const out = new Map();
    for (const part of String(this.overrides() || '').split(/[;\n]/)) {
      const m = part.match(/^\s*(.+?)\s*=\s*([A-Za-z]{2})\s*$/);
      if (m) out.set(norm(m[1]), m[2].toUpperCase());
    }
    return out;
  }

  // ISO 3166-1 code, or null if unknown.
  countryOf(name) {
    const k = norm(name);
    return this.fixes().get(k) || this.map[k]?.country || null;
  }

  // Library artists from a country: [{ name, id }].
  artistsIn(code) {
    const want = String(code).toUpperCase();
    const fixes = this.fixes();
    return Object.entries(this.map)
      .filter(([k, a]) => (fixes.get(k) || a.country) === want)
      .map(([, a]) => ({ name: a.name, id: a.id }));
  }

  summary() {
    const all = Object.values(this.map);
    const known = all.filter((a) => this.countryOf(a.name));
    const by = {};
    for (const a of known) {
      const c = this.countryOf(a.name);
      by[c] = (by[c] || 0) + 1;
    }
    return { artists: all.length, known: known.length, byCountry: by };
  }

  // Look up every library artist we don't know yet (or haven't checked in a while). Runs one at a
  // time; a second call while one is running waits on the first.
  refresh() {
    if (!this.running) this.running = this.build().finally(() => (this.running = null));
    return this.running;
  }

  async build() {
    const artists = await this.nd.allArtists();
    const now = Date.now();
    const ids = new Set();
    let looked = 0;
    for (const a of artists) {
      const k = norm(a.name);
      if (!k) continue;
      ids.add(k);
      const prev = this.map[k];
      if (prev) prev.id = a.id; // Navidrome ids change after a full scan
      const fresh = prev && now - prev.at < (prev.country ? KEEP_FOUND : KEEP_MISSING) && (prev.mbid || null) === (a.musicBrainzId || null);
      if (fresh) continue;
      const r = await this.lookup(a).catch((e) => (log.debug('country lookup failed', { artist: a.name, err: e.message }), null));
      looked += 1;
      if (r) this.map[k] = { name: a.name, id: a.id, mbid: a.musicBrainzId || null, ...r, at: Date.now() };
      if (looked % 25 === 0) this.save();
    }
    // Artists gone from the library.
    for (const k of Object.keys(this.map)) if (!ids.has(k)) delete this.map[k];
    this.save();
    const s = this.summary();
    log.info('artist countries updated', { looked, artists: s.artists, known: s.known });
    return s;
  }

  async lookup(a) {
    if (a.musicBrainzId) {
      const j = await this.mb(`artist/${encodeURIComponent(a.musicBrainzId)}?fmt=json`);
      return { country: countryFrom(j), area: j.area?.name || null, source: 'mbid' };
    }
    const q = encodeURIComponent(`artist:"${a.name.replace(/"/g, '')}"`);
    const j = await this.mb(`artist?query=${q}&limit=10&fmt=json`);
    const exact = (j.artists || []).filter((x) => norm(x.name) === norm(a.name) && (x.score ?? 0) >= 90);
    const codes = [...new Set(exact.map(countryFrom).filter(Boolean))];
    // Two "Nirvana"s from different countries: don't guess.
    if (codes.length === 1) return { country: codes[0], area: exact[0].area?.name || null, source: 'search' };
    return { country: null, area: null, source: codes.length > 1 ? 'ambiguous' : 'search' };
  }

  // Paced MusicBrainz call; a busy server (503) gets three more tries, each after a longer wait.
  async mb(path) {
    for (let attempt = 0; ; attempt++) {
      await sleep(attempt ? this.paceMs * 3 * 2 ** attempt : this.paceMs);
      try {
        return await this.fetch(`https://musicbrainz.org/ws/2/${path}`, { headers: UA, timeoutS: 20 });
      } catch (e) {
        if ((e.status === 503 || e.status === 429) && attempt < 3) continue;
        throw e;
      }
    }
  }
}

// The artist's country, or the country of its area when MusicBrainz names a region instead
// ("CA-ON" → CA). A bare city gives nothing.
export function countryFrom(j) {
  if (j?.country) return j.country;
  const a = j?.area;
  return a?.['iso-3166-1-codes']?.[0] || a?.['iso-3166-2-codes']?.[0]?.slice(0, 2) || null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Listener words for a country → ISO code and the adjective the DJ says.
export const COUNTRY_WORDS = [
  [/^(canad(a|ian)|can ?con|canuck|made in canada)$/, 'CA', 'Canadian'],
  [/^(america|american|u ?s ?a?|united states|yankee)$/, 'US', 'American'],
  [/^(british|brit|uk|u k|united kingdom|great britain|britain|english|england|scottish|scotland|welsh|wales)$/, 'GB', 'British'],
  [/^(irish|ireland)$/, 'IE', 'Irish'],
  [/^(australia|australian|aussie|oz)$/, 'AU', 'Australian'],
  [/^(new zealand|kiwi|nz)$/, 'NZ', 'Kiwi'],
  [/^(french|france)$/, 'FR', 'French'],
  [/^(german|germany)$/, 'DE', 'German'],
  [/^(swedish|sweden)$/, 'SE', 'Swedish'],
  [/^(norwegian|norway)$/, 'NO', 'Norwegian'],
  [/^(icelandic|iceland)$/, 'IS', 'Icelandic'],
  [/^(danish|denmark)$/, 'DK', 'Danish'],
  [/^(finnish|finland)$/, 'FI', 'Finnish'],
  [/^(dutch|netherlands|holland)$/, 'NL', 'Dutch'],
  [/^(belgian|belgium)$/, 'BE', 'Belgian'],
  [/^(italian|italy)$/, 'IT', 'Italian'],
  [/^(spanish|spain)$/, 'ES', 'Spanish'],
  [/^(jamaican|jamaica)$/, 'JM', 'Jamaican'],
  [/^(japanese|japan)$/, 'JP', 'Japanese'],
  [/^(brazilian|brazil)$/, 'BR', 'Brazilian'],
  [/^(mexican|mexico)$/, 'MX', 'Mexican'],
];

export function countryWord(w) {
  const t = norm(w);
  for (const [re, code, adj] of COUNTRY_WORDS) if (re.test(t)) return { country: code, countryName: adj };
  return null;
}

export function countryAdjective(code) {
  return COUNTRY_WORDS.find(([, c]) => c === code)?.[2] || code;
}
