import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { checkConnections, reach } from '../src/connections.js';

function cfg(over = {}) {
  return {
    subwave: { url: 'http://10.0.0.5:7700/api' },
    navidrome: { url: 'http://10.0.0.5:4533' },
    lidarr: { url: '', key: '' },
    librarian: { mode: 'suggest' },
    smtp: { host: '', port: 587, secure: '' },
    report: { to: '' },
    llm: { url: 'http://ollama:11434/v1', model: 'gemma4:latest' },
    listenbrainz: true,
    lastfm: { key: 'k123' },
    ...over,
  };
}

function fakeFetch(routes) {
  globalThis.fetch = async (url) => {
    const u = String(url);
    const hit = Object.entries(routes).find(([k]) => u.includes(k));
    if (!hit) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } });
    const [status, body] = hit[1];
    return { ok: status < 400, status, text: async () => JSON.stringify(body) };
  };
}

const byKey = (r) => Object.fromEntries(r.connections.map((c) => [c.key, c]));

test('each service reports OK, failing, or not set up, with hosts only and no secrets', async () => {
  fakeFetch({
    '/models': [200, { data: [{ id: 'llama3' }] }],
    'api.deezer.com': [200, { data: [] }],
    'labs.api.listenbrainz.org': [200, []],
    'audioscrobbler': [403, { error: 33, message: 'Pro Required' }],
  });
  const r = byKey(
    await checkConnections({
      cfg: cfg(),
      subwave: { nowPlaying: async () => ({ activeShow: { name: 'Request Radio' } }), taggerStatus: async () => ({}) },
      navidrome: { call: async () => { throw new Error('Subsonic ping failed: {"code":40,"message":"Wrong username or password"}'); } },
      lidarr: { configured: false },
    }),
  );
  assert.equal(r.subwave.ok, true);
  assert.match(r.subwave.detail, /on air: Request Radio/);
  assert.equal(r.subwave.address, '10.0.0.5:7700');
  assert.equal(r.navidrome.ok, false);
  assert.match(r.navidrome.detail, /Wrong username or password/);
  assert.equal(r.lidarr.ok, null, 'Lidarr not configured');
  assert.equal(r.smtp.ok, null);
  assert.equal(r.llm.ok, false);
  assert.match(r.llm.detail, /gemma4:latest isn’t one of its 1 models/);
  assert.equal(r.deezer.ok, true);
  assert.equal(r.listenbrainz.ok, true);
  assert.equal(r.lastfm.ok, false);
  assert.match(r.lastfm.detail, /Pro subscription/);
  assert.ok(!JSON.stringify(r).includes('k123'), 'the Last.fm key never appears');
});

test('network failures say why', async () => {
  fakeFetch({});
  const r = byKey(await checkConnections({ cfg: cfg({ listenbrainz: false, lastfm: { key: '' } }), subwave: { nowPlaying: async () => ({}), taggerStatus: async () => ({}) }, navidrome: { call: async () => ({}) }, lidarr: { configured: false } }));
  assert.equal(r.deezer.ok, false);
  assert.match(r.deezer.detail, /ENOTFOUND/);
  assert.equal(r.listenbrainz.ok, null);
});

test('SMTP reachability: answers, and refused', async () => {
  const srv = net.createServer((s) => s.end()).listen(0);
  await new Promise((r) => srv.once('listening', r));
  const port = srv.address().port;
  await reach('127.0.0.1', port, 'starttls');
  srv.close();
  await assert.rejects(() => reach('127.0.0.1', port, 'starttls', 2000), /refused/);
});
