import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Settings, TUNABLES, coerce } from '../src/settings.js';
import { setLevel } from '../src/log.js';

setLevel('error');

const cfg = () => ({
  show: 'Request Radio',
  operatorName: '',
  countryFixes: '',
  announceMode: 'raw',
  shaping: { defaultShare: 0.3, shareSteps: [0.15, 0.3, 0.5, 0.7, 1], similarMinGenre: 0.3, artistGap: 3, skipFiller: true, maxFillMinutes: 10, arrivalCheckMinutes: 3, songTopN: 8, promptEvery: 6, maxSeedOnly: 1, christmasOffSeason: true, christmasOnlyWhenAsked: false, christmasSeason: '11-15..12-31', runMaxMinutes: 0 },
  timing: { queueAhead: 2, promoteRequests: true, replacePoorStandIn: true, clearOnShowEnd: true, requestMatchTimeoutS: 120, jitLeadS: 150 },
  librarian: { mode: 'suggest', albumPick: 'popular', peersPerRequest: 1, maxPerDay: 3, addFrom: 'everyone', missingAction: 'add', relativesAction: 'add' },
  report: { to: 'a@b.c', time: '07:30', hours: 24, skipEmpty: true },
  llm: { url: '', model: '', timeoutS: 60 },
  playlists: { autoSave: false, public: true, minTracks: 4 },
});

test('every tunable points at a real config value', () => {
  const c = cfg();
  for (const t of TUNABLES) assert.notEqual(t.key.split('.').reduce((o, k) => o?.[k], c), undefined, t.key);
});

test('coerce validates types and ranges', () => {
  const t = (k) => TUNABLES.find((x) => x.key === k);
  assert.equal(coerce(t('shaping.similarMinGenre'), '0.28'), 0.28);
  assert.throws(() => coerce(t('shaping.similarMinGenre'), 5), /at most 1/);
  assert.throws(() => coerce(t('timing.queueAhead'), 1.5), /whole number/);
  assert.deepEqual(coerce(t('shaping.shareSteps'), '0.5, 0.15,1'), [0.15, 0.5, 1]);
  assert.throws(() => coerce(t('report.time'), '7:30pm'), /HH:MM/);
  assert.equal(coerce(t('timing.promoteRequests'), 'false'), false);
  assert.throws(() => coerce(t('librarian.mode'), 'yolo'), /one of/);
});

test('changes apply live, persist, survive restart, and reset to default', () => {
  const dir = mkdtempSync(join(tmpdir(), 'set-'));
  const c = cfg();
  const s = new Settings(c, dir);
  s.update({ 'shaping.similarMinGenre': 0.25, 'librarian.mode': 'add' });
  assert.equal(c.shaping.similarMinGenre, 0.25);
  assert.equal(c.librarian.mode, 'add');
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')), { 'shaping.similarMinGenre': 0.25, 'librarian.mode': 'add' });
  const c2 = cfg();
  new Settings(c2, dir);
  assert.equal(c2.shaping.similarMinGenre, 0.25, 'loaded on start-up');
  s.update({ 'librarian.mode': null });
  assert.equal(c.librarian.mode, 'suggest', 'back to the .env default');
});

test('an invalid change leaves everything untouched', () => {
  const c = cfg();
  const s = new Settings(c, mkdtempSync(join(tmpdir(), 'set-')));
  assert.throws(() => s.update({ 'shaping.similarMinGenre': 0.2, 'timing.queueAhead': 9 }));
  assert.equal(c.shaping.similarMinGenre, 0.3);
});

test('request-parsing server: a plain http(s) URL, no credentials; model names have no spaces', () => {
  const t = (k) => TUNABLES.find((x) => x.key === k);
  assert.equal(coerce(t('llm.url'), ' http://north:11434/v1/ '), 'http://north:11434/v1');
  assert.equal(coerce(t('llm.url'), ''), '', 'empty turns it off');
  assert.throws(() => coerce(t('llm.url'), 'north:11434'), /http/);
  assert.throws(() => coerce(t('llm.url'), 'ftp://north/v1'), /http/);
  assert.throws(() => coerce(t('llm.url'), 'http://me:secret@north/v1'), /user name or password/);
  assert.equal(coerce(t('llm.model'), ' qwen3.5:9b '), 'qwen3.5:9b');
  assert.throws(() => coerce(t('llm.model'), 'qwen 3'), /model name/);
});
