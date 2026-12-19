import { fetchJson } from './http.js';
import { log } from './log.js';
import { isChristmas } from './seasonal.js';

// "Who/what is like X?" for artists and tracks that may not be in the library.
// Deezer's public API needs no key. Last.fm is tried first if a key is set, but its
// getSimilar methods now need a Pro subscription; on that error it's switched off.

// Deezer genre names → patterns for the genre tags people actually put in their files.
const GENRE_MAP = {
  // Modern R&B only: "Rhythm & Blues" / "British Rhythm & Blues" tags are 1950s–60s (Beatles, Van Morrison).
  'r&b': /^(?!.*rhythm).*(r\s*&\s*b|\brnb\b|r'n'b|neo[- ]?soul)/,
  'soul & funk': /soul|funk/,
  'rap/hip hop': /^(?!.*(metal|rock|core)).*(hip[- ]?hop|\brap\b)/,
  electro: /electro|electronic|downtempo|idm|ambient/,
  dance: /dance|house|techno|disco/,
  alternative: /alternative|indie/,
  'films/games': /soundtrack|score/,
};
export function libraryGenresFor(deezerGenre, libraryNames) {
  const d = String(deezerGenre).toLowerCase();
  const re = GENRE_MAP[d];
  const parts = d.split(/[\/&,]| and /).map((x) => x.trim()).filter((x) => x.length >= 3);
  return libraryNames.filter((n) => {
    const l = String(n).toLowerCase();
    return re ? re.test(l) : parts.some((p) => new RegExp(`\\b${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(l));
  });
}

const nameKey = (s) =>
  String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/^the\s+/, '').replace(/&/g, 'and').replace(/[^a-z0-9]+/g, ' ').trim();

class Deezer {
  name = 'deezer';
  constructor() {
    this.ids = new Map(); // name → { p: Promise<id>, at }
    this.names = new Map(); // id → Deezer's spelling ("Yeah Yeah Yeah's" → "Yeah Yeah Yeahs")
    this.fans = new Map(); // id → Deezer fan count (how well known)
    this.genreNames = new Map();
    this.hints = null; // async (name) => { mbid, titles:Set } for artists in the library
  }

  // Which Deezer artist is meant by `name`? Several artists can share a name ("Loony"), so:
  // the one MusicBrainz links to the library's MBID; else the one whose catalogue overlaps what we own;
  // else the one with the most fans. Cached for a day.
  artistId(name) {
    const key = nameKey(name);
    const hit = this.ids.get(key);
    if (hit && Date.now() - hit.at < 24 * 3600e3) return hit.p;
    const p = this.lookup(name, key).catch((e) => (this.ids.delete(key), Promise.reject(e)));
    this.ids.set(key, { p, at: Date.now() }); // concurrent callers share one lookup
    return p;
  }

  async lookup(name, key) {
    const j = await fetchJson(`https://api.deezer.com/search/artist?q=${encodeURIComponent(name)}&limit=10`);
    const data = j.data || [];
    const exact = data.filter((a) => nameKey(a.name) === key);
    let id = null, via = 'first';
    if (exact.length === 1) (id = exact[0].id), (via = 'exact');
    else if (exact.length > 1) ({ id, via } = await this.disambiguate(name, exact));
    else id = data[0]?.id ?? null;
    for (const a of data) if (a.id === id) (this.names.set(id, a.name), this.fans.set(id, a.nb_fan ?? 0));
    if (exact.length > 1) log.info('deezer artist match', { artist: name, id, via, candidates: exact.length });
    return id;
  }

  async disambiguate(name, exact) {
    const h = this.hints ? await this.hints(name).catch(() => null) : null;
    if (h?.mbid) {
      const id = await mbDeezerId(h.mbid).catch(() => null);
      if (id && exact.some((a) => a.id === id)) return { id, via: 'musicbrainz' };
    }
    if (h?.titles?.size) {
      let best = null;
      for (const a of exact.slice(0, 4)) {
        const [top, albums] = await Promise.all([
          fetchJson(`https://api.deezer.com/artist/${a.id}/top?limit=25`).catch(() => ({})),
          fetchJson(`https://api.deezer.com/artist/${a.id}/albums?limit=50`).catch(() => ({})),
        ]);
        const titles = [...(top.data || []).flatMap((t) => [t.title, t.album?.title]), ...(albums.data || []).map((x) => x.title)];
        const overlap = new Set(titles.map(nameKey).filter((t) => t && h.titles.has(t))).size;
        if (overlap && (!best || overlap > best.overlap)) best = { id: a.id, overlap };
      }
      if (best) return { id: best.id, via: `titles(${best.overlap})` };
    }
    const fans = [...exact].sort((a, b) => (b.nb_fan || 0) - (a.nb_fan || 0))[0];
    return { id: fans.id, via: 'fans' };
  }

  // Deezer genre names on the artist's albums, most common first: [{ name, n }].
  async artistGenres(id, albums = 10) {
    const j = await fetchJson(`https://api.deezer.com/artist/${id}/albums?limit=${albums}`);
    const counts = new Map();
    for (const a of j.data || []) if (a.genre_id > 0) counts.set(a.genre_id, (counts.get(a.genre_id) || 0) + 1);
    const out = [];
    for (const [gid, n] of counts) {
      if (!this.genreNames.has(gid)) {
        const g = await fetchJson(`https://api.deezer.com/genre/${gid}`).catch(() => null);
        this.genreNames.set(gid, g?.name || null);
      }
      const name = this.genreNames.get(gid);
      if (name && name !== 'All') out.push({ name, n });
    }
    return out.sort((a, b) => b.n - a.n);
  }

  async similarArtists(name, limit) {
    const id = await this.artistId(name);
    if (!id) return [];
    const j = await fetchJson(`https://api.deezer.com/artist/${id}/related?limit=${limit}`);
    const list = j.data || [];
    return list.map((a, i) => ({ name: a.name, id: a.id, match: 1 - i / Math.max(list.length, 1) }));
  }
  // Album titles of the artist's most-played tracks (one entry per track): the most frequent is
  // the album most people know.
  async topAlbumTitles(name, limit = 25) {
    const id = await this.artistId(name);
    if (!id) return [];
    const j = await fetchJson(`https://api.deezer.com/artist/${id}/top?limit=${limit}`);
    // Deezer's top tracks follow recent listening, so in December a crooner's are Christmas songs
    // (Nat King Cole: "The Christmas Song"). Leave those out: the album to fetch is the one their
    // year-round hits are on.
    return (j.data || []).filter((t) => !isChristmas({ title: t.title, album: t.album?.title })).map((t) => t.album?.title).filter(Boolean);
  }

  // Deezer has no per-track similarity; its artist radio (the artist plus similar artists) is the closest thing.
  async similarTracks(artist, title, limit) {
    const q = encodeURIComponent(`artist:"${artist}" track:"${title}"`);
    const s = await fetchJson(`https://api.deezer.com/search/track?q=${q}&limit=1`);
    const id = s.data?.[0]?.artist?.id ?? (await this.artistId(artist));
    if (!id) return [];
    const j = await fetchJson(`https://api.deezer.com/artist/${id}/radio?limit=${limit}`);
    const list = (j.data || []).filter((t) => t.title?.toLowerCase() !== String(title).toLowerCase());
    return list.map((t, i) => ({ title: t.title, artist: t.artist?.name, match: 1 - i / Math.max(list.length, 1) }));
  }
}

class LastFmProvider {
  name = 'lastfm';
  constructor(key) {
    this.key = key;
    this.off = false;
  }
  async call(method, params) {
    const u = new URL('https://ws.audioscrobbler.com/2.0/');
    for (const [k, v] of Object.entries({ method, api_key: this.key, format: 'json', autocorrect: 1, ...params })) u.searchParams.set(k, String(v));
    try {
      return await fetchJson(u);
    } catch (e) {
      if (e.body?.error === 33 || e.status === 403) {
        this.off = true;
        log.warn('Last.fm similar needs a Pro subscription; using Deezer only', { method });
      }
      throw e;
    }
  }
  async similarArtists(artist, limit) {
    const j = await this.call('artist.getSimilar', { artist, limit });
    return (j.similarartists?.artist || []).map((a) => ({ name: a.name, match: Number(a.match) }));
  }
  async similarTracks(artist, track, limit) {
    const j = await this.call('track.getSimilar', { artist, track, limit });
    return (j.similartracks?.track || []).map((t) => ({ title: t.name, artist: t.artist?.name, match: Number(t.match) }));
  }
}

// MusicBrainz artist → its Deezer artist id, from the artist's URL relationships (1 req/s is plenty here).
// MusicBrainz's community tags for an artist ("post-punk", "dance-punk", "new wave"), most-voted
// first: specific where Deezer's album genres are broad families ("Rock", "Alternative").
const MB_UA = 'subwave-request-radio/1.0 (https://github.com/blender50/subwave-request-radio)';
const mbTagCache = new Map();
export async function mbTags(name) {
  const key = nameKey(name);
  const hit = mbTagCache.get(key);
  if (hit && Date.now() - hit.at < 24 * 3600e3) return hit.tags;
  const q = encodeURIComponent(`artist:"${String(name).replace(/"/g, '')}"`);
  const j = await fetchJson(`https://musicbrainz.org/ws/2/artist?query=${q}&limit=5&fmt=json`, { headers: { 'user-agent': MB_UA, accept: 'application/json' } });
  const exact = (j.artists || []).filter((a) => nameKey(a.name) === key).sort((a, b) => (b.score || 0) - (a.score || 0))[0];
  const tags = (exact?.tags || []).filter((t) => (t.count || 0) > 0).sort((a, b) => b.count - a.count).slice(0, 10).map((t) => ({ name: t.name, n: t.count }));
  mbTagCache.set(key, { tags, at: Date.now() });
  return tags;
}

async function mbDeezerId(mbid) {
  const j = await fetchJson(`https://musicbrainz.org/ws/2/artist/${encodeURIComponent(mbid)}?inc=url-rels&fmt=json`, {
    headers: { 'user-agent': 'subwave-request-radio/1.0 (https://github.com/blender50/subwave-request-radio)', accept: 'application/json' },
  });
  for (const r of j.relations || []) {
    const m = /deezer\.com\/(?:[a-z]{2}\/)?artist\/(\d+)/.exec(r.url?.resource || '');
    if (m) return Number(m[1]);
  }
  return null;
}

// ListenBrainz's artist similarity (free, no key): built from listening sessions, keyed by
// MusicBrainz id, which Navidrome supplies for library artists. Leans popular (Radiohead → Nirvana,
// Muse), so it's a second opinion merged under Deezer's list, never the only source for Lidarr adds.
const LB_ALGORITHM = 'session_based_days_7500_session_300_contribution_5_threshold_10_limit_100_filter_True_skip_30';
class ListenBrainz {
  name = 'listenbrainz';
  constructor() {
    this.cache = new Map(); // mbid → { at, list }
  }

  async similarArtists(mbid, limit = 30) {
    const hit = this.cache.get(mbid);
    if (hit && Date.now() - hit.at < 24 * 3600e3) return hit.list.slice(0, limit);
    const rows = await fetchJson(`https://labs.api.listenbrainz.org/similar-artists/json?artist_mbids=${encodeURIComponent(mbid)}&algorithm=${LB_ALGORITHM}`, { timeoutS: 25 });
    const arr = (Array.isArray(rows) ? rows : []).filter((r) => r?.name && r.artist_mbid !== mbid);
    const top = Math.max(...arr.map((r) => Number(r.score) || 0), 1);
    const list = arr.map((r) => ({ name: r.name, mbid: r.artist_mbid, match: (Number(r.score) || 0) / top }));
    this.cache.set(mbid, { at: Date.now(), list });
    return list.slice(0, limit);
  }
}

// Deezer's (or Last.fm's) list first; ListenBrainz adds names it lacks at a discount and lifts names
// both agree on. Each entry says which sources named it.
export function mergeSimilar(primary, lb, limit) {
  const out = new Map();
  for (const a of primary) out.set(nameKey(a.name), { ...a, via: ['deezer'] });
  for (const a of lb) {
    const k = nameKey(a.name);
    const have = out.get(k);
    if (have) {
      have.match = Math.min(1, Math.max(have.match, a.match) + 0.15);
      have.via.push('listenbrainz');
    } else out.set(k, { name: a.name, mbid: a.mbid, match: 0.6 * a.match, via: ['listenbrainz'] });
  }
  return [...out.values()].sort((a, b) => b.match - a.match).slice(0, limit);
}

export class Similar {
  constructor({ lastfmKey, listenbrainz = true } = {}) {
    this.deezer = new Deezer();
    this.lb = listenbrainz ? new ListenBrainz() : null;
    this.hints = null;
    this.providers = [...(lastfmKey ? [new LastFmProvider(lastfmKey)] : []), this.deezer];
  }

  get enabled() {
    return true;
  }

  async first(fn) {
    for (const p of this.providers) {
      if (p.off) continue;
      try {
        const r = await fn(p);
        if (r.length) return r;
      } catch (e) {
        log.debug('similar provider failed', { provider: p.name, err: e.message });
      }
    }
    return [];
  }

  // { withListenBrainz: false } keeps to Deezer/Last.fm alone (the librarian: Lidarr adds stay conservative).
  async similarArtists(name, limit = 30, { withListenBrainz = true } = {}) {
    const primary = await this.first((p) => p.similarArtists(name, limit));
    if (!this.lb || !withListenBrainz) return primary;
    const mbid = this.hints ? (await this.hints(name).catch(() => null))?.mbid : null;
    if (!mbid) return primary.map((a) => ({ ...a, via: ['deezer'] }));
    const lb = await this.lb.similarArtists(mbid, limit).catch((e) => (log.debug('listenbrainz failed', { err: e.message }), []));
    return mergeSimilar(primary, lb, limit);
  }

  // Library hints for telling same-named Deezer artists apart (see Deezer.artistId).
  setHints(fn) {
    // Hints cost a few Navidrome calls (artist, albums, songs): keep each for an hour.
    const cache = new Map();
    const cached = (name) => {
      const k = nameKey(name);
      const hit = cache.get(k);
      if (hit && Date.now() - hit.at < 3600e3) return hit.p;
      const p = fn(name).catch(() => null);
      cache.set(k, { p, at: Date.now() });
      return p;
    };
    this.deezer.hints = cached;
    this.hints = cached;
  }

  // Genres for an artist whose own files carry none: Deezer's genres for the artist, or failing
  // that, for its closest relatives. Returns { from: 'artist'|'relatives', genres: [{ name, n }] }.
  async borrowedGenres(artist) {
    const id = await this.deezer.artistId(artist).catch(() => null);
    if (!id) return { from: null, genres: [] };
    const own = await this.deezer.artistGenres(id).catch(() => []);
    if (own.length) return { from: 'artist', genres: own };
    const rel = (await this.deezer.similarArtists(artist, 5).catch(() => [])).slice(0, 5);
    const counts = new Map();
    for (const r of rel) for (const g of await this.deezer.artistGenres(r.id, 5).catch(() => [])) counts.set(g.name, (counts.get(g.name) || 0) + g.n);
    return { from: 'relatives', genres: [...counts].map(([name, n]) => ({ name, n })).sort((a, b) => b.n - a.n) };
  }

  // The artist's proper name, as Deezer spells it, for a name typed by a listener. Null if unknown.
  async canonicalName(name) {
    const id = await this.deezer.artistId(name).catch(() => null);
    return (id && this.deezer.names.get(id)) || null;
  }

  // { name, fans } for the artist Deezer means by `name`, or null.
  async artistInfo(name) {
    const id = await this.deezer.artistId(name).catch(() => null);
    return id && this.deezer.names.has(id) ? { name: this.deezer.names.get(id), fans: this.deezer.fans.get(id) ?? 0 } : null;
  }

  // MusicBrainz tags for an artist ([{ name, n }]), or [] if it doesn't know them.
  tags(artist) {
    return mbTags(artist).catch((e) => (log.debug('musicbrainz tags failed', { artist, err: e.message }), []));
  }

  topAlbumTitles(artist) {
    return this.deezer.topAlbumTitles(artist).catch(() => []);
  }

  similarTracks(artist, title, limit = 30) {
    return this.first((p) => p.similarTracks(artist, title, limit));
  }
}
