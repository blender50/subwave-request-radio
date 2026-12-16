import { readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { chooseAlbum } from './lidarr.js';
import { norm } from './navidrome.js';
import { log } from './log.js';

// Notices which close relatives of a requested artist the library is missing, logs them as a
// shopping list, and (LIDARR_MODE=add) adds the closest one to Lidarr with a single album.
// Closest missing relatives kept as suggestions per request.
const SUGGEST_PER_REQUEST = 3;

export class Librarian {
  constructor({ cfg, dataDir, navidrome, similar, lidarr }) {
    this.cfg = cfg; // { mode, missingAction, relativesAction, addFrom, peersPerRequest, maxPerDay, albumPick, peerLimit }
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
    const owned = await this.nd.findArtist(artist).then((a) => a && norm(a.name) === norm(artist)).catch(() => false);
    const action = owned ? this.cfg.relativesAction || 'add' : this.cfg.missingAction || 'add';
    const next = missing.filter((p) => !this.tried(norm(p.name)) && !this.state.dismissed?.[norm(p.name)]).slice(0, this.cfg.peersPerRequest);
    return { mode: this.cfg.mode, action, owned, addsToday: this.addsToday(), maxPerDay: this.cfg.maxPerDay, missing: missing.map((p) => p.name), wouldAdd: next.map((p) => p.name) };
  }

  // Automatic adds in the last 24 hours (adds from the Suggestions list don't count).
  addsToday() {
    const dayAgo = Date.now() - 24 * 3600e3;
    return this.state.adds.filter((a) => a.at > dayAgo && !a.manual && !a.cleared).length;
  }

  // Called (not awaited) whenever a request seeds an artist. `wanted` is an artist a listener asked
  // for by name that the library doesn't have — it goes to the front of the list.
  // `origin` is 'operator' for a run started from the web UI, 'listener' for a request from a player.
  //
  // Two cases, each with its own setting (LIDARR_MODE=add is still the master switch for adding):
  //   - the requested artist is missing (missingAction): add it, then its closest missing relatives
  //     up to peersPerRequest — or suggest them;
  //   - the requested artist is already in the library (relativesAction): add its closest missing
  //     relatives (the old behaviour), suggest them for review, or do nothing.
  // Whatever isn't added (the setting, the daily cap, LIDARR_ADD_FROM=operator) becomes a suggestion.
  async onSeed(artist, { wanted = null, origin = 'listener' } = {}) {
    if (this.cfg.mode === 'off' || !artist || this.busy.has(norm(artist))) return;
    this.busy.add(norm(artist));
    try {
      const missing = await this.missingPeers(artist);
      // `wanted` means the station can't play the requested artist (not in Navidrome). If Lidarr already
      // has them (added by hand, still downloading), they aren't added again, but the request still
      // counts as a missing artist, and they take one of the request's slots.
      let onOrder = false;
      if (wanted && !missing.some((p) => norm(p.name) === norm(wanted))) {
        const known = this.lidarr.configured ? await this.lidarr.known().catch(() => null) : null;
        if (known?.names.has(norm(wanted))) onOrder = true;
        else missing.unshift({ name: wanted, match: 1, requested: true });
      }
      if (missing.length) {
        appendFileSync(this.gapsFile, JSON.stringify({ t: new Date().toISOString(), seed: artist, missing: missing.map((p) => p.name) }) + '\n');
        log.info('library gaps', { seed: artist, missing: missing.slice(0, 8).map((p) => p.name) });
      }
      // Dismissed artists are never added or suggested automatically, a listener's request included.
      // The operator asking for one by name (Start run) is a deliberate choice: it lifts the dismissal.
      if (wanted && origin === 'operator' && this.state.dismissed?.[norm(wanted)]) this.restore(wanted, 'asked for from the web UI');
      const fresh = missing.filter((p) => !this.tried(norm(p.name)) && !this.state.dismissed?.[norm(p.name)]);
      if (!fresh.length) return;

      const requestedMissing = onOrder || fresh.some((p) => p.requested);
      const slots = Math.max(0, this.cfg.peersPerRequest - (onOrder ? 1 : 0));
      const action = requestedMissing ? this.cfg.missingAction || 'add' : this.cfg.relativesAction || 'add';
      if (action === 'off') return;
      // The suggestion list holds the requested artist and a few of the closest relatives.
      const shortlist = fresh.slice(0, Math.max(this.cfg.peersPerRequest, SUGGEST_PER_REQUEST));
      const why = { for: wanted || artist, requested: requestedMissing, origin };

      const canAdd = action === 'add' && this.cfg.mode === 'add' && this.lidarr.configured;
      if (!canAdd) return this.suggest(shortlist, why);
      // LIDARR_ADD_FROM=operator: listener requests suggest (and log their gaps) but never add.
      if (this.cfg.addFrom === 'operator' && origin !== 'operator') {
        log.info('lidarr add skipped: listener request', { seed: artist, addFrom: 'operator' });
        return this.suggest(shortlist, why);
      }

      let added = 0;
      for (const p of fresh) {
        if (added >= slots) break;
        if (this.addsToday() >= this.cfg.maxPerDay) {
          log.info('lidarr daily limit reached; not adding', { max: this.cfg.maxPerDay });
          break;
        }
        const r = await this.addAndRecord(p.name, { for: artist, requested: Boolean(p.requested) });
        if (r.result === 'added' || r.result === 'added-no-album') added += 1;
      }
      // The closest ones not added (no slot left, or the daily limit) become suggestions, so they
      // aren't lost.
      const rest = fresh.filter((p) => !this.tried(norm(p.name))).slice(0, SUGGEST_PER_REQUEST);
      if (rest.length) this.suggest(rest, why);
    } catch (e) {
      log.warn('librarian failed', { artist, err: e.message });
    } finally {
      this.busy.delete(norm(artist));
    }
  }

  // One add, recorded in attempted (never tried twice) and adds (the daily cap counts the automatic
  // ones; `manual` adds, from the Suggestions list, don't count).
  // Tried before, and not just failed (a failed add, e.g. a Lidarr timeout, can be tried again).
  tried(key) {
    const a = this.state.attempted[key];
    return Boolean(a) && a.result !== 'error';
  }

  async addAndRecord(name, { for: forArtist = null, requested = false, manual = false, picks = null, retry = false } = {}) {
    const key = norm(name);
    this.state.attempted[key] = { at: Date.now(), name, for: forArtist, requested, manual, result: 'pending' };
    this.save();
    const result = await this.addOne(name, { picks }).catch((e) => ({ result: 'error', err: e.message }));
    this.state.attempted[key] = { ...this.state.attempted[key], ...result };
    // An artist added without an album yet is still an add: it uses this request's slot and the
    // day's quota (the album retry fills it in later without counting again).
    if (result.result === 'added' || result.result === 'added-no-album') {
      this.state.adds.push({ at: Date.now(), artist: name, album: result.album || null, for: forArtist, requested, ...(manual ? { manual: true } : {}) });
      if (this.state.suggestions) delete this.state.suggestions[key];
    }
    this.save();
    log.info('lidarr', { artist: name, for: forArtist, ...(manual ? { manual: true } : {}), ...(retry ? { retry: true } : {}), ...result });
    // Lidarr didn't answer (a timeout, say): try once more in a couple of minutes. Still failing,
    // it goes on the Suggestions list to add by hand, and a later request can try again.
    if (result.result === 'error' && !manual) {
      if (!retry) {
        setTimeout(() => this.addAndRecord(name, { for: forArtist, requested, picks, retry: true }).catch(() => {}), this.retryDelayMs ?? 120e3).unref?.();
      } else {
        delete this.state.attempted[key];
        this.suggest([{ name, requested }], { for: forArtist || name });
      }
    }
    return result;
  }

  // ---------- suggestions: artists to review and add (or dismiss) by hand ----------

  suggest(list, why) {
    const s = (this.state.suggestions ||= {});
    const now = Date.now();
    for (const p of list) {
      const key = norm(p.name);
      if (this.tried(key) || this.state.dismissed?.[key]) continue;
      const e = (s[key] ||= { name: p.name, firstAt: now, count: 0, requested: false, reasons: [] });
      e.count += 1;
      e.lastAt = now;
      e.requested ||= Boolean(p.requested);
      e.reasons = [{ for: why.for, requested: Boolean(p.requested), at: now }, ...e.reasons.filter((r) => norm(r.for) !== norm(why.for))].slice(0, 5);
    }
    this.save();
    log.info('lidarr suggestions', { for: why.for, suggested: list.map((p) => p.name) });
  }

  // The album for each pick, without repeats (popular and newest are often the same record).
  async chooseAlbums(name, albums, picks) {
    const popularTitles = picks.includes('popular') ? await this.sim.topAlbumTitles(name).catch(() => []) : [];
    const out = [];
    for (const pick of picks) {
      const a = chooseAlbum(albums, { pick, popularTitles });
      if (a && !out.some((x) => x.id === a.id)) out.push(a);
    }
    return out;
  }

  // Is this artist in Lidarr already (perhaps still downloading)?
  async inLidarr(name) {
    if (!this.lidarr.configured || !name) return false;
    const known = await this.lidarr.known().catch(() => null);
    return Boolean(known?.names.has(norm(name)));
  }

  // Most-suggested first (an artist that keeps coming up around different requests), then newest.
  // Anything Lidarr has since picked up (added by hand, or another way) drops off the list.
  async suggestions() {
    const known = this.lidarr.configured ? await this.lidarr.known().catch(() => null) : null;
    return Object.entries(this.state.suggestions || {})
      .filter(([key]) => !known?.names.has(key) && !this.tried(key) && !this.state.dismissed?.[key])
      .map(([key, e]) => ({ key, ...e }))
      .sort((a, b) => b.count - a.count || b.lastAt - a.lastAt);
  }

  async addSuggested(name, { picks = null } = {}) {
    if (!this.lidarr.configured) throw Object.assign(new Error('Lidarr isn’t set up (LIDARR_URL and LIDARR_API_KEY)'), { status: 400 });
    const key = norm(name);
    const e = this.state.suggestions?.[key];
    if (!e) throw Object.assign(new Error(`${name} isn’t on the suggestion list`), { status: 404 });
    const ok = (picks || []).filter((x) => x === 'popular' || x === 'newest');
    if (picks && !ok.length) throw Object.assign(new Error('Tick Popular, Newest or both'), { status: 400 });
    return this.addAndRecord(e.name, { for: e.reasons?.[0]?.for || null, requested: e.requested, manual: true, picks: ok.length ? ok : null });
  }

  dismissedList() {
    return Object.values(this.state.dismissed || {}).sort((a, b) => b.at - a.at);
  }

  restore(name, why = 'restored') {
    const key = norm(name);
    if (!this.state.dismissed?.[key]) return false;
    delete this.state.dismissed[key];
    this.save();
    log.info('lidarr suggestion restored', { artist: name, why });
    return true;
  }

  // Zero the 24-hour count: the adds in the window stay in the history, marked as no longer counting.
  resetQuota() {
    const dayAgo = Date.now() - 24 * 3600e3;
    let n = 0;
    for (const a of this.state.adds) if (a.at > dayAgo && !a.manual && !a.cleared) ((a.cleared = Date.now()), (n += 1));
    this.save();
    log.info('lidarr daily count reset', { cleared: n });
    return n;
  }

  dismiss(name) {
    const key = norm(name);
    (this.state.dismissed ||= {})[key] = { at: Date.now(), name };
    if (this.state.suggestions) delete this.state.suggestions[key];
    this.save();
    log.info('lidarr suggestion dismissed', { artist: name });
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
        const chosen = await this.chooseAlbums(a.name, albums, a.picks?.length ? a.picks : [this.cfg.albumPick]);
        if (chosen.length) {
          for (const al of chosen) await this.lidarr.monitorAndSearch(al.id, a.artistId);
          const album = { title: chosen.map((x) => x.title).join(' + ') };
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
          (a.remonitored > 2 ? log.warn : log.info)('lidarr: monitored again after its refresh', { artist: a.name, album: a.album, searched: r.searched, ...(r.reason ? { reason: r.reason } : {}), times: a.remonitored });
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

  // `picks`: which albums to get, 'popular' and/or 'newest' (the Suggestions list's checkboxes).
  // Without it, LIDARR_ALBUM_PICK decides, as for automatic adds.
  async addOne(name, { picks = null } = {}) {
    const found = await this.lidarr.lookup(name);
    if (!found) return { result: 'not-found' };
    if (picks?.length) {
      const artist = await this.lidarr.addArtist(found);
      const albums = await this.lidarr.waitForAlbums(artist.id);
      const chosen = await this.chooseAlbums(name, albums, picks);
      if (!chosen.length) return { result: 'added-no-album', artistId: artist.id, picks };
      for (const a of chosen) await this.lidarr.monitorAndSearch(a.id, artist.id);
      return { result: 'added', artistId: artist.id, album: chosen.map((a) => a.title).join(' + '), picks };
    }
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
