import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { setLevel } from '../src/log.js';

setLevel('error');

// Every API call needs the X-SRR header, reads included: List models and Test make the sidecar
// fetch an address given in the request, so another site mustn't be able to trigger them.
test('API reads need the X-SRR header too; the live feed is exempt', async () => {
  process.env.UI_PASSWORD = 'correct horse';
  const { createUi } = await import('../src/ui.js');
  const cfg = { llm: { url: '', model: '', timeoutS: 1 }, playlists: {}, shaping: {}, timing: {} };
  const handle = createUi({ cfg, engine: { runs: () => [], status: () => ({}) }, store: { state: {} }, settings: {} });
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    if (!(await handle(req, res, url))) { res.writeHead(404); res.end(); }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}/ui/api`;
  try {
    const login = await fetch(`${base}/login`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-srr': '1' }, body: JSON.stringify({ password: 'correct horse' }) });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const get = (path, h = {}) => fetch(base + path, { headers: { cookie, ...h } });
    assert.equal((await get('/llm/models?url=http://169.254.169.254')).status, 403, 'no header: refused before any fetch');
    assert.equal((await get('/runs')).status, 403);
    assert.equal((await get('/runs', { 'x-srr': '1' })).status, 200, 'with the header: fine');
    const ac = new AbortController();
    const feed = await fetch(`${base}/events`, { headers: { cookie }, signal: ac.signal }).catch(() => null);
    assert.notEqual(feed?.status, 403, 'the live feed (EventSource) needs no header');
    ac.abort();
  } finally {
    server.closeAllConnections?.();
    server.close();
  }
});
