import test from 'node:test';
import assert from 'node:assert/strict';
import { Subwave } from '../src/subwave.js';

test('takeover: SUB/WAVE gets the show id and either "until the schedule changes" or minutes; ending is a DELETE', async () => {
  const sw = new Subwave({ url: 'http://sw/api', adminUser: 'a', adminPass: 'b' });
  const seen = [];
  const saved = globalThis.fetch;
  globalThis.fetch = async (url, opts) => (seen.push([opts.method, String(url), opts.body ? JSON.parse(opts.body) : null, opts.headers?.authorization]), { ok: true, status: 200, text: async () => '{"override":null}' });
  try {
    await sw.takeover('show-rr');
    await sw.takeover('show-rr', { until: 'fixed', minutes: 60 });
    await sw.endTakeover();
  } finally {
    globalThis.fetch = saved;
  }
  assert.deepEqual(seen.map((s) => [s[0], s[1], s[2]]), [
    ['POST', 'http://sw/api/schedule/override', { showId: 'show-rr', until: 'schedule-change' }],
    ['POST', 'http://sw/api/schedule/override', { showId: 'show-rr', until: 'fixed', minutes: 60 }],
    ['DELETE', 'http://sw/api/schedule/override', null],
  ]);
  assert.ok(seen.every((s) => s[3]?.startsWith('Basic ')), 'as the admin');
});
