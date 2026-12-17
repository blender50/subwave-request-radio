import { readFileSync } from 'node:fs';
import { randomBytes, timingSafeEqual, scryptSync } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { log, recentLog, subscribe } from './log.js';
import { norm } from './navidrome.js';
import { checkConnections } from './connections.js';
import { listModels, parseLlm } from './intent.js';
import { TUNABLES, coerce } from './settings.js';
import { showMatches } from './subwave.js';

const here = dirname(fileURLToPath(import.meta.url));
const SESSION_DAYS = 30;
const COOKIE = 'srr_session';
const FAVICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" fill="#F6F3EC"/><g stroke="#151515" stroke-width="2" stroke-linecap="round"><line x1="12" y1="2" x2="12" y2="7"/><line x1="12" y1="17" x2="12" y2="22"/><line x1="2" y1="12" x2="7" y2="12"/><line x1="17" y1="12" x2="22" y2="12"/><line x1="4.9" y1="4.9" x2="8.5" y2="8.5"/><line x1="15.5" y1="15.5" x2="19.1" y2="19.1"/><line x1="4.9" y1="19.1" x2="8.5" y2="15.5"/><line x1="15.5" y1="8.5" x2="19.1" y2="4.9"/></g><circle cx="12" cy="12" r="2.6" fill="#E2363C"/></svg>';

// The web UI: one HTML page at "/", and a JSON API under /ui/api/ behind a password login.
export function createUi(ctx) {
  const { cfg, engine, store, subwave, navidrome, picker, librarian, settings, buildReport, mailReport, health, sendTestMail, updates } = ctx;
  const password = process.env.UI_PASSWORD || '';
  const sessions = new Map(); // token → expiry ms
  const failures = new Map(); // ip → [timestamps]

  // Compare passwords as scrypt digests: equal length for timingSafeEqual, and slow to brute-force.
  // The configured password is derived once at start-up with a random salt.
  const salt = randomBytes(16);
  const derive = (s) => scryptSync(String(s), salt, 32);
  const expected = password ? derive(password) : null;
  const passwordOk = (given) => Boolean(expected) && timingSafeEqual(derive(given || ''), expected);

  function sessionOf(req) {
    const m = String(req.headers.cookie || '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([a-f0-9]{64})`));
    if (!m) return null;
    const exp = sessions.get(m[1]);
    if (!exp || exp < Date.now()) return (sessions.delete(m[1]), null);
    return m[1];
  }

  const json = (res, code, body) => {
    res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  };
  const fail = (res, e) => json(res, e.status || 500, { error: e.message });
  // SUB/WAVE's own errors (a 401 there means the sidecar's admin login is wrong) must not read as
  // this UI's session ending: pass 400/409 through, report the rest as a bad gateway.
  const upstream = async (fn) => {
    try {
      return await fn();
    } catch (e) {
      if (e.status === 400 || e.status === 409) throw e;
      throw Object.assign(new Error(`SUB/WAVE: ${e.message}`), { status: 502 });
    }
  };

  async function body(req) {
    let s = '';
    for await (const c of req) {
      s += c;
      if (s.length > 64 * 1024) throw Object.assign(new Error('Request too large'), { status: 413 });
    }
    try {
      return s ? JSON.parse(s) : {};
    } catch {
      throw Object.assign(new Error('Body must be JSON'), { status: 400 });
    }
  }

  // ---------- views of the system ----------

  async function state() {
    const st = store.state;
    const [np, q] = await Promise.all([subwave.nowPlaying().catch(() => ({})), subwave.state().catch(() => ({}))]);
    const ours = (u) => st.queuedByUs.some((x) => (u.subsonic_id && x.id === u.subsonic_id) || (norm(x.title) === norm(u.title) && norm(x.artist) === norm(u.artist)));
    const who = (u) => (ours(u) ? 'sidecar' : u.requestedBy && u.requestedBy !== 'studio' ? 'request' : u.requestedBy === 'studio' ? 'operator' : 'station');
    const row = (u) => u && {
      title: u.title,
      artist: u.artist,
      album: u.album || null,
      duration: u.duration || null,
      airsAt: u.airsAt || null,
      startedAt: u.startedAt || null,
      sent: u.sent ?? null,
      requestedBy: u.requestedBy && u.requestedBy !== 'studio' ? u.requestedBy : null,
      by: who(u),
    };
    return {
      now: Date.now(),
      dryRun: cfg.dryRun,
      show: np.activeShow?.name || null,
      host: np.activeShow?.persona?.name || null,
      status: engine.status(),
      current: row(q.current),
      upcoming: (q.upcoming || []).map(row),
      lidarr: quota(),
    };
  }

  function quota() {
    const max = cfg.librarian.maxPerDay;
    // The cap counts automatic adds only; adds from the Suggestions list are shown apart.
    const adds = (librarian.state.adds || []).filter((a) => a.at > Date.now() - 24 * 3600e3 && !a.manual && !a.cleared).sort((a, b) => a.at - b.at);
    return {
      mode: cfg.librarian.mode,
      used: adds.length,
      max,
      nextFree: adds.length >= max && adds[0] ? adds[0].at + 24 * 3600e3 : null,
      // Added from the Suggestions list in the last 24 hours: shown, never counted.
      byHand: (librarian.state.adds || []).filter((a) => a.manual && a.at > Date.now() - 24 * 3600e3).length,
      adds: adds.map((a) => ({ at: a.at, artist: a.artist, album: a.album || null, for: a.for || null, requested: Boolean(a.requested), freesAt: a.at + 24 * 3600e3 })),
      recent: Object.values(librarian.state.attempted || {})
        .sort((a, b) => b.at - a.at)
        .slice(0, 15)
        .map((a) => ({ at: a.at, artist: a.name, result: a.result, album: a.album || null, for: a.for || null, requested: Boolean(a.requested), manual: Boolean(a.manual), err: a.err || null })),
    };
  }

  // The show (matched by name, as everywhere else) and any takeover running now.
  async function takeoverStatus() {
    const s = await upstream(() => subwave.schedule());
    const show = (s.shows || []).find((x) => showMatches({ id: x.id, name: x.name }, cfg.show)) || null;
    const o = s.override || null;
    const pinned = o ? (s.shows || []).find((x) => x.id === o.showId) : null;
    return {
      showId: show?.id || null,
      showName: show?.name || cfg.show,
      onAir: Boolean(store.state.showActive),
      ours: Boolean(o && show && o.showId === show.id),
      override: o ? { showId: o.showId, showName: pinned?.name || (o.showId ? 'another show' : 'Default programming'), startedAt: o.startedAt, expiresAt: o.expiresAt } : null,
    };
  }

  // ---------- routing ----------

  return async function handle(req, res, url) {
    const p = url.pathname;
    if (req.method === 'GET' && (p === '/' || p === '/ui' || p === '/ui/')) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(readFileSync(join(here, 'ui', 'index.html')));
      return true;
    }
    if (req.method === 'GET' && (p === '/favicon.ico' || p === '/favicon.svg')) {
      res.writeHead(200, { 'content-type': 'image/svg+xml', 'cache-control': 'max-age=86400' });
      res.end(FAVICON);
      return true;
    }
    if (!p.startsWith('/ui/api/')) return false;
    const route = p.slice('/ui/api'.length);

    try {
      if (route === '/session' && req.method === 'GET') {
        return json(res, 200, { configured: Boolean(password), loggedIn: Boolean(sessionOf(req)) }), true;
      }

      if (route === '/login' && req.method === 'POST') {
        if (!password) return json(res, 503, { error: 'Set UI_PASSWORD in .env to use the web UI' }), true;
        const ip = req.socket.remoteAddress;
        const recentFails = (failures.get(ip) || []).filter((t) => t > Date.now() - 10 * 60e3);
        if (recentFails.length >= 5) return json(res, 429, { error: 'Too many wrong passwords. Try again in 10 minutes.' }), true;
        const { password: given } = await body(req);
        if (!passwordOk(given)) {
          failures.set(ip, [...recentFails, Date.now()]);
          log.warn('web UI login failed', { from: ip });
          return json(res, 401, { error: 'Wrong password' }), true;
        }
        failures.delete(ip);
        const token = randomBytes(32).toString('hex');
        sessions.set(token, Date.now() + SESSION_DAYS * 86400e3);
        res.setHeader('set-cookie', `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_DAYS * 86400}`);
        log.info('web UI login', { from: ip });
        return json(res, 200, { ok: true }), true;
      }

      // Everything below needs a session, and the X-SRR header, which another site can't make a
      // browser send without CORS approval (belt and braces with the SameSite=Strict cookie). Reads
      // too: some (List models, Test) make the sidecar fetch an address given in the request. The
      // live feed is the one exception, since a browser's EventSource can't add headers.
      const token = sessionOf(req);
      if (!token) return json(res, 401, { error: 'Sign in first' }), true;
      const feed = route === '/events' && req.method === 'GET';
      if (!feed && req.headers['x-srr'] !== '1') return json(res, 403, { error: 'Missing X-SRR header' }), true;

      if (route === '/logout' && req.method === 'POST') {
        sessions.delete(token);
        res.setHeader('set-cookie', `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`);
        return json(res, 200, { ok: true }), true;
      }

      if (route === '/state' && req.method === 'GET') return json(res, 200, await state()), true;
      if (route === '/version' && req.method === 'GET') return json(res, 200, updates ? updates.status() : {}), true;

      if (route === '/events' && req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
        for (const line of recentLog().slice(-150)) res.write(`data: ${JSON.stringify(line)}\n\n`);
        const off = subscribe((line) => res.write(`data: ${JSON.stringify(line)}\n\n`));
        const ka = setInterval(() => res.write(': keep-alive\n\n'), 25000);
        req.on('close', () => (off(), clearInterval(ka)));
        return true;
      }

      if (route === '/steer' && req.method === 'POST') {
        const { adjust } = await body(req);
        if (!['more', 'less', 'just', 'like-this', 'closer', 'looser'].includes(adjust)) return json(res, 400, { error: 'Unknown control' }), true;
        await engine.uiSteer(adjust);
        return json(res, 200, { ok: true, status: engine.status() }), true;
      }

      if (route === '/seed' && req.method === 'POST') {
        const { text } = await body(req);
        if (!String(text || '').trim()) return json(res, 400, { error: 'Type an artist or a song' }), true;
        if (!store.state.showActive) return json(res, 409, { error: 'Request Radio isn’t on air' }), true;
        await engine.uiSeed(String(text).trim().slice(0, 200));
        return json(res, 200, { ok: true, status: engine.status() }), true;
      }

      if (route === '/clear' && req.method === 'POST') {
        await engine.uiClear();
        return json(res, 200, { ok: true, status: engine.status() }), true;
      }

      if (route === '/settings' && req.method === 'GET') return json(res, 200, { settings: settings.describe() }), true;
      if (route === '/settings' && req.method === 'PUT') {
        const { changes } = await body(req);
        return json(res, 200, { settings: settings.update(changes) }), true;
      }

      // Request parsing: the models a server offers, and a trial parse. Both take the URL and model
      // from the page, so they work on unsaved settings; the URL gets the same checks as saving it.
      if (route === '/llm/models' && req.method === 'GET') {
        const u = coerce(TUNABLES.find((t) => t.key === 'llm.url'), url.searchParams.get('url') || cfg.llm.url || '');
        if (!u) return json(res, 400, { error: 'Enter the model server first' }), true;
        try {
          return json(res, 200, { url: u, models: await listModels(u) }), true;
        } catch (e) {
          return json(res, 502, { error: `Couldn’t list models: ${e.message}` }), true;
        }
      }
      if (route === '/llm/test' && req.method === 'POST') {
        const b = await body(req);
        const u = coerce(TUNABLES.find((t) => t.key === 'llm.url'), b.url ?? cfg.llm.url ?? '');
        const model = String(b.model ?? cfg.llm.model ?? '').trim();
        if (!u || !model) return json(res, 400, { error: 'Choose a model server and a model first' }), true;
        const text = String(b.text || '').trim().slice(0, 200) || 'could you play that Sarah Harmer song about coffee';
        const t0 = Date.now();
        try {
          const intent = await parseLlm(text, { url: u, model, timeoutS: cfg.llm.timeoutS }, null, { rethrow: true });
          return json(res, 200, { text, intent, ms: Date.now() - t0 }), true;
        } catch (e) {
          return json(res, 502, { error: `${model}: ${e.message}`, ms: Date.now() - t0 }), true;
        }
      }

      if (route === '/candidates' && req.method === 'GET') {
        return json(res, 200, await candidateRows({ navidrome, picker, cfg }, url.searchParams.get('artist'), Number(url.searchParams.get('limit') || 40))), true;
      }

      if (route === '/gaps' && req.method === 'GET') {
        const artist = String(url.searchParams.get('artist') || '').trim();
        if (!artist) return json(res, 400, { error: 'Type an artist' }), true;
        return json(res, 200, { artist, ...(await librarian.preview(artist)) }), true;
      }

      if (route === '/lidarr' && req.method === 'GET') return json(res, 200, quota()), true;

      // Set lists: each run's aired tracks, saved as a Navidrome playlist on request.
      if (route === '/runs' && req.method === 'GET') return json(res, 200, { runs: engine.runs(), autoSave: Boolean(cfg.playlists?.autoSave) }), true;
      if (route === '/runs/save' && req.method === 'POST') {
        const { sid } = await body(req);
        return json(res, 200, { ok: true, saved: await engine.saveRun(String(sid || '')) }), true;
      }

      // Takeover: put the Request Radio show on air now, from this page, or end a takeover of it.
      if (route === '/takeover' && req.method === 'GET') return json(res, 200, await takeoverStatus()), true;
      if (route === '/takeover' && req.method === 'POST') {
        const { until = 'schedule-change', minutes } = await body(req);
        const t = await takeoverStatus();
        if (!t.showId) return json(res, 404, { error: `SUB/WAVE has no show named “${cfg.show}”` }), true;
        if (until !== 'schedule-change' && !(Number.isInteger(minutes) && minutes >= 15 && minutes <= 720)) return json(res, 400, { error: 'Minutes must be 15 to 720' }), true;
        await upstream(() => subwave.takeover(t.showId, { until, minutes }));
        log.info('takeover started', { show: t.showName, until, ...(minutes ? { minutes } : {}) });
        return json(res, 200, await takeoverStatus()), true;
      }
      if (route === '/takeover' && req.method === 'DELETE') {
        const t = await takeoverStatus();
        // Only a takeover of this show: one of another show is someone else's to end.
        if (!t.ours) return json(res, 409, { error: 'No Request Radio takeover is running' }), true;
        await upstream(() => subwave.endTakeover());
        log.info('takeover ended', { show: t.showName });
        return json(res, 200, await takeoverStatus()), true;
      }
      if (route === '/suggestions' && req.method === 'GET') return json(res, 200, { suggestions: await librarian.suggestions(), dismissed: librarian.dismissedList(), lidarr: Boolean(cfg.lidarr.url && cfg.lidarr.key), albumPick: cfg.librarian.albumPick }), true;
      if (route === '/suggestions/add' && req.method === 'POST') {
        const { name, picks } = await body(req);
        const r = await librarian.addSuggested(String(name || ''), { picks: Array.isArray(picks) ? picks : null });
        if (r.result !== 'added' && r.result !== 'added-no-album') return json(res, 502, { error: `Lidarr: ${r.result}${r.err ? ` (${r.err})` : ''}` }), true;
        return json(res, 200, { ok: true, ...r }), true;
      }
      if (route === '/suggestions/restore' && req.method === 'POST') {
        const { name } = await body(req);
        if (!librarian.restore(String(name || ''))) return json(res, 404, { error: `${name} isn’t dismissed` }), true;
        return json(res, 200, { ok: true }), true;
      }
      if (route === '/lidarr/reset' && req.method === 'POST') return json(res, 200, { ok: true, cleared: librarian.resetQuota(), quota: quota() }), true;
      if (route === '/suggestions/dismiss' && req.method === 'POST') {
        const { name } = await body(req);
        if (!String(name || '').trim()) return json(res, 400, { error: 'Which artist?' }), true;
        librarian.dismiss(String(name));
        return json(res, 200, { ok: true }), true;
      }

      if (route === '/connections' && req.method === 'GET') return json(res, 200, await checkConnections(ctx)), true;
      if (route === '/connections/test-email' && req.method === 'POST') {
        if (!cfg.smtp.host || !cfg.report.to) return json(res, 400, { error: 'Set SMTP_HOST and REPORT_TO first' }), true;
        try {
          await sendTestMail();
        } catch (e) {
          throw Object.assign(new Error(`Email failed: ${e.message}`), { status: 502 });
        }
        return json(res, 200, { ok: true, to: cfg.report.to }), true;
      }

      if (route === '/library-health' && req.method === 'GET') return json(res, 200, await upstream(() => health.check())), true;
      if (route === '/library-health/answer' && req.method === 'POST') {
        const { answer } = await body(req);
        const r = await upstream(() => health.answer(answer));
        return json(res, 200, r), true;
      }
      if (route === '/library-health/analyze' && req.method === 'POST') return json(res, 200, await upstream(() => health.analyze())), true;

      if (route === '/report' && req.method === 'GET') {
        const r = buildReport(cfg.dataDir, { hours: Number(url.searchParams.get('hours') || cfg.report.hours), maxPerDay: cfg.librarian.maxPerDay });
        return json(res, 200, { subject: r.subject, html: r.html, text: r.text, empty: r.empty, to: cfg.report.to || null }), true;
      }
      if (route === '/report/send' && req.method === 'POST') {
        const r = buildReport(cfg.dataDir, { hours: cfg.report.hours, maxPerDay: cfg.librarian.maxPerDay });
        await mailReport(r);
        return json(res, 200, { ok: true, subject: r.subject, to: cfg.report.to }), true;
      }

      return json(res, 404, { error: 'Not found' }), true;
    } catch (e) {
      log.warn('web UI request failed', { route, err: e.message });
      return fail(res, e), true;
    }
  };
}

// Similar-artist scoring for one artist, grouped by artist (shared with /debug/candidates).
export async function candidateRows({ navidrome, picker, cfg }, artistName, limit = 30) {
  const typed = String(artistName || '').trim();
  const a = await navidrome.findArtist(typed);
  // Not in the library: show what a run for them would draw on (their relatives you own).
  const name = a ? a.name : await picker.canonicalName(typed);
  const fake = { seed: a ? { mode: 'artist', artist: a.name, artistId: a.id } : { mode: 'artist', artist: name, artistId: null, missing: true }, playedIds: [], recentArtists: [] };
  const all = await picker.scoreCandidates(fake, { keepRejected: true });
  const byArtist = new Map();
  for (const c of all) {
    const e = byArtist.get(c.artist) || { artist: c.artist, best: 0, genre: 0, accepted: false, tracks: 0, via: new Set() };
    e.best = Math.max(e.best, c.score);
    e.genre = Math.max(e.genre, c.genreScore);
    e.accepted ||= c.accepted;
    if (c.reason && (c.accepted || !e.reason)) e.reason = c.reason;
    e.tracks += 1;
    c.why.split('+').forEach((w) => e.via.add(w));
    byArtist.set(c.artist, e);
  }
  const rows = [...byArtist.values()]
    .sort((x, y) => y.best - x.best)
    .slice(0, limit)
    .map((e) => ({ ...e, best: +e.best.toFixed(3), genre: +e.genre.toFixed(3), via: [...e.via].join('+') }));
  if (!a && !rows.length) throw Object.assign(new Error('That artist isn’t in the library, and none of their relatives are'), { status: 404 });
  return { artist: name, missing: !a, minGenre: cfg.shaping.similarMinGenre, rows };
}
