import { createServer } from 'node:http';
import net from 'node:net';
import dns from 'node:dns';

// Node tries IPv6 and IPv4 in turn, giving each connection attempt only 250 ms. A far-away host
// (ListenBrainz is in Germany) can miss that on IPv4, and on a host without IPv6 routing the whole
// connect then fails as ETIMEDOUT. Prefer IPv4 and give each attempt longer.
dns.setDefaultResultOrder('ipv4first');
net.setDefaultAutoSelectFamilyAttemptTimeout(2500);
import { timingSafeEqual } from 'node:crypto';
import { loadConfig } from './config.js';
import { log, setLevel } from './log.js';
import { Store } from './state.js';
import { Subwave } from './subwave.js';
import { Navidrome } from './navidrome.js';
import { Similar } from './similar.js';
import { Picker } from './picker.js';
import { Engine } from './engine.js';
import { Lidarr } from './lidarr.js';
import { Librarian } from './librarian.js';
import { Countries } from './countries.js';
import { buildReport } from './report.js';
import { LibraryHealth } from './library-health.js';
import { sendMail } from './smtp.js';
import { readFileSync, writeFileSync } from 'node:fs';
import { Settings } from './settings.js';
import { VERSION, UpdateCheck } from './version.js';
import { createUi, candidateRows } from './ui.js';
import { join } from 'node:path';

const cfg = loadConfig();
setLevel(cfg.logLevel);
// Settings saved from the web UI override .env; apply them before anything reads cfg.
const settings = new Settings(cfg, cfg.dataDir);

const store = new Store(cfg.dataDir);
// State from a dry run must not drive live picks (and vice versa).
if (store.state.dryRun !== undefined && store.state.dryRun !== cfg.dryRun) {
  log.info('DRY_RUN changed since last run; resetting show state', { was: store.state.dryRun, now: cfg.dryRun });
  store.reset();
}
store.state.dryRun = cfg.dryRun;
store.save();
const subwave = new Subwave(cfg.subwave, { dryRun: cfg.dryRun });
const navidrome = new Navidrome(cfg.navidrome);
const similar = new Similar({ lastfmKey: cfg.lastfm.key, listenbrainz: cfg.listenbrainz });
similar.setHints((name) => navidrome.artistHints(name));
const countries = new Countries({ navidrome, dataDir: cfg.dataDir, overrides: () => cfg.countryFixes });
const lidarr = new Lidarr(cfg.lidarr);
const picker = new Picker({ subwave, navidrome, similar, shaping: cfg.shaping, countries, lidarr });
const librarian = new Librarian({ cfg: cfg.librarian, dataDir: cfg.dataDir, navidrome, similar, lidarr });
const engine = new Engine({ cfg, store, subwave, navidrome, similar, picker, librarian, countries });
const health = new LibraryHealth({ sw: subwave, dataDir: cfg.dataDir });
const sendTestMail = () =>
  sendMail(cfg.smtp, {
    to: cfg.report.to.split(',').map((x) => x.trim()),
    subject: 'Request Radio: test email',
    text: 'This is a test from Request Radio’s Connections panel. Daily reports will arrive the same way.',
    html: '<p>This is a test from Request Radio’s Connections panel. Daily reports will arrive the same way.</p>',
  });
const updates = new UpdateCheck({ enabled: cfg.updateCheck });
updates.start();
const ui = createUi({ cfg, engine, store, subwave, navidrome, picker, librarian, settings, buildReport, mailReport, health, sendTestMail, lidarr, updates });

const expected = Buffer.from(cfg.hookToken);
// Accept "Bearer <token>" or a bare "<token>" (the SUB/WAVE field is sent verbatim).
function authorised(req) {
  const raw = String(req.headers.authorization || '').trim();
  const token = raw.replace(/^bearer\s+/i, '');
  const got = Buffer.from(token);
  const ok = got.length === expected.length && timingSafeEqual(got, expected);
  if (!ok) {
    // Never log the value; just enough to see what's wrong.
    log.warn('unauthorised request', {
      path: req.url,
      from: req.socket.remoteAddress,
      headerPresent: Boolean(raw),
      scheme: /^bearer\s/i.test(raw) ? 'Bearer' : raw ? 'none/other' : null,
      tokenLength: token.length,
      expectedLength: expected.length,
      quoted: /^["']|["']$/.test(token),
    });
  }
  return ok;
}

function send(res, code, body) {
  res.writeHead(code, { 'content-type': 'application/json' });
  res.end(body === undefined ? '' : JSON.stringify(body));
}

async function readBody(req) {
  let s = '';
  for await (const c of req) {
    s += c;
    if (s.length > 64 * 1024) throw new Error('body too large');
  }
  return s ? JSON.parse(s) : {};
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (req.method === 'GET' && url.pathname === '/health') return send(res, 200, { ok: true, version: VERSION });

    // Web UI (its own password login) — before the webhook-token check.
    if (await ui(req, res, url)) return;

    // Read by the request-radio skill inside SUB/WAVE so the DJ knows what's on.
    if (req.method === 'GET' && url.pathname === '/status') return send(res, 200, engine.status());

    if (!authorised(req)) return send(res, 401, { error: 'unauthorised' });

    if (req.method === 'POST' && url.pathname === '/hook') {
      const e = await readBody(req);
      send(res, 204); // SUB/WAVE doesn't wait on us
      engine.onWebhook(e);
      return;
    }
    if (req.method === 'POST' && url.pathname === '/reset') {
      store.reset();
      picker.clearCache();
      return send(res, 200, { ok: true });
    }
    // Show how artist radio would rank similar artists for an artist (tuning SIMILAR_MIN_GENRE).
    if (req.method === 'GET' && url.pathname === '/debug/candidates') {
      try {
        return send(res, 200, await candidateRows({ navidrome, picker, cfg }, url.searchParams.get('artist'), Number(url.searchParams.get('limit') || 30)));
      } catch (e) {
        return send(res, e.status || 500, { error: e.message });
      }
    }

    // What the librarian would add to Lidarr for an artist — no side effects.
    if (req.method === 'GET' && url.pathname === '/debug/gaps') {
      const artist = url.searchParams.get('artist') || '';
      return send(res, 200, { artist, lidarrConfigured: lidarr.configured, ...(await librarian.preview(artist)) });
    }

    // Daily report: preview (GET) or send now (POST).
    if (url.pathname === '/report') {
      const r = buildReport(cfg.dataDir, { hours: Number(url.searchParams.get('hours') || cfg.report.hours), maxPerDay: cfg.librarian.maxPerDay });
      if (req.method === 'GET') {
        res.writeHead(200, { 'content-type': url.searchParams.get('format') === 'text' ? 'text/plain; charset=utf-8' : 'text/html; charset=utf-8' });
        return res.end(url.searchParams.get('format') === 'text' ? r.text : r.html);
      }
      if (req.method === 'POST') {
        await mailReport(r);
        return send(res, 200, { ok: true, subject: r.subject, to: cfg.report.to });
      }
    }

    // Simulate a listener request without going through the booth (testing).
    if (req.method === 'POST' && url.pathname === '/simulate-request') {
      const { text, name } = await readBody(req);
      engine.onWebhook({ event: 'request.received', requestedBy: name || 'test', text, simulated: true });
      return send(res, 202, { ok: true });
    }
    return send(res, 404, { error: 'not found' });
  } catch (e) {
    log.error('http error', { err: e.message });
    if (!res.headersSent) send(res, 400, { error: e.message });
  }
});

server.listen(cfg.port, () => {
  log.info('subwave-request-radio listening', { version: VERSION, port: cfg.port, show: cfg.show, dryRun: cfg.dryRun });
});

setInterval(() => engine.poll(), cfg.timing.statePollS * 1000);
setInterval(() => librarian.retryAlbums().catch(() => {}), 5 * 60e3);
setTimeout(() => librarian.retryAlbums().catch(() => {}), 60e3); // first check soon after start-up
// SUB/WAVE library holds (replaced files waiting for an answer): every 15 minutes, first after 90 s.
const checkHealth = () => health.check().catch((e) => log.warn('library health check failed', { err: e.message }));
setTimeout(checkHealth, 90e3);
setInterval(checkHealth, 15 * 60e3);
// Artist countries (for country requests): MusicBrainz, one lookup a second; then every 3 hours for
// new artists (Lidarr's adds reach Navidrome at once). With nothing new, that's one Navidrome call.
const updateCountries = () => countries.refresh().catch((e) => log.warn('artist countries update failed', { err: e.message }));
setTimeout(updateCountries, 45e3);
setInterval(updateCountries, 3 * 3600e3);

// ---------- daily report ----------
async function mailReport(r) {
  if (!cfg.smtp.host || !cfg.report.to) throw new Error('set SMTP_HOST and REPORT_TO to email reports');
  await sendMail(cfg.smtp, { to: cfg.report.to.split(',').map((s) => s.trim()), subject: r.subject, text: r.text, html: r.html });
  log.info('report emailed', { to: cfg.report.to, subject: r.subject });
}

const reportState = join(cfg.dataDir, 'report.json');
function lastReportDay() {
  try {
    return JSON.parse(readFileSync(reportState, 'utf8')).day;
  } catch {
    return null;
  }
}
setInterval(async () => {
  if (!cfg.smtp.host || !cfg.report.to) return;
  const now = new Date();
  const hhmm = now.toTimeString().slice(0, 5); // container local time (TZ)
  const day = now.toLocaleDateString('en-CA');
  if (hhmm < cfg.report.time || lastReportDay() === day) return;
  writeFileSync(reportState, JSON.stringify({ day }));
  try {
    await health.check().catch(() => {}); // the report shows a SUB/WAVE library hold if one is waiting
    const r = buildReport(cfg.dataDir, { hours: cfg.report.hours, maxPerDay: cfg.librarian.maxPerDay });
    if (r.empty && cfg.report.skipEmpty) return log.info('report skipped: nothing happened');
    await mailReport(r);
  } catch (e) {
    log.warn('report failed', { err: e.message });
  }
}, 60e3);
engine.poll();

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    store.save();
    process.exit(0);
  });
}
