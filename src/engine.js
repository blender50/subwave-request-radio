import { randomUUID } from 'node:crypto';
import { parseIntent } from './intent.js';
import { showMatches } from './subwave.js';
import { norm, sameArtist, editDistance, leadArtist, songKey } from './navidrome.js';
import { albumDir } from './picker.js';
import { log } from './log.js';
import { isChristmas } from './seasonal.js';

// Relatives we must own before a request for a missing artist becomes a set in their vein.
const MISSING_RUN_MIN_RELATIVES = 3;

const MAX_PLAYED = 500;

export class Engine {
  constructor({ cfg, store, subwave, navidrome, similar, picker, librarian = null, countries = null }) {
    this.cfg = cfg;
    this.store = store;
    this.sw = subwave;
    this.nd = navidrome;
    this.sim = similar;
    this.picker = picker;
    this.librarian = librarian;
    this.countries = countries;
    this.chain = Promise.resolve(); // serialise all work: webhooks and polls never race
  }

  get st() {
    return this.store.state;
  }

  // Like run(), but the caller also sees the error (for UI actions that report back).
  runReporting(label, fn) {
    const p = this.chain.then(fn);
    this.chain = p.catch((e) => log.error(`${label} failed`, { err: e.message }));
    return p;
  }

  run(label, fn) {
    this.chain = this.chain.then(fn).catch((e) => log.error(`${label} failed`, { err: e.message, stack: e.stack }));
    return this.chain;
  }

  // ---------- inbound events ----------

  onWebhook(e) {
    switch (e?.event) {
      case 'request.received':
        return this.run('request', () => this.handleRequest(e));
      case 'track.play':
        return this.run('track.play', () => this.handleTrackPlay(e));
      case 'test':
        log.info('webhook test received');
        return;
      default:
        log.debug('ignored event', { event: e?.event });
    }
  }

  poll() {
    return this.run('poll', () => this.tick('poll'));
  }

  // ---------- web UI controls (all go through the same serial chain as webhooks) ----------

  // "more" | "less" | "just" | "like-this" | "closer" | "looser"
  uiSteer(adjust) {
    return this.runReporting('ui steer', async () => {
      if (!this.st.showActive) throw Object.assign(new Error('Request Radio isn’t on air'), { status: 409 });
      if (!this.st.seed && adjust !== 'like-this') throw Object.assign(new Error('Nothing to steer yet — start a run first'), { status: 409 });
      this.applyAdjust(adjust, null);
      this.store.save();
      await this.tick('ui');
    });
  }

  // Start a run from an artist or song, as if a listener had asked (but without the booth).
  uiSeed(text) {
    return this.onWebhook({ event: 'request.received', simulated: true, origin: 'ui', requestedBy: this.cfg.operatorName || null, text });
  }

  // Drop the current run and our queued picks; the station's own picker takes over until the next request.
  uiClear() {
    return this.runReporting('ui clear', async () => {
      await this.clearOurPicks('cleared from the web UI');
      this.st.seed = null;
      this.st.share = null;
      this.st.topN = null;
      this.st.picks = { total: 0, seed: 0 };
      this.st.heldAnnouncement = null;
      this.store.save();
      log.info('run cleared', { by: 'web UI' });
    });
  }

  // ---------- show gating ----------

  async refreshShow() {
    const np = await this.sw.nowPlaying();
    const active = showMatches(np.activeShow, this.cfg.show);
    if (active !== this.st.showActive) {
      log.info(active ? 'show started' : 'show ended', { show: np.activeShow });
      // Hand over cleanly: picks of ours that haven't started would otherwise spill into the next show.
      if (!active && this.cfg.timing.clearOnShowEnd !== false) await this.clearOurPicks('show ended');
      this.store.reset();
      this.closeRuns(); // the show's last run ended with it
      this.picker.clearCache();
      this.st.showActive = active;
      this.store.save();
      this.store.record(active ? 'show.start' : 'show.end', { show: np.activeShow });
    }
    return np;
  }

  // ---------- requests ----------

  async handleRequest(e) {
    await this.refreshShow();
    if (!this.st.showActive) return;
    const text = String(e.text || '').trim();
    const who = e.requestedBy || null;
    if (!text) return;

    this.st.sinceRequest = 0;
    this.st.quietAsks = 0;
    const context = this.st.seed ? this.label() : null;
    const intent = await parseIntent(text, this.cfg.llm, context);
    const studio = e.origin === 'ui';
    log.info('request', { who, text, intent, ...(studio ? { origin: 'ui' } : {}) });

    // A pending entry lets us recognise (and not reseed from) whatever the booth queues for this request.
    // awaitBooth: the booth's own track for this request must reach the queue before we queue anything,
    // so the listener hears what they asked for before any of our picks.
    // viaBooth: a request SUB/WAVE's booth answers with a track of its own. Runs started from the web
    // UI and test requests don't go through the booth, so no booth track is ever theirs.
    const pending = { requestedBy: who, text, intent, at: Date.now(), state: 'open', awaitBooth: !e.simulated, viaBooth: !e.simulated };
    // Test requests (/simulate-request) never touch Lidarr; real ones and runs started from the UI do,
    // with or without a requester name.
    pending.test = Boolean(e.simulated && e.origin !== 'ui');
    pending.studio = studio;
    this.st.pending = [...this.st.pending.filter((p) => Date.now() - p.at < 10 * 60e3), pending];

    if (intent.kind === 'steer') {
      pending.state = 'steer';
      pending.awaitBooth = false; // nothing of ours to put behind
      this.applyAdjust(intent.adjust, who);
    } else if (intent.kind === 'unknown') {
      pending.state = 'booth'; // mood/genre asks: let the booth handle it, seed unchanged
    } else {
      const hit = await this.resolve(intent);
      if (!hit && (intent.kind === 'country' || intent.kind === 'genre')) {
        // Nothing from there in the library (or the country map isn't built yet): say so, keep the run.
        pending.state = 'booth';
        const what = intent.kind === 'country' ? intent.countryName : intent.style ? `Christmas ${intent.style}` : 'Christmas';
        this.announce(`I looked, but there's not enough ${what} in the stacks for a run. Send me an artist instead and I'll build around it.`);
      } else if (hit) {
        pending.state = 'hit';
        pending.answer = { mode: hit.mode, id: hit.trackId || null, title: hit.title || null, artist: hit.artist || null };
        // A run started from the web UI changes direction now, as a DJ would: our picks from the old
        // run that haven't started make way, so the new run's first track plays after the current
        // song, and "we're on X radio" waits until X is actually on air.
        const fromUi = e.origin === 'ui';
        if (fromUi && this.cfg.timing.promoteRequests !== false) {
          await this.clearOurPicks('new run from the web UI', { keepAnswers: true });
          await this.dropStationPicks('new run from the web UI');
        }
        this.setSeed(hit, who, intent.adjust, { holdUntilAirs: !e.simulated || fromUi, test: pending.test, studio: fromUi });
        // The booth queues its own track for a real request: count it as the opening seed play,
        // so our first pick isn't the same artist (or the same song) back to back.
        if (!e.simulated) {
          if (hit.mode === 'artist') this.st.picks = { total: 1, seed: 1 };
          else if (hit.mode === 'song') this.st.seed.alreadyQueued = true;
        }
      } else {
        pending.wanted = intent.artist || intent.name || intent.title;
        // The listener's spelling ("eminem") → the artist's own ("Eminem"), for the DJ, Lidarr and
        // the Suggestions list. Looked up while the booth works; a different name is left alone.
        const spelled = intent.kind === 'artist' || intent.kind === 'name' ? this.properSpelling(pending) : Promise.resolve();
        if (pending.viaBooth) {
          pending.state = 'miss-waiting'; // give the booth REQUEST_MATCH_TIMEOUT_S to find a stand-in
        } else {
          // A run from the web UI (or a test request) never reaches the booth: no stand-in is coming,
          // so go straight to the nearest thing we own instead of waiting it out.
          pending.state = 'fallback';
          this.run('fallback', async () => (await spelled, this.fallbackMiss(pending)));
        }
      }
    }
    this.store.record('request', { who, text, intent, outcome: pending.state, seed: this.st.seed, ...(studio ? { origin: 'ui' } : {}) });
    this.store.save();
    await this.tick('request');
  }

  // Library lookup for what the listener asked for.
  async resolve(intent) {
    if (intent.kind === 'country') {
      // A band named after a country (America, Japan) is what they meant if it's in the library.
      if (intent.word && !intent.style) {
        const a = await this.nd.findArtist(intent.word).catch(() => null);
        if (a && norm(a.name) === norm(intent.word)) return { mode: 'artist', artist: a.name, artistId: a.id };
      }
      const artists = this.countries?.artistsIn(intent.country) || [];
      if (!artists.length) return null;
      const christmas = /^(christmas|xmas|holiday|carols)$/.test(intent.style || '');
      return { mode: 'country', country: intent.country, countryName: intent.countryName, style: christmas ? 'Christmas' : intent.style || null, christmas, artist: null };
    }
    if (intent.kind === 'genre') {
      const g = await this.picker.matchGenre(intent.genre, intent.style).catch(() => null);
      return g ? { mode: 'genre', genre: g.genre, genres: g.genres, christmas: g.christmas, ...(g.style ? { style: g.style, mix: !!g.mix } : {}), artist: null } : null;
    }
    if (intent.kind === 'artist' || (intent.kind === 'name' && intent.adjust)) {
      const a = await this.nd.findArtist(intent.artist || intent.name);
      if (a) return { mode: 'artist', artist: a.name, artistId: a.id };
      if (intent.kind === 'artist') return null;
    }
    if (intent.kind === 'name') {
      // An artist by that exact name first, then a library genre ("some jazz", "blues radio"), then a
      // near-miss artist name, then a song.
      const a = await this.nd.findArtist(intent.name);
      if (a && norm(a.name) === norm(intent.name)) return { mode: 'artist', artist: a.name, artistId: a.id };
      const g = await this.picker.matchGenre?.(intent.name).catch(() => null);
      if (g) return { mode: 'genre', genre: g.genre, genres: g.genres, christmas: g.christmas, artist: null };
      if (a) return { mode: 'artist', artist: a.name, artistId: a.id };
      // Not an artist we own. WWARDJD: "play Frank Sinatra" means him, not CAKE's song called
      // "Frank Sinatra". Asked as an artist ("some…", "music by…", "… radio"), or a well-known
      // artist by exactly that name: a miss for the artist (relatives, Lidarr), never a title match.
      // "the song Frank Sinatra" still finds the song.
      if (intent.artistOnly) return null;
      if (!intent.songOnly && (await this.knownArtist(intent.name))) {
        intent.artistLike = true;
        log.info('a well-known artist, not a title', { name: intent.name });
        return null;
      }
      const s = await this.nd.findSong(intent.name);
      if (s) return { mode: 'song', artist: s.artist, artistId: s.artistId, trackId: s.id, title: s.title, christmas: isChristmas(s) };
      return null;
    }
    if (intent.kind === 'song') {
      const s = await this.nd.findSong(intent.title, intent.artist);
      // A Christmas song asked for by name brings its Christmas neighbours with it, in any month.
      if (s) return { mode: 'song', artist: s.artist, artistId: s.artistId, trackId: s.id, title: s.title, christmas: isChristmas(s) };
    }
    return null;
  }

  setSeed(seed, who, adjust, { announce = true, standInFor = null, holdUntilAirs = false, placeholder = null, test = false, studio = false, describes = false, onOrder = false, awaitArtist = false, arrived = false } = {}) {
    const sh = this.cfg.shaping;
    this.st.seed = { ...seed, requestedBy: who, at: Date.now(), sid: randomUUID() };
    // Built on a stand-in for an artist we don't have: if Lidarr's download lands mid-run, play
    // the one they asked for (the picker checks every ARRIVAL_CHECK_MINUTES).
    if (awaitArtist && standInFor && !describes && !seed.missing && !test) this.st.seed.awaiting = { artist: standInFor, who: studio ? null : who };
    // WWARDJD: the run is built on a stand-in, but it was a request for someone else. Lean the
    // picks toward the artist they asked for (their relatives, their sound), not the stand-in's.
    if (awaitArtist && standInFor && !describes && !seed.missing) this.st.seed.leanTo = standInFor;
    this.st.share = seed.mode === 'artist' ? (adjust === 'just' ? 1 : adjust === 'more' ? step(sh.shareSteps, sh.defaultShare, +1) : adjust === 'less' ? step(sh.shareSteps, sh.defaultShare, -1) : sh.defaultShare) : null;
    this.st.topN = seed.mode === 'song' ? sh.songTopN : null;
    this.st.sinceSeed = 0;
    this.st.picks = { total: 0, seed: 0 }; // what WE have picked for this seed (drives the share)
    if (announce) this.st.fillDirs = {}; // a new run (not "more like this") starts with every album open
    this.picker.clearCache();
    log.info('seed', { seed: this.st.seed, share: this.st.share });
    this.startRun({ who: studio ? null : who, carryOn: !announce });
    // Off the critical path: note (and maybe fetch) close relatives the library is missing.
    // For a missing artist, look for gaps around *that* artist, not the stand-in.
    if (this.librarian && !test && !arrived && (seed.mode === 'artist' || seed.mode === 'song')) this.librarian.onSeed((!describes && standInFor) || seed.artist, { wanted: (!describes && standInFor) || null, origin: studio ? 'operator' : 'listener' }).catch(() => {});
    if (!announce) return;
    const name = seed.mode === 'artist' ? seed.artist : seed.mode === 'country' ? `${seed.countryName}${seed.style ? ` ${seed.style}` : ''} music` : seed.mode === 'genre' ? `${seed.genre} music` : `"${seed.title}" by ${seed.artist}`;
    // A run started from the web UI is a studio pick: credit it as one, never as a listener's request.
    const credit = who && !studio ? ` Thanks for the request, ${who}.` : '';
    const lead = who && studio ? `${who} in the studio picked ${name}. ` : '';
    // A run for an artist we don't have yet ("missing"): a set in their vein, from relatives we own.
    const vein = (ordered, opener) =>
      `${ordered ? `${seed.artist} is on order and not in the stacks yet` : `No ${seed.artist} on the shelves yet`}, so ${opener ? `here's a little ${opener} to start ` : `here's `}a set in that vein.${credit}`;
    let text;
    if (seed.missing) text = vein(onOrder, null);
    else if (standInFor && onOrder) text = `${standInFor} is on order and not in the stacks yet, so let's roll with ${name} for now.${credit}`;
    else if (standInFor) text = `Hey, I can't find ${standInFor} in the stacks, but maybe we can roll with ${name}.${credit}`;
    else if (this.st.share === 1) text = `${lead}You got it: all ${seed.artist} for a while.${credit}`;
    else text = `${lead}We're on ${this.label()} now.${credit} Keep the requests coming.`;

    if (!holdUntilAirs) return this.announce(text);
    // WWARDJD: don't announce "we're on X radio" over the track before X. The booth's request
    // track can only join the queue behind what's already lined up, so wait until it actually airs.
    this.st.heldAnnouncement = {
      text,
      upNext: placeholder ? `Got your request${who ? `, ${who}` : ''}. Coming right up.` : seed.missing ? `A set in the vein of ${seed.artist} is coming up next.` : `${name} is coming up next.${who && !studio ? ` That one's for ${who}.` : ''}`,
      // The booth is playing a different artist for the request than the one we're building on.
      placeholder: placeholder
        ? { from: placeholder, text: seed.missing ? vein(onOrder, placeholder) : `I can't find ${standInFor} in the stacks, so here's a little ${placeholder} while I line up ${someOf(seed.artist)}.${credit}` }
        : null,
      missing: Boolean(seed.missing),
      who: studio ? null : who, // a studio pick has no booth track to match by requester
      // "Can't find" lines are checked again when they air: the librarian may have added the artist
      // to Lidarr since (it runs alongside), and then it's on order.
      onOrder: standInFor && !onOrder
        ? {
            name: standInFor,
            text: seed.missing ? vein(true, null) : `${standInFor} is on order and not in the stacks yet, so let's roll with ${name} for now.${credit}`,
            placeholder: placeholder ? (seed.missing ? vein(true, placeholder) : `${standInFor} is on order and not in the stacks yet, so here's a little ${placeholder} while I line up ${someOf(seed.artist)}.${credit}`) : null,
          }
        : null,
      mode: seed.mode,
      artist: seed.artist,
      country: seed.country || null,
      trackId: seed.trackId || null,
      waited: 0,
    };
  }

  // Called on each track start while an announcement is held for the requested track.
  async releaseHeld(e) {
    const h = this.st.heldAnnouncement;
    if (!h) return;
    const onOrder = async () => Boolean(h.onOrder && (await this.librarian?.inLidarr(h.onOrder.name).catch(() => false)));
    const isIt =
      (e.source === 'request' && h.who && sameRequester(e.requestedBy, h.who)) ||
      (h.mode === 'artist' && norm(e.artist) === norm(h.artist)) ||
      (h.mode === 'song' && e.sourceTrackId && e.sourceTrackId === h.trackId) ||
      // Country runs: our first pick airing (or anything from that country the booth played).
      (h.mode === 'country' && ((e.sourceTrackId && this.st.queuedByUs.some((q) => q.id === e.sourceTrackId)) || this.countries?.countryOf(e.artist) === h.country)) ||
      ((h.mode === 'genre' || h.missing) && e.sourceTrackId && this.st.queuedByUs.some((q) => q.id === e.sourceTrackId));
    if (isIt) {
      const viaPlaceholder = h.placeholder && norm(e.artist) === norm(h.placeholder.from);
      const ordered = await onOrder();
      this.announce(viaPlaceholder ? (ordered && h.onOrder.placeholder) || h.placeholder.text : ordered ? h.onOrder.text : h.text);
      this.st.heldAnnouncement = null;
      return;
    }
    h.waited += 1;
    if (h.waited === 1) this.announce(h.upNext);
    if (h.waited >= 3) {
      // Something went sideways (booth dropped it?) — say it anyway rather than never.
      this.announce((await onOrder()) ? h.onOrder.text : h.text);
      this.st.heldAnnouncement = null;
    }
  }

  applyAdjust(adjust, who) {
    const st = this.st;
    const sh = this.cfg.shaping;
    if (!st.seed) {
      log.info('steer with no seed; ignored', { adjust });
      return;
    }
    st.seed.touched = Date.now(); // steering keeps the run going as a request would
    if (adjust === 'like-this') {
      // Reseed from whatever is on air now; handled in tick once we know the current track.
      st.reseedFromCurrent = who || true;
      return;
    }
    if (st.seed.mode === 'country' || st.seed.mode === 'genre') {
      // A country or genre run has no single artist to weight; only "more like this" (above) applies.
      log.info('steer ignored for a country run', { adjust });
      return;
    }
    if (st.seed.mode === 'artist') {
      const before = st.share;
      if (adjust === 'just') st.share = 1;
      else if (adjust === 'more' || adjust === 'closer') st.share = step(sh.shareSteps, st.share, +1);
      else if (adjust === 'less' || adjust === 'looser') st.share = step(sh.shareSteps, st.share, -1);
      if (st.share !== before) {
        this.announce(
          st.share === 1
            ? `You got it: nothing but ${st.seed.artist} for a bit.`
            : st.share > before
              ? `More ${st.seed.artist} coming right up.`
              : `Easing off the ${st.seed.artist}, mixing it up a little.`,
        );
      }
    } else {
      const before = st.topN;
      if (adjust === 'closer' || adjust === 'more' || adjust === 'just') st.topN = step(sh.songTopNSteps, st.topN, -1);
      else if (adjust === 'looser' || adjust === 'less') st.topN = step(sh.songTopNSteps, st.topN, +1);
      if (st.topN !== before) {
        this.announce(st.topN < before ? `Keeping it close to that sound.` : `Opening it up a little wider.`);
      }
    }
    this.store.record('steer', { who, adjust, share: st.share, topN: st.topN });
  }

  // ---------- track plays ----------

  async handleTrackPlay(e) {
    await this.refreshShow();
    if (!this.st.showActive) return;
    const st = this.st;
    const id = e.sourceTrackId;
    const mine = id ? st.queuedByUs.find((q) => q.id === id) : null;
    let ours = Boolean(mine);
    // DRY_RUN: nothing we "queue" really airs, so treat each track start as our oldest pick airing.
    if (this.cfg.dryRun && !ours && st.queuedByUs.length) {
      st.queuedByUs.shift();
    }

    if (id) st.playedIds = [id, ...st.playedIds.filter((x) => x !== id)].slice(0, MAX_PLAYED);
    this.noteAired(e, mine);
    if (e.artist) st.recentArtists = [e.artist, ...st.recentArtists].slice(0, 20);
    if (songKey(e.title)) st.recentSongs = [songKey(e.title), ...(st.recentSongs || [])].slice(0, 40);
    if (ours) st.queuedByUs = st.queuedByUs.filter((q) => q.id !== id);

    if (st.seed) {
      // If the requested song itself arrives via the booth, count it as the seed play.
      if (st.seed.mode === 'song' && id === st.seed.trackId) st.seed.alreadyQueued = true;
      st.sinceSeed += 1;
    }
    // Count music only: SUB/WAVE can fire track.play for talk breaks and IDs (no source track), and
    // a repeat of the same track (webhook retry, restart) isn't another quiet track.
    const counts = Boolean(id) && id !== st.lastPlayId;
    if (id) st.lastPlayId = id;
    if (counts) st.sinceRequest = (st.sinceRequest || 0) + 1;

    if (st.reseedFromCurrent && id) {
      const who = st.reseedFromCurrent === true ? null : st.reseedFromCurrent;
      st.reseedFromCurrent = null;
      const s = await this.nd.getSong(id).catch(() => null);
      if (s) {
        this.setSeed({ mode: 'song', artist: s.artist, artistId: s.artistId, trackId: s.id, title: s.title, alreadyQueued: true }, who, null, { announce: false });
        this.announce(`More like this one, coming up.`);
      }
    }

    if (e.source === 'request' && e.requestedBy) {
      for (const p of st.pending) if (sameRequester(p.requestedBy, e.requestedBy)) p.awaitBooth = false;
    }
    await this.releaseHeld(e);
    if (st.arrivalLine && id === st.arrivalLine.id) {
      this.announce(st.arrivalLine.text);
      st.arrivalLine = null;
    }
    if (st.handBackLine && (id === st.handBackLine.afterId || st.seed)) {
      if (!st.seed) this.announce(st.handBackLine.text); // a new request since makes the line moot
      st.handBackLine = null;
    }

    // A real DJ asks for requests when things go quiet, and less as the quiet goes on: after
    // PROMPT_FOR_REQUESTS_EVERY tracks, then twice that, then four times, then not again until a request comes
    // in (a muted player overnight was asked every 25 minutes until morning).
    const every = this.cfg.shaping.promptEvery;
    const asked = st.quietAsks || 0;
    if (counts && every > 0 && !st.heldAnnouncement && asked < 3 && st.sinceRequest === every * 2 ** asked) {
      st.quietAsks = asked + 1;
      log.info('asking for requests', { quietTracks: st.sinceRequest, every, ask: st.quietAsks, ...(st.quietAsks === 3 ? { then: 'quiet until a request' } : {}) });
      this.announce(requestPrompt(st.seed ? this.label() : null, (st.promptCount = (st.promptCount || 0) + 1)));
    }

    // Talk over the top of the new track, like a DJ would — not mid-song.
    await this.flushAnnouncements();
    this.store.save();
    await this.tick('track.play');
  }

  // ---------- the loop ----------

  async tick(why) {
    if (why === 'poll') await this.refreshShow();
    // Read the state only now: a show change resets it, and the old object still says on air.
    const st = this.st;
    this.closeRuns(); // a run that ended (expired, handed back) since
    if (!st.showActive) return;

    let state = await this.sw.state();
    // While a request waits on the booth, read how the booth ended it: a no-match means no stand-in
    // is coming, so there's no point waiting out REQUEST_MATCH_TIMEOUT_S.
    const booth = st.pending.some((p) => p.state === 'miss-waiting') && this.sw.recentRequests
      ? await this.sw.recentRequests().catch((e) => (log.debug('booth request log unavailable', { err: e.message }), null))
      : null;
    this.reconcileMisses(state, booth);
    this.noteBoothTracks(state);
    if (await this.promoteRequests(state)) state = await this.sw.state();

    if (!st.seed) {
      this.store.save();
      return;
    }

    // WWARDJD: one request doesn't steer the show forever. After RUN_MAX_MINUTES without a new
    // request or steer, the run ends: our queued picks play out, the station's picker takes over,
    // and the DJ opens the request line again.
    const maxMin = this.cfg.shaping.runMaxMinutes || 0;
    if (maxMin > 0 && !st.heldAnnouncement && Date.now() - (st.seed.touched || st.seed.at) > maxMin * 60e3) {
      const label = this.label();
      log.info('run ended: no new request', { seed: label, minutes: maxMin });
      this.store.record('seed.expired', { seed: st.seed, minutes: maxMin });
      st.seed = null;
      this.announce(`That's our ${label} stretch. Requests are open: name an artist or a song and I'll build the next run around it.`);
      this.store.save();
      return;
    }

    // Inside a run, the station's picker shouldn't add tracks: one that started choosing just before
    // the run began (it starts when a song does) can still deliver after. Take it out, and the slot
    // is ours to fill below.
    if (this.cfg.timing.dropStationPicksInRun !== false && (state.upcoming || []).some((u) => !u.requestedBy && (!u.source || u.source === 'ai'))) {
      if (await this.dropStationPicks('the station picked inside a run')) state = await this.sw.state();
    }

    const upcoming = state.upcoming || [];
    // Our picks count as waiting until track.play shows them airing. /state is only used to
    // notice ones an operator removed (absent from the queue well after we queued them).
    if (!this.cfg.dryRun) {
      st.queuedByUs = st.queuedByUs.filter((q) => Date.now() - q.at < 60e3 || upcoming.some((u) => sameTrack(q, u)) || sameTrack(q, state.current || {}));
    }
    st.queuedByUs = st.queuedByUs.filter((q) => Date.now() - q.at < 60 * 60e3);
    // Everything queued ahead: what /state shows, plus our picks it doesn't show yet (or ever, in a dry run).
    const invisible = st.queuedByUs.filter((q) => !upcoming.some((u) => sameTrack(q, u))).length;
    let queued = upcoming.length + invisible;

    const t = this.cfg.timing;
    const remaining = remainingS(state.current);
    const nearDeadline = remaining != null && remaining <= t.stationDeadlineS + 15;

    const waiting = this.awaitingBooth();
    if (waiting && !nearDeadline) {
      log.debug('holding picks until the booth queues the request', { who: waiting.requestedBy, text: waiting.text });
      this.store.save();
      return;
    }

    while (queued < t.queueAhead) {
      // With request promotion on, fill every slot at once: a request removes our picks ahead of it
      // anyway, and an empty slot only invites SUB/WAVE's own picker (whose LLM pick starts well
      // before its ~120s deadline). Without promotion, hold the successor slot open for requests
      // until just before the station would fill it.
      const holdSuccessor = t.promoteRequests === false;
      if (holdSuccessor && queued >= 1 && remaining != null && remaining > t.jitLeadS) {
        log.debug('successor slot left open for requests', { remainingS: Math.round(remaining) });
        break;
      }
      const pick = await this.picker.next(st);
      if (!pick) {
        log.info('nothing left to pick; handing back to the station', { seed: st.seed });
        this.store.record('seed.exhausted', { seed: st.seed });
        this.announce(`That's about everything in that vein. Send me a request and I'll take us somewhere new.`);
        st.seed = null;
        break;
      }
      if (pick.handBack) {
        log.info('handing back to the station', { seed: st.seed, reason: 'no similar artists in the library' });
        this.store.record('seed.handback', { seed: st.seed });
        // Said over the last of their tracks we queued, not before it.
        const lastId = st.queuedByUs.at(-1)?.id || null;
        const line = `That's ${st.seed.artist} — one of a kind, nobody in the stacks sounds quite like that. Back to the regular rotation after this; I'm taking requests.`;
        st.seed = null;
        if (lastId) st.handBackLine = { afterId: lastId, text: line };
        else {
          this.announce(line); // their last track is already on air: say it now
          await this.flushAnnouncements();
        }
        break;
      }
      if (pick.exhausted && st.share === 1) {
        st.share = this.cfg.shaping.defaultShare;
        this.announce(`That's the whole ${st.seed.artist} collection. Let's ease out with some similar stuff.`);
      }
      await this.sw.queueTrack(pick.track);
      // A late answer to an earlier request (the artist landed) is a request, not filler: it keeps
      // its place when a newer request or run clears the old run's picks.
      st.queuedByUs.push({ id: pick.track.id, title: pick.track.title, artist: pick.track.artist, at: Date.now(), seedSid: st.seed?.sid, ...(pick.arrivedFor ? { keep: true } : {}) });
      st.picks = st.picks || { total: 0, seed: 0 };
      st.picks.total += 1;
      if (norm(pick.track.artist) === norm(st.seed?.artist)) st.picks.seed += 1;
      if (pick.source === 'seed-artist-only') st.picks.seedOnly = (st.picks.seedOnly || 0) + 1;
      st.playedIds = [pick.track.id, ...st.playedIds].slice(0, MAX_PLAYED); // reserve it
      // Albums other artists' picks came from, this run (see Picker.eligible: one per compilation).
      const dir = albumDir(pick.track);
      if (dir && norm(pick.track.artist) !== norm(st.seed?.artist)) (st.fillDirs ||= {})[dir] ||= leadArtist(pick.track.artist);
      // A set in a missing artist's vein: they've landed and this is their first track. The held
      // "…is on order, here's a set in that vein" line is out of date; say they've arrived instead,
      // over their own track.
      if (st.seed?.missing && st.seed.arrived && !st.seed.arrivalSaid && pick.source === 'seed-artist') {
        st.seed.arrivalSaid = true;
        const who = st.runs?.[0]?.who || null;
        if (st.heldAnnouncement) {
          log.info('dropped the set line: the requested artist arrived first', { line: st.heldAnnouncement.text });
          st.heldAnnouncement = null;
        }
        st.arrivalLine = { id: pick.track.id, text: `${st.seed.artist} just came into the stacks, so here's the one you asked for${who ? `, ${who}` : ''}.` };
      }
      if (pick.arrivedFor) {
        const { artist, artistId, who } = pick.arrivedFor;
        st.arrivalLine = { id: pick.track.id, text: `${artist} just came into the stacks, so here's the one you asked for${who ? `, ${who}` : ''}. We'll stay with ${artist} a while.` };
        // WWARDJD: the stand-in only stood in because they weren't here. Now they are, the run is
        // theirs: their share, their relatives. Same run (set list carries on), no new Lidarr pass.
        if (artistId && st.seed?.mode === 'artist') {
          log.info('the run moves to the requested artist', { from: st.seed.artist, to: artist });
          // A stand-in line still waiting to be said ("…let's roll with Beck for now") is out of date:
          // the arrival line says it all.
          if (st.heldAnnouncement) {
            log.info('dropped the stand-in line: the requested artist arrived first', { line: st.heldAnnouncement.text });
            st.heldAnnouncement = null;
          }
          this.setSeed({ mode: 'artist', artist, artistId }, st.seed.requestedBy, null, { announce: false, arrived: true });
          st.picks = { total: 1, seed: 1 }; // their track just queued opens their run
          if (st.runs?.[0] && !st.runs[0].endedAt) st.runs[0].label = this.label();
        }
      }
      this.store.record('queued', { source: pick.source, track: pick.track, seed: this.label() });
      log.info('queued', { source: pick.source, artist: pick.track.artist, title: pick.track.title });
      queued += 1;
    }
    this.store.save();
  }

  // Has the booth put this listener's request in the queue (or on air) yet?
  noteBoothTracks(state) {
    const items = [state.current, ...(state.upcoming || [])].filter(Boolean);
    for (const p of this.st.pending) {
      if (!p.awaitBooth) continue;
      if (this.boothRowFor(p, items)) p.awaitBooth = false;
    }
  }

  // Remove every pick of ours that hasn't started playing (409s — already playing — are left alone).
  // Each one goes by its own queue row (qid + the queue's revision, SUB/WAVE 1.36+), so a listener's
  // request for the same track, or a track you queued by hand, is never the row that goes.
  async clearOurPicks(why, { keepAnswers = false } = {}) {
    let state = await this.sw.state().catch(() => null);
    const kept = keepAnswers ? this.st.queuedByUs.filter((q) => q.keep) : [];
    for (const q of this.st.queuedByUs.filter((x) => !kept.includes(x))) {
      let r = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        const row = state && ourRow(state, q);
        if (!row?.qid || !state.queueRev) break;
        r = await this.sw.removeQueued(q.id, { qid: row.qid, expectRev: state.queueRev }).catch((e) => ({ removed: false, reason: e.message }));
        if (r.queueRev) state = { ...state, queueRev: r.queueRev, upcoming: r.upcoming || state.upcoming };
        if (r.reason !== 'queue-changed') break; // the order moved under us: try once more against the new one
      }
      // An older SUB/WAVE (no qid in /state): the bare delete, which removes the first row with that track.
      if (!r) r = await this.sw.removeQueued(q.id).catch((e) => ({ removed: false, reason: e.message }));
      if (r.removed) log.info('removed our pick', { why, track: `${q.artist} – ${q.title}` });
      else log.info('could not remove our pick', { why, track: `${q.artist} – ${q.title}`, reason: r.reason || 'not in the queue' });
    }
    this.st.queuedByUs = kept;
  }

  // The station's own automatic picks still waiting (the previous show's, or the picker's between
  // runs) make way for a run started from the web UI, as they do for a request that starts one.
  // Never a listener's request or a track queued by hand; a row the mixer already took plays out.
  async dropStationPicks(why) {
    let state = await this.sw.state().catch(() => null);
    if (!state?.upcoming?.length) return 0;
    const idOf = (u) => u.subsonic_id || u.id || null;
    const isOurs = (u) => this.st.queuedByUs.some((q) => (idOf(u) && q.id === idOf(u)) || sameTrack(q, u));
    // A row we couldn't take out before (the mixer has it) isn't tried again.
    this.stationKeep ||= new Set();
    const picks = state.upcoming.filter((u) => !u.requestedBy && (!u.source || u.source === 'ai') && !isOurs(u) && !u.locked && !(u.qid && this.stationKeep.has(u.qid)));
    let n = 0;
    for (const u of picks) {
      const r = await this.sw.removeQueued(idOf(u), u.qid && state.queueRev ? { qid: u.qid, expectRev: state.queueRev } : {}).catch((e) => ({ removed: false, reason: e.message }));
      if (r.queueRev) state = { ...state, queueRev: r.queueRev };
      if (r.removed) {
        n += 1;
        log.info('removed a station pick', { why, track: `${u.artist} – ${u.title}` });
      } else {
        if (u.qid) this.stationKeep.add(u.qid);
        log.info('could not remove a station pick', { why, track: `${u.artist} – ${u.title}`, reason: r.reason || 'not in the queue' });
      }
    }
    return n;
  }

  // WWARDJD: a request plays next. When the booth's track for a listener's request sits behind
  // anything still waiting (our picks or the station's own), move the request to play next
  // (SUB/WAVE 1.36+: POST /dj/queue/move, to 'next'): listener requests may pass the AI's picks, and
  // only a track the mixer has already taken stays ahead. If the request started a run, what it
  // jumped no longer belongs: the station's automatic picks and our picks from an earlier run come
  // out, so the run follows the request. Listener requests and tracks queued by hand are never touched.
  // On an older SUB/WAVE (no move): take the jumped rows out instead, which moves the request up.
  async promoteRequests(state) {
    if (this.cfg.timing.promoteRequests === false) return false;
    const st = this.st;
    let upcoming = state.upcoming || [];
    let rev = state.queueRev || null;
    const idOf = (u) => u.subsonic_id || u.id || null;
    const isOurs = (u) => st.queuedByUs.some((q) => (idOf(u) && q.id === idOf(u)) || sameTrack(q, u));
    // The station's own automatic pick: SUB/WAVE leaves requestedBy empty on those (its own picker).
    const isStationPick = (u) => !u.requestedBy && (!u.source || u.source === 'ai') && !isOurs(u);
    let changed = false;
    for (const p of st.pending) {
      if (p.promoted || p.state === 'steer' || p.awaitBooth) continue;
      // No booth track is a web-UI run's (the operator may share a listener's name), and a request a
      // newer run superseded keeps its booth track where the booth put it, behind the new run.
      if (p.viaBooth === false || p.state === 'superseded') continue;
      const row = this.boothRowFor(p, upcoming);
      const at = row ? upcoming.indexOf(row) : -1;
      if (at < 0) continue;
      p.promoted = true;
      // A style, Christmas or country run answers the request itself: the booth's track is only its
      // guess at the style (Beastie Boys' "Flute Loop" for "Xmas jazz"), so it comes out and the run
      // plays from the next slot. An artist or song request keeps the booth's track: that's the ask.
      if (p.state === 'hit' && (p.answer?.mode === 'genre' || p.answer?.mode === 'country') && st.seed) {
        const d = await this.sw.removeQueued(idOf(row), row.qid && rev ? { qid: row.qid, expectRev: rev } : {}).catch((e) => ({ removed: false, reason: e.message }));
        if (d.queueRev) rev = d.queueRev;
        if (d.upcoming) upcoming = d.upcoming;
        if (d.removed) {
          changed = true;
          log.info('the run answers the request: removed the booth’s guess', { removed: `${row.artist} – ${row.title}`, for: p.requestedBy, run: this.label() });
          this.store.record('request.promoted', { who: p.requestedBy, text: p.text, method: 'remove', why: 'the run answers it', removed: { id: idOf(row), title: row.title, artist: row.artist } });
        } else log.info('could not remove the booth’s guess', { track: `${row.artist} – ${row.title}`, reason: d.reason });
        continue;
      }
      const ahead = upcoming.slice(0, at).filter((u) => isOurs(u) || isStationPick(u));
      if (!ahead.length) continue;
      const req = upcoming[at];
      // The request started (or will start) a run: what it jumps is the old programme.
      const seeded = p.state === 'hit' && Boolean(st.seed);
      const dropping = seeded ? ahead.filter((u) => isStationPick(u) || st.queuedByUs.some((q) => q.id === idOf(u) && q.seedSid !== st.seed.sid && !q.keep)) : [];

      if (req.qid && rev && this.sw.moveQueued && !this.moveUnsupported) {
        let r = null;
        for (let attempt = 0; attempt < 2; attempt++) {
          r = await this.sw.moveQueued(req.qid, 'next', rev).catch((e) => ({ ok: false, reason: e.message }));
          if (r.queueRev) rev = r.queueRev;
          if (r.upcoming) upcoming = r.upcoming;
          if (r.reason !== 'queue-changed' || !r.queueRev) break; // the order moved under us: once more against the new one
        }
        if (r.unsupported) {
          this.moveUnsupported = true;
          log.info('SUB/WAVE has no queue move; making room by removing what is ahead instead');
        } else {
          if (r.ok) {
            changed = true;
            log.info('moved a request to play next', { request: `${req.artist} – ${req.title}`, for: p.requestedBy, ...(r.landedAfterCommitted ? { behind: 'the track already on its way to air' } : {}) });
            this.store.record('request.promoted', { who: p.requestedBy, text: p.text, method: 'move', moved: { qid: req.qid, title: req.title, artist: req.artist } });
            for (const u of dropping) {
              const row = upcoming.find((x) => (u.qid && x.qid === u.qid) || (!u.qid && idOf(x) === idOf(u)));
              if (!row) continue; // already gone (aired, or taken by the mixer)
              const d = await this.sw.removeQueued(idOf(row), row.qid && rev ? { qid: row.qid, expectRev: rev } : {}).catch((e) => ({ removed: false, reason: e.message }));
              if (d.queueRev) rev = d.queueRev;
              if (d.upcoming) upcoming = d.upcoming;
              if (d.removed) this.droppedForRun(row, p, isOurs(row) ? 'our pick from the earlier run' : 'station pick');
              else log.info('could not drop a jumped track', { track: `${row.artist} – ${row.title}`, reason: d.reason });
            }
          } else {
            log.info('could not move request to play next', { request: `${req.artist} – ${req.title}`, reason: r.reason });
          }
          continue;
        }
      }

      // No move: take out what's ahead of the request (ours always; the station's only when the
      // request starts a run, because then nothing of theirs belongs after it anyway).
      const kept = (x) => st.queuedByUs.some((q) => q.keep && (q.id === idOf(x) || sameTrack(q, x)));
      for (const u of ahead.filter((x) => (isOurs(x) && !kept(x)) || dropping.includes(x))) {
        const id = idOf(u) || st.queuedByUs.find((q) => sameTrack(q, u))?.id;
        if (!id) continue;
        const r = await this.sw.removeQueued(id, u.qid && rev ? { qid: u.qid } : {}).catch((e) => ({ removed: false, reason: e.message }));
        if (r.removed) {
          changed = true;
          this.droppedForRun(u, p, isOurs(u) ? 'made room' : 'station pick');
        } else {
          log.info('could not move request ahead of our pick', { pick: `${u.artist} – ${u.title}`, reason: r.reason });
        }
      }
    }
    return changed;
  }

  // Bookkeeping for a row we took out of the queue for a request.
  droppedForRun(u, p, why) {
    const st = this.st;
    const id = u.subsonic_id || u.id;
    const mine = st.queuedByUs.find((q) => q.id === id);
    if (mine) {
      st.queuedByUs = st.queuedByUs.filter((q) => q.id !== id);
      st.playedIds = st.playedIds.filter((x) => x !== id); // back in the pool
      // Only picks made for the *current* seed count toward its share.
      if (st.picks && mine.seedSid && mine.seedSid === st.seed?.sid) {
        st.picks.total = Math.max(0, st.picks.total - 1);
        if (norm(u.artist) === norm(st.seed?.artist)) st.picks.seed = Math.max(0, st.picks.seed - 1);
      }
    }
    const msg = why === 'made room' ? 'made room for a request' : 'dropped a jumped track';
    log.info(msg, { removed: `${u.artist} – ${u.title}`, for: p.requestedBy, ...(why === 'made room' ? {} : { why }) });
    this.store.record('request.promoted', { who: p.requestedBy, text: p.text, method: 'remove', why, removed: { id, title: u.title, artist: u.artist } });
  }

  awaitingBooth() {
    const limit = this.cfg.timing.requestMatchTimeoutS * 1000;
    for (const p of this.st.pending) {
      if (p.awaitBooth && Date.now() - p.at > limit) p.awaitBooth = false; // booth never queued it; stop waiting
    }
    return this.st.pending.find((p) => p.awaitBooth) || null;
  }

  // The booth's row for request `p` among `items` (/state's current + upcoming). The booth tags its
  // tracks only with who asked, so one listener's two requests a minute apart can't be told apart by
  // name: a row that answers `p` wins; otherwise the first row that answers none of that listener's
  // other requests ("Coffee Stain" is the coffee request's, "My Moon My Man" the Feist one's).
  boothRowFor(p, items) {
    const mine = items.filter((u) => u && sameRequester(u.requestedBy, p.requestedBy) && !this.st.queuedByUs.some((q) => sameTrack(q, u)));
    const others = this.st.pending.filter((o) => o !== p && o.viaBooth !== false && sameRequester(o.requestedBy, p.requestedBy));
    if (!others.length) return mine[0] || null; // the usual case: one request, one booth track
    return mine.find((u) => answers(p, u)) || mine.find((u) => !others.some((o) => answers(o, u))) || null;
  }

  // Take the booth's stand-in for request `p` out of the queue, if it's still waiting there.
  async removeStandIn(p, item) {
    const state = await this.sw.state().catch(() => null);
    const idOf = (u) => u?.subsonic_id || u?.id || null;
    const row = (state?.upcoming || []).find((u) => (item.qid && u.qid === item.qid) || (idOf(u) && idOf(u) === idOf(item) && sameRequester(u.requestedBy, p.requestedBy)));
    if (!row || row.locked) {
      log.info('could not replace the stand-in', { track: `${item.artist} – ${item.title}`, reason: row ? 'already with the mixer' : 'not in the queue (on air?)' });
      return false;
    }
    const r = await this.sw.removeQueued(idOf(row), row.qid && state.queueRev ? { qid: row.qid, expectRev: state.queueRev } : {}).catch((e) => ({ removed: false, reason: e.message }));
    log.info(r.removed ? 'replaced a poor stand-in' : 'could not replace the stand-in', { track: `${item.artist} – ${item.title}`, for: p.requestedBy, ...(r.removed ? {} : { reason: r.reason }) });
    return Boolean(r.removed);
  }

  // Booth matches for requests we couldn't resolve ourselves.
  reconcileMisses(state, booth = null) {
    const st = this.st;
    const items = [state.current, ...(state.upcoming || [])].filter(Boolean);
    for (const p of st.pending) {
      if (p.state !== 'miss-waiting') continue;
      // A newer request already started a run: it wins, and this one stops waiting quietly. (Arrival
      // order, not the clock: two requests can land in the same millisecond.)
      const newer = st.pending.slice(st.pending.indexOf(p) + 1);
      if (st.seed && newer.some((o) => ['hit', 'stand-in', 'fallback'].includes(o.state))) {
        p.state = 'superseded';
        log.info('older request superseded by a newer run', { who: p.requestedBy, text: p.text });
        continue;
      }
      const m = this.boothRowFor(p, items);
      if (m) {
        p.state = 'stand-in';
        this.run('stand-in', () => this.adoptStandIn(p, m));
      } else if (boothGaveUp(p, booth)) {
        log.info('the booth found nothing; falling back now', { who: p.requestedBy, text: p.text });
        p.state = 'fallback';
        this.run('fallback', () => this.fallbackMiss(p));
      } else if (Date.now() - p.at > this.cfg.timing.requestMatchTimeoutS * 1000) {
        p.state = 'fallback';
        this.run('fallback', () => this.fallbackMiss(p));
      }
    }
  }

  async adoptStandIn(p, item) {
    const s = await this.nd.findSong(item.title, item.artist).catch(() => null);
    // The booth found what was asked for (we couldn't: two songs fit "Coffee", say, and it picked
    // "Coffee Stain"): build on it as a plain hit. No "can't find" line, no Lidarr lookup.
    const fit = s && boothFits(p.intent, p.wanted, item);
    if (fit) {
      const seed = fit === 'artist'
        ? { mode: 'artist', artist: s.artist, artistId: s.artistId }
        : { mode: 'song', artist: s.artist, artistId: s.artistId, trackId: s.id, title: s.title, alreadyQueued: true };
      this.setSeed(seed, p.requestedBy, p.intent.adjust, { holdUntilAirs: true, test: p.test, studio: p.studio, describes: Boolean(p.intent?.describes) });
      if (fit === 'artist') this.st.picks = { total: 1, seed: 1 }; // the booth's track opens the run
      this.store.record('request.booth-match', { text: p.text, wanted: p.wanted, track: { title: item.title, artist: item.artist } });
      this.store.save();
      await this.tick('stand-in');
      return;
    }
    const wantArtist = p.intent.kind === 'artist' || p.intent.kind === 'name';
    if (wantArtist && p.wanted) {
      // The booth's stand-in can be a poor fit (it answered "Cake" with Aerosmith, and "PJ Harvey"
      // with Van Morrison's "Whatever Happened to P.J. Proby", matching the name to a title). If
      // Deezer knows relatives of the requested artist that we own, and the stand-in isn't one of
      // them, build the run on the closest relative instead, and take the stand-in out of the queue
      // so the run's first track answers the request. One the mixer already has plays out.
      const owned = await this.picker.libraryArtistsLike(p.wanted, 8).catch(() => []);
      // WWARDJD: enough relatives on the shelves → a set in the requested artist's vein, centred on
      // them (their relatives, not the relatives of whichever one we own), joined by the artist
      // themselves once Lidarr's download lands. The booth's stand-in stays if it's one of those
      // relatives (a fine opener); otherwise it makes way, as below.
      if (owned.length >= MISSING_RUN_MIN_RELATIVES && !p.intent?.describes) {
        const fits = owned.some((a) => norm(a.name) === norm(item.artist));
        const replaced = !fits && this.cfg.timing.replacePoorStandIn !== false && (await this.removeStandIn(p, item));
        const proper = await this.picker.canonicalName(p.wanted); // "Yeah Yeah Yeah's" → "Yeah Yeah Yeahs"
        this.setSeed({ mode: 'artist', artist: proper, artistId: null, missing: true }, p.requestedBy, p.intent.adjust, { standInFor: proper, holdUntilAirs: true, placeholder: replaced ? null : item.artist, test: p.test, studio: p.studio });
        this.store.record('request.stand-in', { text: p.text, wanted: p.wanted, standIn: item, missingRun: true, replaced });
        this.store.save();
        await this.tick('stand-in');
        return;
      }
      // None of their relatives on the shelves: judge the stand-in by sound instead. If it doesn't
      // fit the requested artist's style and something in the library does (asked for Macklemore,
      // the booth offered William Shatner; the Beastie Boys fit), build the run on that instead.
      if (!owned.length && !p.intent?.describes && this.cfg.timing.replacePoorStandIn !== false) {
        const proper = await this.picker.canonicalName(p.wanted);
        const rows = await this.picker
          .scoreCandidates({ seed: { mode: 'artist', artist: proper, artistId: null, missing: true }, playedIds: [], recentArtists: [] })
          .catch(() => []);
        const fit = rows.filter((c) => c.accepted && c.artistId);
        if (fit.length && !fit.some((c) => sameArtist(item.artist, c.artist))) {
          const best = fit[0];
          const replaced = await this.removeStandIn(p, item);
          this.setSeed({ mode: 'artist', artist: best.artist, artistId: best.artistId }, p.requestedBy, p.intent.adjust, { standInFor: proper, holdUntilAirs: true, placeholder: replaced ? null : item.artist, test: p.test, studio: p.studio, awaitArtist: true });
          this.store.record('request.stand-in', { text: p.text, wanted: p.wanted, standIn: item, overriddenBy: best.artist, bySound: true, replaced });
          this.store.save();
          await this.tick('stand-in');
          return;
        }
      }
      if (owned.length && !owned.some((a) => norm(a.name) === norm(item.artist))) {
        const a = owned[0];
        const replaced = this.cfg.timing.replacePoorStandIn !== false && (await this.removeStandIn(p, item));
        this.setSeed({ mode: 'artist', artist: a.name, artistId: a.id }, p.requestedBy, p.intent.adjust, { standInFor: p.wanted, holdUntilAirs: true, placeholder: replaced ? null : item.artist, test: p.test, studio: p.studio, describes: Boolean(p.intent?.describes), awaitArtist: true });
        this.store.record('request.stand-in', { text: p.text, wanted: p.wanted, standIn: item, overriddenBy: a.name, replaced });
        this.store.save();
        await this.tick('stand-in');
        return;
      }
    }
    if (s && wantArtist && s.artistId) {
      this.setSeed({ mode: 'artist', artist: s.artist, artistId: s.artistId }, p.requestedBy, p.intent.adjust, { standInFor: p.wanted, holdUntilAirs: true, test: p.test, studio: p.studio, describes: Boolean(p.intent?.describes), awaitArtist: true });
    } else if (s) {
      this.setSeed({ mode: 'song', artist: s.artist, artistId: s.artistId, trackId: s.id, title: s.title, alreadyQueued: true }, p.requestedBy, null, { standInFor: p.wanted, holdUntilAirs: true, test: p.test, studio: p.studio, describes: Boolean(p.intent?.describes) });
    } else {
      return this.fallbackMiss(p);
    }
    this.store.record('request.stand-in', { text: p.text, wanted: p.wanted, standIn: item });
    this.store.save();
    await this.tick('stand-in');
  }

  async knownArtist(name) {
    const info = await this.picker.artistInfo?.(name).catch(() => null);
    return Boolean(info) && sameSpelling(info.name, name) && info.fans >= (this.cfg.shaping.knownArtistFans ?? 50000);
  }

  async properSpelling(p) {
    const typed = p.wanted;
    const proper = await this.picker.canonicalName(typed).catch(() => typed);
    if (proper && proper !== typed && sameSpelling(proper, typed) && p.wanted === typed) {
      p.wanted = proper;
      log.info('request spelled', { typed, as: proper });
    }
  }

  // The booth found nothing: find the nearest thing we do have (Deezer/Last.fm).
  async fallbackMiss(p) {
    const lookup = p.intent.artist || p.intent.name || p.intent.title;
    let alt = null;
    if (p.intent.kind === 'song' && p.intent.artist) {
      const sims = await this.sim.similarTracks(p.intent.artist, p.intent.title, 30).catch(() => []);
      for (const t of sims) {
        const s = await this.nd.findSong(t.title, t.artist).catch(() => null);
        if (s) {
          alt = { mode: 'song', artist: s.artist, artistId: s.artistId, trackId: s.id, title: s.title };
          break;
        }
      }
    }
    if (!alt) {
      const artists = await this.picker.libraryArtistsLike(p.intent.artist || lookup, 8).catch(() => []);
      const artistAsk = p.intent.kind === 'artist' || p.intent.kind === 'name';
      if (artistAsk && !p.intent.describes && p.wanted && artists.length >= MISSING_RUN_MIN_RELATIVES) alt = { mode: 'artist', artist: await this.picker.canonicalName(p.wanted), artistId: null, missing: true };
      else if (artists[0]) alt = { mode: 'artist', artist: artists[0].name, artistId: artists[0].id };
      else if (artistAsk && !p.intent.describes && p.wanted) {
        // No relatives on the shelves: the closest sound we have.
        const rows = await this.picker
          .scoreCandidates({ seed: { mode: 'artist', artist: await this.picker.canonicalName(p.wanted), artistId: null, missing: true }, playedIds: [], recentArtists: [] })
          .catch(() => []);
        const best = rows.find((c) => c.accepted && c.artistId);
        if (best) alt = { mode: 'artist', artist: best.artist, artistId: best.artistId };
      }
    }
    // Already in Lidarr, just not downloaded and scanned yet: it's on order, and the DJ can say so.
    // The proper name, for Lidarr and the library check ("Yeah Yeah Yeah's" → "Yeah Yeah Yeahs").
    const named = alt?.missing ? alt.artist : p.wanted;
    const onOrder = Boolean(named && !p.intent?.describes && (await this.librarian?.inLidarr(named).catch(() => false)));
    if (alt) {
      this.setSeed(alt, p.requestedBy, p.intent.adjust, { standInFor: named, test: p.test, studio: p.studio, describes: Boolean(p.intent?.describes), onOrder, awaitArtist: p.intent.kind === 'artist' || p.intent.kind === 'name' });
    } else {
      this.announce(onOrder
        ? `${p.wanted} is on order and not in the stacks yet, and there's nothing like it on the shelves, so we'll stay where we are for now. Keep the requests coming.`
        : `Can't find ${p.wanted}, and nothing close in the stacks either. Keep the requests coming.`);
      // Nothing like it on hand at all: that's exactly what the library is missing.
      if (this.librarian && p.wanted && !p.test && !p.intent?.describes) this.librarian.onSeed(p.wanted, { wanted: p.wanted, origin: p.studio ? 'operator' : 'listener' }).catch(() => {});
    }
    this.store.record('request.fallback', { text: p.text, wanted: p.wanted, alt });
    this.store.save();
    if (alt) await this.tick('fallback');
  }

  // ---------- talking ----------

  announce(text) {
    this.st.announcements = [...(this.st.announcements || []), text].slice(-2);
  }

  async flushAnnouncements() {
    const lines = this.st.announcements || [];
    this.st.announcements = [];
    if (!lines.length) return;
    log.info('dj says', { text: lines.join(' ') });
    try {
      await this.sw.say(lines.join(' '), this.cfg.announceMode || 'raw');
    } catch (e) {
      log.warn('dj say failed', { err: e.message });
    }
  }

  // ---------- set lists ----------
  // Each run keeps what aired for it, in order: the booth's track for the request, then our picks.
  // Station picks in between stay out. Kept for the last 20 runs; saved as Navidrome playlists.

  startRun({ who, carryOn = false }) {
    const st = this.st;
    st.runs ||= [];
    const cur = st.runs[0];
    // "More like this one" reseeds mid-run: the same set carries on under the new seed.
    if (carryOn && cur && !cur.endedAt) {
      cur.sid = st.seed.sid;
      return;
    }
    this.closeRuns();
    st.runs.unshift({ sid: st.seed.sid, label: this.label(), who: who || null, startedAt: Date.now(), tracks: [] });
    st.runs = st.runs.slice(0, 20);
  }

  noteAired(e, mine) {
    const st = this.st;
    if (!e.sourceTrackId || !st.runs?.length) return;
    // Our pick goes to the run it was picked for (one queued just before a new request still airs);
    // the booth's track for a request goes to the run on air.
    const cur = st.runs[0];
    const run = mine?.seedSid ? st.runs.find((r) => r.sid === mine.seedSid) : !cur.endedAt && cur.sid === st.seed?.sid ? cur : null;
    if (!run) return;
    const forRun = Boolean(mine) || (e.source === 'request' && run.who && sameRequester(e.requestedBy, run.who));
    if (!forRun || run.tracks.some((t) => t.id === e.sourceTrackId)) return;
    run.tracks.push({ id: e.sourceTrackId, title: e.title || '', artist: e.artist || '' });
  }

  // Runs that have ended (another took over, or the seed was dropped): stamp them, and save the
  // set list if Settings → Playlists says so.
  closeRuns() {
    const st = this.st;
    const pl = this.cfg.playlists || {};
    for (const r of st.runs || []) {
      if (r.endedAt || r.sid === st.seed?.sid) continue;
      r.endedAt = Date.now();
      if (pl.autoSave && !r.saved && r.tracks.length >= (pl.minTracks || 1)) this.saveRun(r.sid).catch((err) => log.warn('playlist auto-save failed', { run: r.label, err: err.message }));
    }
  }

  runs() {
    const st = this.st;
    return (st.runs || []).map((r) => ({ ...r, onAir: !r.endedAt && r.sid === st.seed?.sid }));
  }

  playlistName(r) {
    const day = new Date(r.startedAt).toLocaleDateString('en-CA', { weekday: 'short', day: 'numeric', month: 'short' });
    return [r.label, r.who, day].filter(Boolean).join(' · ');
  }

  // Save a run's set list as a new Navidrome playlist. Saving again (a run still on air that has
  // played more since) makes a new one: an earlier save may have been edited in SUB/WAVE.
  async saveRun(sid) {
    const r = (this.st.runs || []).find((x) => x.sid === sid);
    if (!r) throw Object.assign(new Error('That run isn’t in the list any more'), { status: 404 });
    if (!r.tracks.length) throw Object.assign(new Error('Nothing has aired for that run yet'), { status: 409 });
    const name = this.playlistName(r);
    const id = await this.nd.createPlaylist(name, r.tracks.map((t) => t.id), { isPublic: this.cfg.playlists?.public !== false });
    r.saved = { id, name, count: r.tracks.length, at: Date.now() };
    this.store.record('playlist.saved', { run: r.label, name, id, tracks: r.tracks.length });
    this.store.save();
    log.info('playlist saved', { name, tracks: r.tracks.length });
    return r.saved;
  }

  label() {
    const s = this.st.seed;
    if (!s) return 'requests-open';
    if (s.mode === 'country') return `${s.countryName}${s.style ? ` ${s.style}` : ''} radio`;
    if (s.mode === 'genre') return `${s.genre} radio`;
    return s.mode === 'artist' ? `${s.artist} radio` : `"${s.title}" radio`;
  }

  status() {
    const st = this.st;
    return {
      showActive: st.showActive,
      mode: st.seed ? st.seed.mode : 'open', // artist | song | country | genre | open
      label: st.showActive ? this.label() : null,
      seed: st.seed && { artist: st.seed.artist || null, title: st.seed.title || null, country: st.seed.country || null, genre: st.seed.genre || null, requestedBy: st.seed.requestedBy || null },
      artistShare: st.share,
      songCloseness: st.topN,
      // 'up-next' until the run's first track airs (its announcement is still held), then 'on-air':
      // so the DJ says "coming up" rather than "we're into" while the previous show's track plays.
      airing: st.seed ? (st.heldAnnouncement ? 'up-next' : 'on-air') : null,
      tracksSinceSeed: st.sinceSeed,
      tracksSinceRequest: st.sinceRequest,
      pendingRequests: st.pending.filter((p) => p.state === 'miss-waiting').length,
    };
  }
}

function step(steps, current, dir) {
  const sorted = [...steps].sort((a, b) => a - b);
  let i = sorted.findIndex((v) => v >= current);
  if (i < 0) i = sorted.length - 1;
  if (sorted[i] !== current && dir > 0) return sorted[i];
  return sorted[Math.max(0, Math.min(sorted.length - 1, i + dir))];
}

// Seconds left on the on-air track, or null if SUB/WAVE can't measure it.
function remainingS(current) {
  if (!current?.duration || !current?.startedAt) return null;
  const raw = typeof current.startedAt === 'string' ? Date.parse(current.startedAt) : current.startedAt;
  if (!Number.isFinite(raw)) return null;
  const started = raw < 1e12 ? raw * 1000 : raw;
  return current.duration - (Date.now() - started) / 1000;
}

// The player may shorten names ("testy testerton" → "testy t."), so match on the full name or first word.
// The DJ's request reminders, rotated so the same sentence never comes round twice in a row.
const PROMPTS_ON = [
  (l) => `You're on ${l}. Send in a request and I'll take us somewhere new.`,
  (l) => `Still riding ${l} — got something you want to hear? Send it in.`,
  (l) => `That's ${l} for you. Name an artist or a song and I'll turn the show toward it.`,
  (l) => `We can stay on ${l}, or you can steer — request an artist, a song, or just ask for more.`,
  (l) => `${l[0].toUpperCase()}${l.slice(1)} rolls on. The request line's open if you want to take it somewhere else.`,
];
const PROMPTS_OPEN = [
  () => `Requests are open. Tell me an artist or a song and I'll build the next run around it.`,
  () => `The request line's open — name an artist or a song and we'll go from there.`,
  () => `What do you want to hear? Send in an artist or a song and I'll build around it.`,
];
export function requestPrompt(label, n) {
  const set = label ? PROMPTS_ON : PROMPTS_OPEN;
  return set[(n - 1) % set.length](label);
}

// The same name, spelled differently: case, spacing, punctuation, or a letter or two
// ("eminem"/"Eminem", "Yeah Yeah Yeah's"/"Yeah Yeah Yeahs"), not a different name.
export function sameSpelling(a, b) {
  const x = norm(a), y = norm(b);
  if (!x || !y) return false;
  if (x === y || x.replace(/ /g, '') === y.replace(/ /g, '')) return true;
  return editDistance(x, y) <= Math.max(1, Math.floor(Math.min(x.length, y.length) / 6));
}

// Did the booth end this listener's request with nothing to play? Its log entry for the same
// requester and words, from around when the request came in: outcome "no-match", a failure, or a
// refusal by the repeat cooldown ("'Frank Sinatra' just spun": it read the name as a recent title).
function boothGaveUp(p, booth) {
  if (!Array.isArray(booth)) return false;
  const words = norm(p.text);
  const e = booth.find((r) => sameRequester(r.requester, p.requestedBy) && norm(r.text) === words && Date.parse(r.t) >= p.at - 60e3);
  return Boolean(e) && (e.outcome === 'no-match' || e.status === 'failed' || /:cooldown$/.test(e.pickSource || ''));
}

function sameRequester(a, b) {
  if (!a || !b) return false;
  const x = norm(a), y = norm(b);
  return x === y || x.split(' ')[0] === y.split(' ')[0];
}

// Our row in /state's queue for a pick we made: same track, queued by the operator (the sidecar queues
// as "studio"). When the same track sits there twice (a listener asked for it too), never the listener's.
function ourRow(state, q) {
  const rows = (state.upcoming || []).filter((u) => (u.subsonic_id || u.id) === q.id);
  return rows.find((u) => u.source === 'operator' || u.requestedBy === 'studio') || (rows.length === 1 && !isListenerRow(rows[0]) ? rows[0] : null);
}
const isListenerRow = (u) => u.source === 'request' && u.requestedBy && u.requestedBy !== 'studio';

const sameTrack = (a, b) => norm(a.title) === norm(b.title) && norm(a.artist) === norm(b.artist);
export { step };

// Does the booth's track answer the request itself? 'song' (build song radio on it), 'artist' (artist
// radio), or null (a real stand-in). Song requests: the requested artist (if named) and every word of
// the requested title. Names: the track's artist is the name, or is named inside it ("that Sarah
// Harmer song about coffee" → a song; "Sarah Harmer" → the artist).
export function boothFits(intent, wanted, item) {
  const artist = norm(item?.artist);
  if (!artist || !intent) return null;
  const words = (s) => norm(s).split(' ').filter(Boolean);
  const holds = (outer, inner) => ` ${words(outer).join(' ')} `.includes(` ${words(inner).join(' ')} `);
  if (intent.kind === 'song') {
    if (intent.artist && norm(intent.artist) !== artist) return null;
    const title = words(item.title);
    return words(intent.title).every((w) => title.includes(w)) ? 'song' : null;
  }
  if (intent.kind === 'name' || intent.kind === 'artist') {
    const name = wanted || intent.name || intent.artist;
    if (!name) return null;
    if (norm(name) === artist) return 'artist';
    // Asked as an artist: a song merely titled after them (CAKE's "Frank Sinatra") is a stand-in.
    if (intent.kind === 'artist' || intent.artistOnly || intent.artistLike) return null;
    return holds(name, item.artist) ? 'song' : null;
  }
  return null;
}

// Does booth row `u` answer request `p`? A request we resolved ourselves: the same track (song) or
// artist. One we're waiting on: the booth's track fits what was asked (boothFits).
function answers(p, u) {
  const a = p.answer;
  if (a?.mode === 'song') return (a.id && (u.subsonic_id || u.id) === a.id) || (norm(u.title) === norm(a.title) && norm(u.artist) === norm(a.artist));
  if (a?.mode === 'artist') return norm(u.artist) === norm(a.artist);
  if (a) return false;
  return Boolean(boothFits(p.intent, p.wanted, u));
}

// "line up some Elvis Costello", but "line up The Kills".
function someOf(name) {
  return /^the\s/i.test(String(name || '')) ? name : `some ${name}`;
}
