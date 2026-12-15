import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { VERSION, newer, UpdateCheck, releaseUrl } from '../src/version.js';

test('VERSION is package.json\'s, and links to its release', () => {
  assert.equal(VERSION, JSON.parse(readFileSync(new URL('../package.json', import.meta.url))).version);
  assert.equal(releaseUrl('1.2.3'), 'https://github.com/blender50/subwave-request-radio/releases/tag/v1.2.3');
});

test('newer compares X.Y.Z numerically', () => {
  assert.equal(newer('0.10.0', '0.9.9'), true);
  assert.equal(newer('v0.8.3', '0.8.2'), true);
  assert.equal(newer('0.8.2', '0.8.2'), false);
  assert.equal(newer('0.8.1', '0.8.2'), false);
});

test('update check: a newer release shows; a failure or UPDATE_CHECK=false shows nothing', async () => {
  const u = new UpdateCheck({ fetchLatest: async () => ({ version: '99.0.0', url: 'https://example/r' }) });
  await u.check();
  assert.deepEqual([u.status().updateAvailable, u.status().latest], [true, '99.0.0']);
  const same = new UpdateCheck({ fetchLatest: async () => ({ version: VERSION, url: null }) });
  await same.check();
  assert.equal(same.status().updateAvailable, false);
  const down = new UpdateCheck({ fetchLatest: async () => { throw new Error('offline'); } });
  await down.check();
  assert.equal(down.status().updateAvailable, false);
  let asked = false;
  const off = new UpdateCheck({ enabled: false, fetchLatest: async () => (asked = true, { version: '99.0.0' }) });
  await off.check();
  assert.equal(asked, false, 'never asks GitHub when off');
  assert.equal(off.status().updateCheck, false);
});
