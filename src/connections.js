import net from 'node:net';
import tls from 'node:tls';
import { fetchJson } from './http.js';

// The Connections panel: each integration's address (host only), whether it's configured, and whether
// it answers right now. Read-only, and never shows a password, key or token.

const host = (url) => {
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
};

async function timed(fn) {
  const t0 = Date.now();
  try {
    const detail = await fn();
    return { ok: true, detail, ms: Date.now() - t0 };
  } catch (e) {
    // "fetch failed" alone says nothing: add the network cause (ECONNREFUSED, ENOTFOUND, …).
    const cause = e.cause?.code || e.cause?.message;
    return { ok: false, detail: cause && !e.message.includes(cause) ? `${e.message} (${cause})` : e.message, ms: Date.now() - t0 };
  }
}

// Plain TCP (or TLS on 465) reachability for the SMTP server. Sending is the Test button's job.
export function reach(h, port, secure, timeoutMs = 6000) {
  return new Promise((resolve, reject) => {
    const opts = { host: h, port, servername: h, timeout: timeoutMs };
    const sock = secure === 'tls' ? tls.connect(opts) : net.connect(opts);
    const done = (err) => {
      sock.destroy();
      err ? reject(err) : resolve();
    };
    sock.once(secure === 'tls' ? 'secureConnect' : 'connect', () => done());
    sock.once('timeout', () => done(new Error(`no answer from ${h}:${port}`)));
    sock.once('error', (e) => done(new Error(e.code === 'ECONNREFUSED' ? `${h}:${port} refused the connection` : e.message)));
  });
}

export async function checkConnections({ cfg, subwave, navidrome, lidarr }) {
  const smtpSecure = cfg.smtp.secure || (Number(cfg.smtp.port) === 465 ? 'tls' : 'starttls');
  const rows = [
    {
      key: 'subwave',
      name: 'SUB/WAVE',
      role: 'Queue, DJ lines, now playing, library status',
      address: host(cfg.subwave.url),
      configured: true,
      check: async () => {
        const np = await subwave.nowPlaying();
        await subwave.taggerStatus(); // admin login
        return np?.activeShow?.name ? `admin login OK; on air: ${np.activeShow.name}` : 'admin login OK';
      },
    },
    {
      key: 'navidrome',
      name: 'Navidrome',
      role: 'Library search, top songs, genres',
      address: host(cfg.navidrome.url),
      configured: true,
      check: async () => {
        const r = await navidrome.call('ping');
        return `logged in${r.serverVersion ? `; Navidrome ${r.serverVersion}` : ''}`;
      },
    },
    {
      key: 'lidarr',
      name: 'Lidarr',
      role: `Library gaps (mode: ${cfg.librarian.mode})`,
      address: host(cfg.lidarr.url),
      configured: Boolean(lidarr?.configured),
      check: async () => {
        const s = await lidarr.api('GET', '/system/status');
        return `Lidarr ${s.version || ''}`.trim();
      },
    },
    {
      key: 'smtp',
      name: 'Email (SMTP)',
      role: cfg.report.to ? `Daily report to ${cfg.report.to}` : 'Daily report (no REPORT_TO set)',
      address: cfg.smtp.host ? `${cfg.smtp.host}:${cfg.smtp.port}` : null,
      configured: Boolean(cfg.smtp.host),
      testable: Boolean(cfg.smtp.host && cfg.report.to),
      check: async () => {
        await reach(cfg.smtp.host, Number(cfg.smtp.port), smtpSecure);
        return `server answers (${{ none: 'plain', starttls: 'STARTTLS', tls: 'TLS' }[smtpSecure] || smtpSecure}); Send test email checks the login`;
      },
    },
    {
      key: 'llm',
      name: 'Request-parsing model',
      role: 'Fallback for requests the rules can’t read',
      address: host(cfg.llm.url),
      configured: Boolean(cfg.llm.url),
      check: async () => {
        if (!cfg.llm.model) throw new Error('no model chosen: pick one in Settings → Request parsing');
        const j = await fetchJson(`${cfg.llm.url}/models`, { timeoutS: 8 });
        const ids = (j?.data || []).map((m) => m.id);
        if (ids.length && !ids.includes(cfg.llm.model)) throw new Error(`reachable, but ${cfg.llm.model} isn’t one of its ${ids.length} models`);
        return `${cfg.llm.model} available`;
      },
    },
    {
      key: 'deezer',
      name: 'Deezer',
      role: 'Related artists, top tracks, genres (no key)',
      address: 'api.deezer.com',
      configured: true,
      check: async () => {
        const j = await fetchJson('https://api.deezer.com/search/artist?q=Morcheeba&limit=1', { timeoutS: 8 });
        if (!j?.data) throw new Error(j?.error?.message || 'unexpected answer');
        return 'answering';
      },
    },
    {
      key: 'listenbrainz',
      name: 'ListenBrainz',
      role: 'Similar artists, second opinion (no key)',
      address: 'labs.api.listenbrainz.org',
      configured: Boolean(cfg.listenbrainz),
      check: async () => {
        // Radiohead's MBID: any well-known artist will do.
        const j = await fetchJson(
          'https://labs.api.listenbrainz.org/similar-artists/json?artist_mbids=a74b1b7f-71a5-4011-9441-d0b5e4122711&algorithm=session_based_days_7500_session_300_contribution_5_threshold_10_limit_100_filter_True_skip_30',
          { timeoutS: 25 }, // it computes the answer: often several seconds
        );
        if (!Array.isArray(j)) throw new Error('unexpected answer');
        return 'answering';
      },
    },
    {
      key: 'lastfm',
      name: 'Last.fm',
      role: 'Similar artists (needs a Pro key)',
      address: 'ws.audioscrobbler.com',
      configured: Boolean(cfg.lastfm.key),
      check: async () => {
        const j = await fetchJson(`https://ws.audioscrobbler.com/2.0/?method=artist.getsimilar&artist=Morcheeba&limit=1&format=json&api_key=${encodeURIComponent(cfg.lastfm.key)}`, { timeoutS: 8 }).catch((e) => {
          throw new Error(/\b403\b/.test(e.message) ? 'key needs a Last.fm Pro subscription; Deezer is used instead' : e.message);
        });
        if (j?.error === 33) throw new Error('key needs a Last.fm Pro subscription; Deezer is used instead');
        if (j?.error) throw new Error(j.message || `Last.fm error ${j.error}`);
        return 'answering';
      },
    },
  ];
  const out = await Promise.all(
    rows.map(async ({ check, ...r }) => (r.configured ? { ...r, ...(await timed(check)) } : { ...r, ok: null, detail: 'not set up (optional)' })),
  );
  return { checkedAt: Date.now(), connections: out };
}
