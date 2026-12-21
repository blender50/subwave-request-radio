import { norm, sameArtist, leadArtist, songKey } from './navidrome.js';
import { log } from './log.js';
import { libraryGenresFor } from './similar.js';
import { isChristmas, inSeason } from './seasonal.js';

const SONG_GAP = 25; // tracks before the same song (anyone's version) may play again
const GENRE_MIN_TRACKS = 15; // fewer and a genre run would loop: leave the request to the booth
const XMAS_SEARCHES = ['christmas', 'xmas', 'santa', 'jingle', 'sleigh', 'mistletoe', 'rudolph', 'reindeer', 'noel', 'silent night', 'holy night', 'deck the hall', 'feliz navidad', 'drummer boy', 'wonderland', 'let it snow', 'joy to the world', 'carol of the bells'];

// Chooses the next track for the current seed. WWARDJD: shape the run, don't loop, don't jar.
export class Picker {
  constructor({ subwave, navidrome, similar, shaping, countries = null, lidarr = null }) {
    this.lidarr = lidarr; // whole discographies, for the era check
    this.sw = subwave;
    this.countries = countries;
    this.nd = navidrome;
    this.sim = similar;
    this.shaping = shaping;
    this.cache = new Map(); // per-seed candidate pools
    this.christmasStyleMin = 8; // a Christmas set in one style is short by nature
    this.genrePools = new Map(); // genre/Christmas pools, kept across seeds for half an hour
    this.now = () => new Date();
  }

  // WWARDJD: no Christmas songs outside the season, unless the run is a Christmas request.
  // WWARDJD: no intros, skits or interludes as picks ("Swordfish (intro)"), and no 18-minute live
  // mix as filler. The requested artist's own tracks (and a requested song) aren't held to the cap.
  unfit(st, t) {
    if (this.offSeason(st, t)) return true;
    if (this.shaping.skipFiller !== false && isFiller(t)) return true;
    // Length: other artists' tracks only (a Minutemen run keeps its 80-second songs).
    if (sameArtist(t.artist, st.seed?.artist || '') || typeof t.duration !== 'number' || !t.duration) return false;
    const cap = (this.shaping.maxFillMinutes ?? 10) * 60;
    return t.duration < 90 || (cap > 0 && t.duration > cap);
  }

  offSeason(st, t) {
    const sh = this.shaping;
    if (st.seed?.christmas) return false; // a Christmas run, or one built on a Christmas song
    // "Only when asked": never in another run, whatever the date.
    if (sh.christmasOnlyWhenAsked) return isChristmas(t);
    if (sh.christmasOffSeason === false) return false;
    if (inSeason(sh.christmasSeason, this.now())) return false;
    return isChristmas(t);
  }

  clearCache() {
    this.cache.clear();
  }

  async memo(key, fn) {
    if (!this.cache.has(key)) this.cache.set(key, await fn().catch((e) => (log.warn('source failed', { key, err: e.message }), [])));
    return this.cache.get(key);
  }

  // Returns { track, source, exhausted? } or null.
  async next(st) {
    const seed = st.seed;
    if (!seed) return null;
    if (seed.mode === 'country') return this.nextCountry(st);
    if (seed.mode === 'genre') {
      const pool = seed.christmas && seed.style ? await this.christmasStylePool(seed) : await this.genrePool(seed);
      return this.nextFromPool(st, pool, 'genre');
    }
    const arrived = seed.awaiting ? await this.arrivedRequest(st) : null;
    if (arrived) return arrived;
    return seed.mode === 'artist' ? this.nextArtist(st) : this.nextSong(st);
  }

  // Country radio: artists from one country, picked to flow. First choice is a sound-alike (CLAP) of
  // the last track queued or on air; failing that, a track sharing its genres; artists rotate.
  async nextCountry(st) {
    const seed = st.seed;
    const pool = await this.memo(`country:${seed.country}:${seed.style || ''}`, () => this.countryPool(seed));
    return this.nextFromPool(st, pool, 'country');
  }

  // A run over a fixed pool of tracks (a country, a genre, Christmas), picked to flow.
  async nextFromPool(st, pool, tag) {
    if (!pool.length) return null;
    const byId = new Map(pool.map((t) => [t.id, t]));
    const ref = st.queuedByUs.at(-1)?.id || st.lastPlayId || null;
    if (ref) {
      const r = await this.sw.similarTracks(ref, 100).catch(() => ({ results: [] }));
      const near = (r.results || []).map((x) => byId.get(x.id)).filter((t) => t && this.eligible(st, t));
      if (near.length) return { track: near[Math.floor(Math.random() * Math.min(near.length, 3))], source: `${tag}:sound` };
    }
    const refSong = ref ? await this.nd.getSong(ref).catch(() => null) : null;
    const refGenres = new Set((refSong?.genres || []).map(norm));
    for (const relaxed of [false, true]) {
      const ok = pool.filter((t) => (relaxed ? !st.playedIds.includes(t.id) && !this.unfit(st, t) && !this.repeatsSong(st, t) : this.eligible(st, t)));
      if (!ok.length) continue;
      const scored = shuffle(ok).map((t) => ({ t, s: (t.genres || []).filter((g) => refGenres.has(norm(g))).length }));
      scored.sort((a, b) => b.s - a.s);
      const top = scored.filter((x) => x.s === scored[0].s);
      // :sound = sound-alike of the track before, :style = shares its genres, :any = neither.
      return { track: top[0].t, source: `${tag}${relaxed ? '-relaxed' : ''}:${scored[0].s ? 'style' : 'any'}` };
    }
    return null;
  }

  // A library genre for what the listener asked ("jazz", "blues radio", "new wave music"): an exact
  // match on the library's own genre names, with enough tracks to make a run. Christmas is its own
  // pool (genre tags, Christmas albums and clearly Christmas titles).
  // Christmas in a style ("Christmas jazz"): the Christmas pool narrowed to the style, when that
  // makes a set; else the style's own run with its Christmas songs in it (not much Christmas jazz in
  // the stacks: jazz, and the Christmas jazz there is); else plain Christmas.
  async matchGenre(name, style = null) {
    const k = norm(String(name).replace(/\s+(music|songs?|tunes|radio|stuff|tracks|hits|classics)$/i, ''));
    if (!k) return null;
    if (k === 'christmas' && style) {
      const { label, names, stylePool, styled } = await this.christmasInStyle(style);
      if (styled.length >= this.christmasStyleMin) return { genre: `Christmas ${label}`, genres: names, christmas: true, style, tracks: styled.length };
      if (stylePool.length >= GENRE_MIN_TRACKS) {
        log.info('little Christmas in that style: the style, with its Christmas songs', { style, christmas: styled.length });
        return { genre: label, genres: names, christmas: true, style, mix: true, tracks: stylePool.length };
      }
      log.info('too little in that style: plain Christmas', { style, christmas: styled.length, style_tracks: stylePool.length });
    }
    if (k === 'christmas') {
      const pool = await this.genrePool({ christmas: true });
      return pool.length >= GENRE_MIN_TRACKS ? { genre: 'Christmas', genres: [], christmas: true, tracks: pool.length } : null;
    }
    const w = await this.genreWeights();
    const names = [...w.names.entries()].filter(([key]) => key === k).map(([, n]) => n);
    const tracks = names.reduce((a, n) => a + (w.count.get(norm(n)) || 0), 0);
    return names.length && tracks >= GENRE_MIN_TRACKS ? { genre: names[0], genres: names, christmas: false, tracks } : null;
  }

  // The library's genres of a style, kinds included ("Vocal Jazz" is jazz); the tracks under them;
  // and the Christmas tracks in that style: tagged as both ("Christmas Jazz"), or by an artist who
  // plays it — a third or more of their other tracks carry it. One stray tag doesn't make a player:
  // album tags are loose (a Bob Dylan or Blue Rodeo record tagged "Jazz" somewhere).
  async christmasInStyle(style) {
    const re = new RegExp(`(^| )${norm(style).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}( |$)`);
    const w = await this.genreWeights();
    const names = [...w.names.entries()].filter(([key, n]) => re.test(key) && !isChristmas({ genres: [n] })).map(([, n]) => n);
    const label = w.names.get(norm(style)) || style.replace(/\b\w/g, (c) => c.toUpperCase());
    const stylePool = names.length ? await this.genrePool({ genres: names }) : [];
    const xmas = await this.genrePool({ christmas: true });
    const players = await this.stylePlayers(style, re, xmas);
    const both = (t) => (t.genres || []).some((g) => re.test(norm(g)) && isChristmas({ genres: [g] }));
    const styled = xmas.filter((t) => players.has(norm(t.artist)) || both(t));
    return { label, names, stylePool, styled };
  }

  async stylePlayers(style, re, xmas) {
    const key = `players:${norm(style)}`;
    const hit = this.genrePools.get(key);
    if (hit && Date.now() - hit.at < 30 * 60e3) return hit.pool;
    const ids = new Map();
    for (const t of xmas) if (t.artistId && !ids.has(norm(t.artist))) ids.set(norm(t.artist), t.artistId);
    const players = new Set();
    for (const [a, id] of [...ids].slice(0, 300)) {
      const rest = (await this.nd.artistSongs(id).catch(() => [])).filter((t) => !isChristmas(t));
      const inStyle = rest.filter((t) => (t.genres || []).some((g) => re.test(norm(g)))).length;
      if (rest.length && inStyle * 3 >= rest.length) players.add(a);
    }
    log.info('style players', { style, christmasArtists: ids.size, players: [...players].slice(0, 20) });
    this.genrePools.set(key, { at: Date.now(), pool: players });
    return players;
  }

  async christmasStylePool(seed) {
    const { stylePool, styled } = await this.christmasInStyle(seed.style);
    if (!seed.mix) return styled;
    const out = new Map(stylePool.map((t) => [t.id, t]));
    for (const t of styled) out.set(t.id, t);
    return [...out.values()];
  }

  async genrePool(seed) {
    const key = seed.christmas ? 'christmas' : `genre:${(seed.genres || []).join('|')}`;
    const hit = this.genrePools.get(key);
    if (hit && Date.now() - hit.at < 30 * 60e3) return hit.pool;
    const out = new Map();
    const names = seed.christmas ? (await this.nd.genres().catch(() => [])).map((g) => g.name).filter((n) => isChristmas({ genres: [n] })) : seed.genres || [];
    for (const g of names) {
      // Big genres (Rock: thousands of tracks) are capped; the sound-alike step narrows them anyway.
      for (let offset = 0; offset < 2000; offset += 500) {
        const page = await this.nd.songsByGenre(g, 500, offset).catch(() => []);
        for (const t of page) out.set(t.id, t);
        if (page.length < 500) break;
      }
    }
    if (seed.christmas) {
      for (const q of XMAS_SEARCHES) for (const t of await this.nd.searchSongs(q, 200).catch(() => [])) if (isChristmas(t)) out.set(t.id, t);
    }
    const pool = [...out.values()];
    log.info('genre pool', { genre: seed.christmas ? 'Christmas' : seed.genres, tracks: pool.length });
    this.genrePools.set(key, { at: Date.now(), pool });
    return pool;
  }

  // Every library track by an artist from the seed's country (narrowed to the asked-for style when
  // that leaves enough to work with).
  async countryPool(seed) {
    const artists = this.countries?.artistsIn(seed.country) || [];
    const out = new Map();
    for (const a of artists) {
      let songs = await this.nd.artistSongs(a.id).catch(() => null);
      if (!songs) {
        // Navidrome ids change after a full scan: find the artist again by name.
        const f = await this.nd.findArtist(a.name).catch(() => null);
        songs = f && norm(f.name) === norm(a.name) ? await this.nd.artistSongs(f.id).catch(() => []) : [];
      }
      // Albums can carry guests from elsewhere: keep tracks by this artist (or another from the country).
      for (const t of songs) if (norm(t.artist) === norm(a.name) || this.countries.countryOf(t.artist) === seed.country) out.set(t.id, t);
    }
    let pool = [...out.values()];
    if (seed.style) {
      const want = norm(seed.style);
      const styled = seed.christmas ? pool.filter(isChristmas) : pool.filter((t) => (t.genres || []).some((g) => norm(g).includes(want)));
      log.info('country pool', { country: seed.country, style: seed.style, artists: artists.length, tracks: pool.length, inStyle: styled.length });
      // Christmas is a hard filter ("Canadian Christmas" must never drift into the rest of the catalogue);
      // an ordinary style only applies when it leaves enough to work with.
      if (seed.christmas || styled.length >= 5) pool = styled;
    } else log.info('country pool', { country: seed.country, artists: artists.length, tracks: pool.length });
    return pool;
  }

  // WWARDJD: never the same song twice close together, whoever sings it. A sound-alike of Sinatra's
  // "Silent Night" is Dean Martin's "Silent Night". Our picks still waiting count as just played.
  repeatsSong(st, t) {
    const k = songKey(t.title);
    if (!k) return false;
    return (st.queuedByUs || []).some((q) => songKey(q.title) === k) || (st.recentSongs || []).slice(0, SONG_GAP).includes(k);
  }

  eligible(st, t, { allowSeedArtist = true } = {}) {
    if (!t?.id || st.playedIds.includes(t.id)) return false;
    if (this.unfit(st, t) || this.repeatsSong(st, t)) return false;
    const a = norm(t.artist);
    if (!allowSeedArtist && st.seed && a === norm(st.seed.artist)) return false;
    // One track per compilation per run: a soundtrack's album-wide tags ("Swordfish": Electronic,
    // Trance, Hip Hop…) make all its tracks score alike, and genre fill kept going back to it.
    const dir = albumDir(t);
    if (dir && !sameArtist(t.artist, st.seed?.artist || '')) {
      const by = st.fillDirs?.[dir];
      if (by && by !== leadArtist(t.artist)) return false;
    }
    // Keep non-seed artists from bunching up. Our picks still waiting in the queue count as the most
    // recent plays: with two slots filled at once, the second pick is chosen before the first airs.
    const waiting = (st.queuedByUs || []).map((q) => q.artist).reverse();
    const gap = [...waiting, ...st.recentArtists].slice(0, this.shaping.artistGap).map(leadArtist);
    // Artist radio's artist has their own share; in song radio the requested song's artist is
    // spaced like anyone else ("Can't Hold Us" shouldn't make a Macklemore & Ryan Lewis queue).
    const ownShare = st.seed?.mode === 'artist' && a === norm(st.seed.artist);
    if (gap.includes(leadArtist(t.artist)) && !ownShare) return false;
    return true;
  }

  async nextArtist(st) {
    const seed = st.seed;
    const share = st.share ?? this.shaping.defaultShare;
    const { total = 0, seed: seedPicks = 0 } = st.picks || {};
    // Seed artist when our picks are behind the target share (first pick after a request is always the seed artist).
    const wantSeed = share >= 1 || total === 0 || seedPicks < share * (total + 1) - 0.5;

    if (wantSeed) {
      const own = await this.seedPool(st);
      const pick = own.find((t) => this.eligible(st, t));
      if (pick) return { track: pick, source: 'seed-artist' };
      if (share >= 1) return { ...(await this.similarArtist(st)), exhausted: true };
    }
    const sim = await this.similarArtist(st);
    if (sim) return sim;
    // Nothing in the library sounds like this artist. WWARDJD: one more of theirs, then hand the
    // station back rather than playing one artist on a loop.
    if ((st.picks?.seedOnly || 0) >= (this.shaping.maxSeedOnly ?? 1)) return { handBack: true };
    return this.fallbackSeedArtist(st);
  }

  // A run built on a stand-in, for an artist Lidarr has on order: every few minutes, see whether
  // they've reached the library. When they have, one of their top tracks plays next, once.
  async arrivedRequest(st) {
    const w = st.seed.awaiting;
    const found = await this.memo(`await:${norm(w.artist)}:${this.checkSlot()}`, async () => {
      const name = await this.canonicalName(w.artist);
      const a = await this.nd.findArtist(name).catch(() => null);
      return a && (sameArtist(a.name, name) || sameArtist(a.name, w.artist)) ? a : null;
    });
    if (!found) return null;
    const top = await this.nd.topSongs(found.name, 10).catch(() => []);
    const all = top.length ? top : await this.nd.artistSongs(found.id).catch(() => []);
    const t = all.find((x) => this.eligible(st, x));
    if (!t) return null;
    st.seed.awaiting = null;
    log.info('requested artist arrived in the library', { artist: found.name, run: st.seed.artist });
    return { track: t, source: 'requested-arrived', arrivedFor: { artist: found.name, artistId: found.id, who: w.who } };
  }

  // The seed artist's own tracks: top songs first (shuffled among themselves), then the rest.
  async seedPool(st) {
    const seed = st.seed;
    // A run for an artist we didn't have: every few minutes, see whether Lidarr's download has
    // reached the library. When it has, they join the run, opening the next stretch.
    if (seed.missing && !seed.artistId) {
      const found = await this.memo(`missing:${norm(seed.artist)}:${this.checkSlot()}`, async () => {
        const a = await this.nd.findArtist(seed.artist).catch(() => null);
        return a && sameArtist(a.name, seed.artist) ? a : null;
      });
      if (!found) return [];
      seed.artistId = found.id;
      seed.arrived = Date.now();
      st.picks = { total: 0, seed: 0 }; // their first track comes next, then the usual share
      log.info('requested artist arrived in the library', { artist: seed.artist });
    }
    return this.memo(`artist:${seed.artistId}`, async () => {
      const top = await this.nd.topSongs(seed.artist, 30).catch(() => []);
      const all = await this.nd.artistSongs(seed.artistId);
      const topIds = new Set(top.map((t) => t.id));
      return [...shuffle(all.filter((t) => topIds.has(t.id))), ...shuffle(all.filter((t) => !topIds.has(t.id)))];
    });
  }

  // Similar-artist picks. Every source (Deezer peers you own, Navidrome similar, CLAP sound-alikes,
  // and library tracks in the seed's own genres) feeds one pool, scored by how much *specific*
  // genre the candidate shares with the seed. Navidrome pads its list with random library
  // tracks when it knows few neighbours, and CLAP crosses genres freely, so neither is trusted
  // on its own: a candidate must be a Deezer peer or clear the genre bar. If nothing does, we
  // return null and the caller plays more of the requested artist instead of filler.
  async similarArtist(st) {
    const seed = st.seed;
    const ranked = await this.memo(`cands:${seed.artistId || `missing:${norm(seed.artist)}`}`, () => this.scoreCandidates(st));
    // A run for an artist we don't have yet is built from their relatives: those first, and genre
    // fill only when no relative is free.
    const tiers = seed.missing && !seed.artistId ? [(c) => c.bonus > 0, () => true] : [() => true];
    for (const relaxed of [false, true]) for (const tier of tiers) {
      const ok = ranked.filter((c) =>
        tier(c) && (relaxed ? c.id && !st.playedIds.includes(c.id) && !this.unfit(st, c) && !this.repeatsSong(st, c) : this.eligible(st, c, { allowSeedArtist: false })),
      );
      if (ok.length) {
        const c = ok[Math.floor(Math.random() * Math.min(ok.length, 4))]; // variety among the best few
        return { track: c, source: (relaxed ? 'similar-relaxed:' : 'similar:') + c.why };
      }
    }
    return null;
  }

  async scoreCandidates(st, { keepRejected = false } = {}) {
    const seed = st.seed;
    const own = await this.seedPool(st);
    const weights = await this.genreWeights();
    // Seed profile: each of its genres, weighted by rarity × how many of its tracks carry it.
    const freq = new Map();
    for (const t of own) for (const g of t.genres || []) freq.set(norm(g), (freq.get(norm(g)) || 0) + 1);
    const profile = new Map([...freq].map(([g, n]) => [g, (weights.get(g) ?? weights.default) * Math.sqrt(n)]));
    // Untagged files (Loony): borrow the profile from Deezer — the artist's own album genres, or its
    // relatives' — mapped onto the genre names this library uses.
    let borrowed = null;
    let groups = null; // borrowed: [{ deezer, w, libs:Set }]
    // Deezer peers you actually own — the strongest signal.
    const peers = await this.libraryArtistsLike(seed.artist, 15).catch(() => []);
    const peerSongs = new Map();
    for (const a of peers) peerSongs.set(a.name, await this.nd.topSongs(a.name, 15).catch(() => []));
    // An artist we don't have: their sound is what their relatives on the shelves are tagged with
    // (Deezer's broad families map onto stray tags: "Rock" → Christian Rock).
    if (!profile.size && seed.missing) {
      const pf = new Map();
      for (const a of peers.filter((x) => !x.via || x.via.includes('deezer')))
        for (const t of peerSongs.get(a.name) || []) for (const g of t.genres || []) pf.set(norm(g), (pf.get(norm(g)) || 0) + 1);
      for (const [g, n] of pf) if (n >= 2) profile.set(g, (weights.get(g) ?? weights.default) * Math.sqrt(n));
      if (profile.size) {
        borrowed = 'owned';
        log.info('genres from owned relatives', { artist: seed.artist, search: [...profile].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k]) => weights.names.get(k) || k) });
      }
    }
    // A thin profile of their own (Oscar Peterson's album says just "Jazz"): fill it out with their
    // MusicBrainz tags (bebop, swing, vocal jazz…) at half weight, so a rock album that merely lists
    // "Jazz" among its genres matches a small part of their sound, not all of it.
    if (profile.size && profile.size <= 2 && !seed.missing && this.sim?.tags) {
      const before = profile.size;
      for (const t of await this.sim.tags(seed.artist)) {
        const k = norm(t.name);
        if (!profile.has(k) && (weights.count.get(k) || 0) >= 5) profile.set(k, 0.5 * (weights.get(k) ?? weights.default) * Math.sqrt(t.n));
      }
      if (profile.size > before) log.info('genres filled out from musicbrainz', { artist: seed.artist, search: [...profile.keys()].map((k) => weights.names.get(k) || k) });
    }
    // Still nothing: the artist's MusicBrainz tags, where they match this library's own genre names
    // ("post-punk" → Post-Punk). Specific, where Deezer's families ("Alternative") also take in
    // Alternative Folk: Gang of Four's closest sound was The Avett Brothers.
    if (!profile.size && this.sim?.tags) {
      for (const t of await this.sim.tags(seed.artist)) {
        const k = norm(t.name);
        if ((weights.count.get(k) || 0) >= 5) profile.set(k, 0.5 * (weights.get(k) ?? weights.default) * Math.sqrt(t.n));
      }
      if (profile.size) {
        borrowed = 'musicbrainz';
        log.info('genres from musicbrainz', { artist: seed.artist, search: [...profile].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k]) => weights.names.get(k) || k) });
      }
    }
    if (!profile.size && this.sim?.borrowedGenres) {
      const b = await this.sim.borrowedGenres(seed.artist).catch(() => ({ genres: [] }));
      const libNames = [...weights.names.values()];
      const total = [...weights.count.values()].reduce((a, n) => a + n, 0) + 1;
      // Each Deezer genre counts once, however many library tags it maps to, weighted by how often
      // it appears and how rare its whole family is in this library: "R&B" (a few hundred tracks)
      // outweighs "Pop" (every flavour of pop together).
      groups = b.genres
        .map((g) => {
          const libs = new Set(libraryGenresFor(g.name, libNames).map(norm));
          const songs = [...libs].reduce((a, k) => a + (weights.count.get(k) || 0), 0);
          return { deezer: g.name, libs, w: Math.sqrt(g.n) * Math.log(total / (songs + 1)) };
        })
        .filter((g) => g.libs.size && g.w > 0);
      // The artist's main genre on Deezer (most albums; Deezer's order breaks ties) must be matched:
      // sharing only a side genre (Loony's hip hop or pop) isn't enough to sit next to her.
      if (groups.length) groups[0].primary = true;
      // Search the rarest tags of the heaviest families.
      for (const g of [...groups].sort((a, b) => b.w - a.w)) {
        const libs = [...g.libs].filter((k) => (weights.count.get(k) || 0) >= 5).sort((a, b) => (weights.get(b) || 0) - (weights.get(a) || 0)).slice(0, 2);
        for (const k of libs) profile.set(k, g.w);
      }
      if (groups.length) borrowed = b.from;
      log.info('borrowed genres', {
        artist: seed.artist,
        from: b.from,
        families: groups.map((g) => `${g.deezer}${g.primary ? ' (main)' : ''} ${g.w.toFixed(2)} (${g.libs.size} tags)`),
        search: [...profile.keys()].map((k) => weights.names.get(k) || k),
      });
    }
    const profileTotal = [...profile.values()].reduce((a, b) => a + b, 0) || 1;
    const groupTotal = groups?.reduce((a, g) => a + g.w, 0) || 1;
    const tagsOf = (t) => new Set((t.genres || (t.genre ? String(t.genre).split(/[,;/]/) : [])).map(norm));
    const matchesPrimary = (t) => !groups?.length || [...tagsOf(t)].some((x) => groups[0].libs.has(x));
    // Style match, both ways: how much of the seed's sound the candidate shares, and how much of
    // the candidate is that sound. One way alone, a seed tagged just "Jazz" (Oscar Peterson) matched
    // Abbey Road perfectly: its tracks carry all 24 of the album's tags, Jazz among them.
    // A candidate's tag is the seed's sound if it is one of the seed's genres, or a kind of one:
    // "Vocal Jazz" and "Nu Jazz" are jazz; "Rock" is not.
    const seedWords = [...(groups?.length ? groups.flatMap((x) => [...x.libs]) : profile.keys())];
    const kindOf = (g) => seedWords.some((k) => k === g || ` ${g} `.includes(` ${k} `));
    const ofSeed = kindOf;
    const genreScore = (t) => {
      const gs = new Set((t.genres || (t.genre ? String(t.genre).split(/[,;/]/) : [])).map(norm).filter(Boolean));
      let shared;
      if (groups?.length) shared = groups.reduce((a, g) => a + ([...gs].some((x) => g.libs.has(x)) ? g.w : 0), 0) / groupTotal;
      else {
        let s = 0;
        for (const g of gs) s += profile.get(g) || 0;
        shared = s / profileTotal;
      }
      if (!shared || gs.size <= 1) return shared;
      // The candidate's side counts every tag alike: "Rock, Jazz" is half jazz, not mostly jazz
      // because Rock is common.
      const mine = [...gs].filter(ofSeed).length;
      return Math.sqrt(shared * (mine / gs.size));
    };

    const cands = new Map();
    const add = (t, why, bonus = 0) => {
      if (!t?.id || norm(t.artist) === norm(seed.artist)) return;
      const prev = cands.get(t.id);
      const c = prev || { ...t, why, bonus: 0, sources: new Set() };
      c.bonus = Math.max(c.bonus, bonus);
      c.sources.add(why);
      cands.set(t.id, c);
    };

    for (const a of peers) {
      // A relative only ListenBrainz names (it leans popular) ranks higher but still has to clear the
      // style bar; Deezer's relatives qualify outright.
      const lbOnly = a.via && !a.via.includes('deezer');
      for (const t of peerSongs.get(a.name) || []) {
        if (!lbOnly) add(t, 'peer', 0.5 + 0.3 * (a.match ?? 0.5));
        else {
          add(t, 'peer(listenbrainz)', 0);
          const c = cands.get(t.id);
          if (c) c.lift = Math.max(c.lift || 0, 0.2 * (a.match ?? 0.5));
        }
      }
    }
    if (seed.artistId) for (const t of await this.nd.similarToArtist(seed.artistId, 80).catch(() => [])) add(t, 'navidrome');
    for (const t of await this.soundAlikesOfArtist(st).catch(() => [])) add(t, 'sound');
    // Library tracks in the seed's most distinctive genres.
    const top = [...profile].filter(([g]) => (weights.count.get(g) || 0) >= 5).sort((a, b) => b[1] - a[1]).slice(0, 5);
    for (const [g] of top) {
      const name = weights.names.get(g) || g;
      let songs = [];
      try {
        songs = await this.nd.songsByGenre(name, 150);
      } catch {}
      for (const t of songs) add(t, borrowed === 'owned' ? 'genre(relatives)' : borrowed === 'musicbrainz' ? 'genre(musicbrainz)' : borrowed ? 'genre(deezer)' : 'genre');
    }

    // CLAP results carry no genre tags (or file details): fill them in from Navidrome before scoring,
    // or every sound-alike scores 0 and is thrown away.
    const bare = [...cands.values()].filter((c) => !c.genres?.length && !c.genre).slice(0, 60);
    for (let i = 0; i < bare.length; i += 6) {
      await Promise.all(
        bare.slice(i, i + 6).map(async (c) => {
          const full = await this.nd.getSong(c.id).catch(() => null);
          if (full) Object.assign(c, { ...full, why: c.why, bonus: c.bonus, sources: c.sources });
        }),
      );
    }

    // A run on a stand-in for someone else: lean toward who was asked for.
    const leanTo = seed.leanTo ? await this.leanToward(seed.leanTo, seed.artist).catch(() => null) : null;
    const lean = leanTo?.rel ? leanTo : null; // a failed lookup memoises as []
    // How much of a candidate's sound is the requested artist's (rarity-weighted share of its tags).
    const leanStyle = (c) => {
      const tags = [...tagsOf(c)];
      const all = tags.reduce((a, g) => a + (weights.get(g) ?? weights.default), 0);
      const hit = tags.filter((g) => lean.tags.has(g)).reduce((a, g) => a + (weights.get(g) ?? weights.default), 0);
      return all ? hit / all : 0;
    };

    // The seed's era: the years of their studio albums in the library, with 8 years' grace either
    // side. A pick from further off fades (to 40% some 30 years out): a "Rock, Jazz" album from
    // 1982 is not Oscar Peterson's 1959 jazz, whatever its tags say. No years, no effect.
    const years = seed.artistId ? await this.memo(`era:${seed.artistId}`, async () => (this.nd.studioYears ? this.nd.studioYears(seed.artistId) : [])) : [];
    const era = Array.isArray(years) && years.length ? { from: Math.min(...years) - 8, to: Math.max(...years) + 8 } : null;
    const offEra = (y) => (!era || !(y > 1900) ? 0 : y < era.from ? era.from - y : y > era.to ? y - era.to : 0);
    const eraFactor = async (t) => {
      const off = offEra(Number(t.year));
      if (!off) return 1;
      // Before marking a pick down, look at its album: a compilation or live record's year isn't
      // when the music was made (a 1990 Billie Holiday collection is still 1950s jazz).
      if (t.albumId && this.nd.albumKind) {
        const k = await this.memo(`album:${t.albumId}`, async () => this.nd.albumKind(t.albumId));
        if (k && k.typed && !k.studio) return 1;
      }
      // A contemporary is judged by their career, not this one track: Tony Bennett's 2006 Duets is
      // still Oscar Peterson's era, because his studio albums go back to the 1950s. Only an artist
      // whose whole studio career lies outside the era is marked down (Midnight Oil, from 1978).
      if (t.artistId || t.artist) {
        // Their whole studio career as Lidarr knows it (monitored or not); failing that, the studio
        // albums of theirs in the library (a soundtrack's track artist isn't a Lidarr artist).
        const ys = await this.memo(`career:${norm(t.artist)}`, async () => {
          const fromLidarr = this.lidarr?.configured ? await this.lidarr.careerYears(t.artist).catch(() => null) : null;
          if (fromLidarr?.length) return fromLidarr;
          return t.artistId && this.nd.studioYears ? this.nd.studioYears(t.artistId) : [];
        });
        if (Array.isArray(ys) && ys.length && Math.min(...ys) <= era.to && Math.max(...ys) >= era.from) return 1;
      }
      return Math.max(0.3, 1 - off / 20);
    };

    const min = this.shaping.similarMinGenre ?? 0.3;
    const out = [];
    for (const c of cands.values()) {
      c.eraFactor = await eraFactor(c);
      c.genreScore = genreScore(c) * c.eraFactor;
      // Leaning: style counts half the stand-in's sound, half the requested artist's, and being
      // their relative adds to the score. The bar to qualify stays the stand-in's alone.
      const style = lean?.tags.size ? 0.5 * c.genreScore + 0.5 * leanStyle(c) : c.genreScore;
      c.lean = lean ? +(style - c.genreScore + 0.3 * (lean.rel.get(norm(c.artist)) || 0)).toFixed(3) : 0;
      c.score = c.genreScore + c.bonus + (c.lift || 0) + c.lean + (c.sources.size > 1 ? 0.05 * (c.sources.size - 1) : 0);
      c.accepted = c.bonus > 0 || (c.genreScore >= min && matchesPrimary(c));
      // Why, where the bar alone doesn't show it (for the web UI's similar-artists table).
      c.reason = c.bonus > 0 ? 'Deezer relative you own'
        : !c.accepted && c.genreScore >= min ? `misses main genre (${groups[0].deezer})`
        : c.sources.has('peer(listenbrainz)') ? (c.accepted ? 'ListenBrainz relative you own' : 'ListenBrainz relative, but a different style') : null;
      c.why = [...c.sources].join('+');
      if (c.accepted || keepRejected) out.push(c);
    }
    // Spread across artists: best track per artist first, then the rest.
    out.sort((a, b) => b.score - a.score);
    const firstPerArtist = new Set();
    const lead = [], tail = [];
    for (const c of out) (firstPerArtist.has(norm(c.artist)) ? tail : (firstPerArtist.add(norm(c.artist)), lead)).push(c);
    return [...lead, ...tail];
  }

  // Rarity weight per genre across the library: "Rock" (thousands of tracks) ≈ 0, "Country Folk" high.
  async genreWeights() {
    if (this._gw && Date.now() - this._gw.at < 6 * 3600e3) return this._gw.w;
    let list = [];
    try {
      list = await this.nd.genres();
    } catch (e) {
      log.warn('genre list unavailable; genres weighted equally', { err: e.message });
    }
    const total = list.reduce((a, g) => a + g.songs, 0) || 1;
    const w = new Map();
    w.count = new Map();
    w.names = new Map();
    for (const g of list) {
      const k = norm(g.name);
      w.set(k, Math.log((total + 1) / (g.songs + 1)));
      w.count.set(k, g.songs);
      w.names.set(k, g.name);
    }
    w.default = Math.log(total + 1); // unknown genre: treat as rare
    this._gw = { w, at: Date.now() };
    return w;
  }

  // SUB/WAVE's CLAP sound-alikes for a handful of the seed artist's tracks, by other artists.
  async soundAlikesOfArtist(st) {
    const seed = st.seed;
    const own = (await this.seedPool(st)).slice(0, 4);
    const best = new Map();
    for (const t of own) {
      const r = await this.sw.similarTracks(t.id, 20).catch(() => ({ results: [] }));
      for (const x of r.results || []) {
        if (norm(x.artist) === norm(seed.artist)) continue;
        if (!best.has(x.id) || best.get(x.id).similarity < x.similarity) best.set(x.id, x);
      }
    }
    return [...best.values()].sort((a, b) => (b.similarity ?? 0) - (a.similarity ?? 0));
  }

  async fallbackSeedArtist(st) {
    const own = await this.seedPool(st);
    const pick = own.find((t) => this.eligible(st, t));
    return pick ? { track: pick, source: 'seed-artist-only' } : null;
  }

  async nextSong(st) {
    const seed = st.seed;
    const topN = st.topN ?? this.shaping.songTopN;

    // The requested song itself first.
    if ((st.picks?.total || 0) === 0 && !st.playedIds.includes(seed.trackId) && !seed.alreadyQueued) {
      const t = await this.nd.getSong(seed.trackId).catch(() => null);
      if (t) return { track: t, source: 'seed-song' };
    }

    const ranked = await this.memo(`simS:${seed.trackId}`, () => this.rankSongNeighbours(seed));
    const pool = ranked.filter((t) => this.eligible(st, t)).slice(0, topN);
    if (pool.length) return { track: pool[Math.floor(Math.random() * Math.min(pool.length, 3))], source: pool[0].source };

    // Widen once before giving up.
    const wide = ranked.filter((t) => this.eligible(st, t));
    if (wide.length) return { track: wide[0], source: wide[0].source + '-wide' };
    return null;
  }

  // CLAP sound-alikes re-ranked by genre overlap and artist similarity (Deezer/Last.fm), so a mellow
  // Stone Temple Pilots cut doesn't outrank Zero 7 after Morcheeba.
  async rankSongNeighbours(seed) {
    const seedSong = await this.nd.getSong(seed.trackId).catch(() => null);
    const seedGenres = new Set((seedSong?.genres || []).map(norm));
    const likeArtists = new Map((await this.sim.similarArtists(seed.artist, 100).catch(() => [])).map((a) => [norm(a.name), a.match]));

    const out = new Map();
    const add = (t, base, source) => {
      if (!t?.id || t.id === seed.trackId || out.has(t.id)) return;
      const genres = (t.genres || (t.genre ? String(t.genre).split(/[,;/]/) : [])).map((g) => norm(g));
      const overlap = genres.filter((g) => seedGenres.has(g)).length;
      const lfm = norm(t.artist) === norm(seed.artist) ? 0.6 : likeArtists.get(norm(t.artist)) || 0;
      const score = base + (overlap ? 0.04 + 0.01 * overlap : 0) + 0.06 * lfm;
      out.set(t.id, { ...t, genres, score, source });
    };

    const clap = await this.sw.similarTracks(seed.trackId, 40).catch(() => ({ results: [] }));
    for (const r of clap.results || []) add(r, r.similarity ?? 0.9, 'sound-alike');

    if (out.size < 10) {
      for (const t of await this.nd.similarToSong(seed.trackId, 40).catch(() => [])) add(t, 0.88, 'navidrome-similar-song');
    }
    if (out.size < 10 && this.sim.enabled) {
      for (const t of (await this.sim.similarTracks(seed.artist, seed.title, 30).catch(() => [])).slice(0, 20)) {
        const s = await this.nd.findSong(t.title, t.artist).catch(() => null);
        if (s) add(s, 0.85 + 0.05 * t.match, 'similar-song');
      }
    }
    return [...out.values()].sort((a, b) => b.score - a.score);
  }

  // Similar artists (Deezer/Last.fm) that actually exist in the library.
  // What a request for `name` (not in the library) points at: their relatives on Deezer (owned or
  // not, by match) and the genre tags their owned relatives carry. For leaning a stand-in's run.
  leanToward(name, standIn = null) {
    return this.memo(`lean:${norm(name)}:${norm(standIn || '')}`, async () => {
      const proper = await this.canonicalName(name);
      const sims = await this.sim.similarArtists(proper, 50).catch(() => []);
      const rel = new Map(sims.map((s) => [norm(s.name), s.match ?? 0.5]));
      const tags = new Map();
      // Their sound, from their other relatives: the stand-in's own tags already drive the run.
      for (const a of (await this.libraryArtistsLike(proper, 8).catch(() => [])).filter((x) => (!x.via || x.via.includes('deezer')) && norm(x.name) !== norm(standIn || '')))
        for (const t of await this.nd.topSongs(a.name, 15).catch(() => [])) for (const g of t.genres || []) tags.set(norm(g), (tags.get(norm(g)) || 0) + 1);
      for (const [g, n] of tags) if (n < 2) tags.delete(g);
      return { rel, tags };
    });
  }

  // Which library check we're on: a new one every ARRIVAL_CHECK_MINUTES (3 by default), so an
  // ordered artist is noticed soon after Lidarr's download reaches the library.
  checkSlot() {
    const every = Math.max(1, Number(this.shaping.arrivalCheckMinutes) || 3) * 60e3;
    return Math.floor(Number(this.now()) / every);
  }

  // Deezer's { name, fans } for an artist name, or null.
  async artistInfo(name) {
    return (await this.sim?.artistInfo?.(name).catch(() => null)) || null;
  }

  // A listener's spelling of an artist → the proper name (Deezer's), or the input if unknown.
  async canonicalName(name) {
    return (await this.sim?.canonicalName?.(name).catch(() => null)) || name;
  }

  async libraryArtistsLike(name, max = 10) {
    const sims = await this.sim.similarArtists(name, 50).catch(() => []);
    const found = [];
    for (const s of sims) {
      const a = await this.nd.findArtist(s.name).catch(() => null);
      if (a) found.push({ ...a, match: s.match, via: s.via });
      if (found.length >= max) break;
    }
    return found;
  }
}

// The folder a track's file is in: its album, as the library holds it ("Paul Oakenfold/Swordfish").
export function albumDir(t) {
  const p = String(t?.path || '');
  const i = p.lastIndexOf('/');
  return i > 0 ? p.slice(0, i).toLowerCase() : null;
}

// Not a song to play on its own: a skit or interlude, or an "(intro)"/"(outro)" cut. A song simply
// called "Intro" (The xx) is still a song.
export function isFiller(t) {
  const title = String(t?.title || '');
  return /\b(skit|interlude)\b/i.test(title) || /[([]\s*(intro|outro)\s*[)\]]|\s[-–]\s*(intro|outro)\s*$/i.test(title);
}

export function shuffle(a) {
  const r = [...a];
  for (let i = r.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [r[i], r[j]] = [r[j], r[i]];
  }
  return r;
}
