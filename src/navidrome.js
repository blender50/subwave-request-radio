import { createHash, randomBytes } from 'node:crypto';
import { fetchJson } from './http.js';

// Minimal Subsonic API client for Navidrome.
export class Navidrome {
  constructor(cfg) {
    this.cfg = cfg;
  }

  async call(method, params = {}) {
    const salt = randomBytes(6).toString('hex');
    const token = createHash('md5').update(this.cfg.pass + salt).digest('hex');
    const u = new URL(`${this.cfg.url}/rest/${method}`);
    const all = { u: this.cfg.user, t: token, s: salt, v: '1.16.1', c: 'subwave-request-radio', f: 'json', ...params };
    for (const [k, v] of Object.entries(all)) {
      if (Array.isArray(v)) for (const x of v) u.searchParams.append(k, String(x));
      else if (v !== undefined) u.searchParams.set(k, String(v));
    }
    const json = await fetchJson(u);
    const r = json?.['subsonic-response'];
    if (!r || r.status !== 'ok') throw new Error(`Subsonic ${method} failed: ${JSON.stringify(r?.error || r)}`);
    return r;
  }

  // Exact (normalised) name first; failing that, tolerate a typo or autocorrect slip
  // ("Sarah Garner" → Sarah Harmer) when one candidate is clearly the closest.
  async findArtist(name) {
    const want = norm(name);
    const queries = [name, ...want.split(' ').filter((w) => w.length >= 3)];
    const seen = new Map();
    for (const q of queries) {
      const r = await this.call('search3', { query: q, artistCount: 10, songCount: 0, albumCount: 0 });
      for (const a of r.searchResult3?.artist || []) seen.set(a.id, a);
      const exact = [...seen.values()].find((a) => norm(a.name) === want);
      if (exact) return exact;
    }
    // Only billed with someone ("Macklemore & Ryan Lewis" for Macklemore): that's them.
    const billed = [...seen.values()].filter((a) => sameArtist(a.name, name));
    if (billed.length) return billed.sort((x, y) => x.name.length - y.name.length)[0];
    return closest([...seen.values()], want, (a) => a.name);
  }

  // Every artist in the library, track artists included ({ id, name, musicBrainzId }).
  async allArtists() {
    const r = await this.call('search3', { query: '', artistCount: 10000, albumCount: 0, songCount: 0 });
    return r.searchResult3?.artist || [];
  }

  async searchSongs(query, count = 200) {
    const r = await this.call('search3', { query, songCount: count, artistCount: 0, albumCount: 0 });
    return (r.searchResult3?.song || []).map(song);
  }

  async findSong(title, artist) {
    const r = await this.call('search3', { query: `${title}`, songCount: 20, artistCount: 0, albumCount: 0 });
    const songs = r.searchResult3?.song || [];
    const t = norm(title);
    const a = artist ? norm(artist) : null;
    const exact = songs.find((s) => norm(s.title) === t && (!a || norm(s.artist) === a));
    if (exact || !a) return exact || null;
    // A half-remembered title ("that Sarah Harmer song about coffee" → "Coffee") only counts when the
    // artist is named: look through that artist's own songs for one title that holds every word.
    return this.songByTitleWords(t, artist).catch(() => null);
  }

  // The one song by `artist` whose title contains all the words of `t` (normalised). Versions of
  // one song ("Black Coffee", "Black Coffee (Live)", "Black Coffee - 2019 Remaster") count once and
  // the plain one is returned; two different songs that fit is no answer ("Out" → "Inside Out" or
  // "Out of Mind"?). Null too when the artist isn't in the library.
  async songByTitleWords(t, artist) {
    const want = t.split(' ').filter(Boolean);
    if (!want.length) return null;
    const ar = await this.findArtist(artist);
    if (!ar || norm(ar.name) !== norm(artist)) return null;
    const base = (title) => norm(String(title).replace(/\s*[([].*?[)\]]\s*/g, ' ').replace(/\s+[-–—]\s+.*$/, ''));
    const fits = new Map(); // base title → its plainest version
    for (const s of await this.artistSongs(ar.id)) {
      const b = base(s.title);
      if (!want.every((w) => b.split(' ').includes(w))) continue;
      const prev = fits.get(b);
      if (!prev || s.title.length < prev.title.length) fits.set(b, s);
    }
    return fits.size === 1 ? [...fits.values()][0] : null;
  }

  async artistSongs(artistId) {
    const r = await this.call('getArtist', { id: artistId });
    const albums = r.artist?.album || [];
    const out = [];
    for (const al of albums) {
      const a = await this.call('getAlbum', { id: al.id });
      out.push(...(a.album?.song || []));
    }
    return out.map(song);
  }

  // The years of an artist's studio albums in the library (original release year where tagged):
  // compilations, live albums, soundtracks and the like left out, using Navidrome's OpenSubsonic
  // album fields (releaseTypes, isCompilation, originalReleaseDate). All albums if none is marked.
  async studioYears(artistId) {
    const r = await this.call('getArtist', { id: artistId });
    const albums = r.artist?.album || [];
    const types = (a) => (a.releaseTypes || []).map((t) => String(t).toLowerCase());
    const studio = albums.filter((a) => isStudio(a, types(a)));
    const yearOf = (a) => Number(a.originalReleaseDate?.year) || Number(a.year) || null;
    // Albums carry release types but none is a studio album (Robert Johnson: 1930s recordings, all
    // owned as later compilations): album years say nothing about the music's era, so none.
    const typed = albums.some((a) => types(a).length || a.isCompilation);
    const from = studio.length ? studio : typed ? [] : albums;
    return from.map(yearOf).filter((y) => y > 1900);
  }

  // An album's kind: is it a studio album, or a compilation, live record and the like (whose year
  // isn't when its music was made)? Null if Navidrome doesn't know the album.
  async albumKind(albumId) {
    const r = await this.call('getAlbum', { id: albumId });
    const a = r.album;
    if (!a) return null;
    const types = (a.releaseTypes || []).map((t) => String(t).toLowerCase());
    return { studio: isStudio(a, types), typed: Boolean(types.length || a.isCompilation), year: Number(a.originalReleaseDate?.year) || Number(a.year) || null };
  }

  // For telling same-named artists apart elsewhere: the library artist's MusicBrainz id and the
  // album and track titles we own (normalised). Null if the library has no exact match.
  async artistHints(name) {
    const a = await this.findArtist(name);
    if (!a || norm(a.name) !== norm(name)) return null;
    const r = await this.call('getArtist', { id: a.id });
    const titles = new Set((r.artist?.album || []).map((al) => norm(al.name)));
    for (const t of await this.artistSongs(a.id).catch(() => [])) titles.add(norm(t.title));
    titles.delete('');
    return { mbid: r.artist?.musicBrainzId || a.musicBrainzId || null, titles };
  }

  async topSongs(artistName, count = 20) {
    const r = await this.call('getTopSongs', { artist: artistName, count });
    return (r.topSongs?.song || []).map(song);
  }

  // Artist id → songs from that artist and similar artists (Navidrome uses Last.fm for this).
  async similarToArtist(artistId, count = 50) {
    const r = await this.call('getSimilarSongs2', { id: artistId, count });
    return (r.similarSongs2?.song || []).map(song);
  }

  async similarToSong(songId, count = 50) {
    const r = await this.call('getSimilarSongs', { id: songId, count });
    return (r.similarSongs?.song || []).map(song);
  }

  // All genres with their song counts (used to weight rare genres above generic ones).
  async genres() {
    const r = await this.call('getGenres');
    return (r.genres?.genre || []).map((g) => ({ name: g.value, songs: g.songCount || 0 }));
  }

  async songsByGenre(genre, count = 100, offset = 0) {
    const r = await this.call('getSongsByGenre', { genre, count, offset });
    return (r.songsByGenre?.song || []).map(song);
  }

  // A new playlist of these songs, in order. Returns its id.
  async createPlaylist(name, songIds, { isPublic = false } = {}) {
    const r = await this.call('createPlaylist', { name, songId: songIds });
    const id = r.playlist?.id;
    if (!id) throw new Error('Navidrome returned no playlist id');
    if (isPublic) await this.call('updatePlaylist', { playlistId: id, public: true });
    return id;
  }

  async getSong(id) {
    const r = await this.call('getSong', { id });
    return r.song ? song(r.song) : null;
  }
}

const NOT_STUDIO = /live|compilation|soundtrack|remix|dj-mix|demo|interview|spokenword/;
function isStudio(a, types) {
  return !a.isCompilation && !types.some((t) => NOT_STUDIO.test(t)) && (!types.length || types.includes('album'));
}

const song = (s) => ({
  id: s.id,
  title: s.title,
  artist: s.artist,
  artistId: s.artistId,
  album: s.album,
  albumId: s.albumId ?? null,
  genres: s.genres?.map((g) => g.name) || (s.genre ? [s.genre] : []),
  // Passed through to /dj/queue-track, matching the admin row SUB/WAVE's own dashboard queues.
  genre: s.genre ?? null,
  year: s.year ?? null,
  duration: s.duration ?? null,
  path: s.path ?? null,
  size: s.size ?? null,
  ...(s.replayGain ? { replayGain: s.replayGain } : {}),
});

// Closest candidate by edit distance, accepted only for a small slip: at most 2 edits and
// at most 20% of the name (names under 5 letters must match exactly), and clearly better than the runner-up.
export function closest(items, want, nameOf) {
  const scored = items
    .map((it) => ({ it, d: editDistance(norm(nameOf(it)), want) }))
    .sort((a, b) => a.d - b.d);
  const [best, next] = scored;
  if (!best) return null;
  const allowed = want.length < 5 ? 0 : Math.min(2, Math.floor(want.length * 0.2)); // short names must be exact
  const ok = best.d <= allowed && (!next || next.d > best.d);
  return ok ? best.it : null;
}

export function editDistance(a, b) {
  const m = a.length, n = b.length;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n];
}

// The same artist under a billing: "Macklemore & Ryan Lewis", "Elvis Costello & The Attractions"
// and "Prince feat. …" count as Macklemore, Elvis Costello and Prince.
export function sameArtist(billed, name) {
  const a = norm(billed), n = norm(name);
  return Boolean(n) && (a === n || new RegExp(`^${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} (and|feat|featuring|ft|with|x) `).test(a));
}

// The act without its backing band, for spacing artists apart ("Elvis Costello & The Attractions"
// is Elvis Costello).
export function leadArtist(s) {
  return norm(s).replace(/ and the .*$/, '');
}

// The song a title names, whoever sings it: "Silent Night (Remastered)", "Silent Night - Live" and
// Dean Martin's "Silent Night" are one song.
export function songKey(title) {
  return norm(String(title || '').replace(/\s*[([][^)\]]*[)\]]/g, '').replace(/\s+[-–—]\s+.*$/, ''));
}

export function norm(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/^the\s+/, '')
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}
