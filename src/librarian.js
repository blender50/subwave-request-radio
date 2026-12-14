import { readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { chooseAlbum } from './lidarr.js';
import { norm } from './navidrome.js';
import { log } from './log.js';

// Notices which close relatives of a requested artist the library is missing, logs them as a
// shopping list, and (LIDARR_MODE=add) adds the closest one to Lidarr with a single album.
export class Librarian {
  constructor({ cfg, dataDir, navidrome, similar, lidarr }) {
    this.cfg = cfg; // { mode, peersPerRequest, maxPerDay, albumPick, peerLimit }
    this.nd = navidrome;
    this.sim = similar;
    this.lidarr = lidarr;
    this.file = join(dataDir, 'lidarr.json');
    this.gapsFile = join(dataDir, 'library-gaps.jsonl');
    try {
      this.state = JSON.parse(readFileSync(this.file, 'utf8'));
    } catch {
      this.state = { attempted: {}, adds: [] };
    }
    this.busy = new Set();
  }

  save() {
    writeFileSync(this.file, JSON.stringify(this.state, null, 2));
  }

  // Deezer peers of `artist` that are neither in Navidrome nor already tracked by Lidarr, closest first.
  async missingPeers(artist) {
    const peers = await this.sim.similarArtists(artist, this.cfg.peerLimit, { withListenBrainz: false });
    const known = this.lidarr.configured ? await this.lidarr.known().catch(() => null) : null;
    const missing = [];
    for (const p of peers) {
      if (known?.names.has(norm(p.name))) continue;
      if (await this.nd.findArtist(p.name).catch(() => null)) continue;
      missing.push(p);
    }
    return missing;
  }

  // What would happen for this artist, with no side effects (for /debug/gaps).
  async preview(artist) {
    const missing = await this.missingPeers(artist);
    const next = missing.filter((p) => !this.state.attempted[norm(p.name)]).slice(0, this.cfg.peersPerRequest);
    return { mode: this.cfg.mode, addsToday: this.addsToday(), maxPerDay: this.cfg.maxPerDay, missing: missing.map((p) => p.name), wouldAdd: next.map((p) => p.name) };
  }

  addsToday() {
    const dayAgo = Date.now() - 24 * 3600e3;
    return this.state.adds.filter((a) => a.at > dayAgo).length;
  }

  // Called (not awaited) whenever a request seeds an artist. `wanted` is an artist a listener asked
  // for by name that the library doesn't have — it goes to the front of the list.
  // `origin` is 'operator' for a run started from the web UI, 'listener' for a request from a player.
  async onSeed(artist, { wanted = null, origin = 'listener' } = {}) {
    if (this.cfg.mode === 'off' || !artist || this.busy.has(norm(artist))) return;
    this.busy.add(norm(artist));
    try {
      const missing = await this.missingPeers(artist);
      if (wanted && !missing.some((p) => norm(p.name) === norm(wanted))) {
        const known = this.lidarr.configured ? await this.lidarr.known().catch(() => null) : null;
        if (!known?.names.has(norm(wanted))) missing.unshift({ name: wanted, match: 1, requested: true });
      }
      if (missing.length) {
        appendFileSync(this.gapsFile, JSON.stringify({ t: new Date().toISOString(), seed: artist, missing: missing.map((p) => p.name) }) + '\n');
        log.info('library gaps', { seed: artist, missing: missing.slice(0, 8).map((p) => p.name) });
      }
      if (this.cfg.mode !== 'add' || !this.lidarr.configured) return;
      // LIDARR_ADD_FROM=operator: listener requests log their gaps (above) but never add.
      if (this.cfg.addFrom === 'operator' && origin !== 'operator') {
        if (missing.length) log.info('lidarr add skipped: listener request', { seed: artist, addFrom: 'operator' });
        return;
      }

      let added = 0;
      for (const p of missing) {
        if (added >= this.cfg.peersPerRequest) break;
        if (this.addsToday() >= this.cfg.maxPerDay) {
          log.info('lidarr daily limit reached; not adding', { max: this.cfg.maxPerDay });
          break;
        }
        const key = norm(p.name);
        if (this.state.attempted[key]) continue;
        this.state.attempted[key] = { at: Date.now(), name: p.name, for: artist, requested: Boolean(p.requested), result: 'pending' };
        this.save();
        const result = await this.addOne(p.name).catch((e) => ({ result: 'error', err: e.message }));
        this.state.attempted[key] = { ...this.state.attempted[key], ...result };
        // An artist added without an album yet is still an add: it uses this request's slot and the
        // day's quota (the album retry fills it in later without counting again).
        if (result.result === 'added' || result.result === 'added-no-album') {
          added += 1;
          this.state.adds.push({ at: Date.now(), artist: p.name, album: result.album || null, for: artist, requested: Boolean(p.requested) });
        }
        this.save();
        log.info('lidarr', { artist: p.name, for: artist, ...result });
      }
    } catch (e) {
      log.warn('librarian failed', { artist, err: e.message });
    } finally {
      this.busy.delete(norm(artist));
    }
  }

  // Lidarr can take a while to load a new artist's albums. Retry the album pick for a day.
  async retryAlbums() {
    if (this.cfg.mode !== 'add' || !this.lidarr.configured) return;
    await this.checkMonitored();
    const now = Date.now();
    for (const [key, a] of Object.entries(this.state.attempted)) {
      if (a.result !== 'added-no-album' || !a.artistId || now - a.at > 24 * 3600e3) continue;
      if (a.lastTry && now - a.lastTry < 10 * 60e3) continue;
      a.lastTry = now;
      try {
        const albums = await this.lidarr.api('GET', `/album?artistId=${a.artistId}`);
        const popularTitles = this.cfg.albumPick === 'popular' ? await this.sim.topAlbumTitles(a.name) : [];
        const album = chooseAlbum(albums, { pick: this.cfg.albumPick, popularTitles });
        if (album) {
          await this.lidarr.monitorAndSearch(album.id, a.artistId);
          Object.assign(a, { result: 'added', album: album.title });
          // Fill in the album on the add already counted for this artist (don't count it twice).
          const prior = [...this.state.adds].reverse().find((x) => norm(x.artist) === norm(a.name) && !x.album);
          if (prior) prior.album = album.title;
          else this.state.adds.push({ at: a.at, artist: a.name, album: album.title, for: a.for, requested: a.requested });
          log.info('lidarr', { artist: a.name, result: 'added', album: album.title, retry: true });
        }
      } catch (e) {
        log.warn('lidarr album retry failed', { artist: a.name, err: e.message });
      }
      this.state.attempted[key] = a;
      this.save();
    }
  }

  // Our adds stay monitored: re-checked every cycle for a week, until one check at least
  // 30 minutes after the add finds the artist still monitored.
  async checkMonitored() {
    const now = Date.now();
    for (const [key, a] of Object.entries(this.state.attempted)) {
      if (a.result !== 'added' || !a.artistId || a.verified || now - a.at > 7 * 24 * 3600e3) continue;
      try {
        const r = await this.lidarr.ensureMonitored(a.artistId, a.album);
        // Routine: Lidarr's own refresh of a new artist saves over our "monitored" flag within a
        // minute or so. Info, not a warning; it's only worth a warning if it keeps happening.
        if (r.changed) {
          a.remonitored = (a.remonitored || 0) + 1;
          (a.remonitored > 2 ? log.warn : log.info)('lidarr: monitored again after its refresh', { artist: a.name, album: a.album, searched: r.searched, times: a.remonitored });
        }
        else if (now - a.at > 30 * 60e3) a.verified = true;
      } catch (e) {
        log.warn('lidarr monitor check failed', { artist: a.name, err: e.message });
        continue;
      }
      this.state.attempted[key] = a;
      this.save();
    }
  }

  async addOne(name) {
    const found = await this.lidarr.lookup(name);
    if (!found) return { result: 'not-found' };
    if (this.cfg.albumPick === 'newest') {
      // One step: Lidarr monitors and searches its latest album itself. We only read back which one.
      const artist = await this.lidarr.addArtist(found, { latest: true });
      const albums = await this.lidarr.waitForAlbums(artist.id);
      const album = albums.find((a) => a.monitored) || chooseAlbum(albums, { pick: 'newest' });
      return album ? { result: 'added', artistId: artist.id, album: album.title } : { result: 'added-no-album', artistId: artist.id };
    }
    const artist = await this.lidarr.addArtist(found);
    const albums = await this.lidarr.waitForAlbums(artist.id);
    const popularTitles = this.cfg.albumPick === 'popular' ? await this.sim.topAlbumTitles(name) : [];
    const album = chooseAlbum(albums, { pick: this.cfg.albumPick, popularTitles });
    if (!album) return { result: 'added-no-album', artistId: artist.id };
    await this.lidarr.monitorAndSearch(album.id, artist.id);
    return { result: 'added', artistId: artist.id, album: album.title };
  }
}
