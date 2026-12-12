import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LibraryHealth, parseWalk, recommend } from '../src/library-health.js';
import { buildReport } from '../src/report.js';
import { setLevel } from '../src/log.js';

setLevel('error');

// Lines as SUB/WAVE v1.35.0's tagger writes them.
const HELD = `15:34:25  [info] Scanned 8,149 tracks
15:34:25  [info] Replaced-file check: 832 change(s) read since 2026-12-03T05:25:26.307Z; 67 by size, 222 by change time
15:34:25  [warning] 289 tracks look replaced at the same path since they were measured (more than 200): their audio analysis was NOT cleared. A tag editor's "save all" or a restore that reset file dates does this.`;
const CLEARED = `19:40:02  [info] Replaced-file check: 12 change(s) read since 2026-12-11T15:34:25Z; 0 by size, 289 by change time
19:40:03  [info] 289 file(s) replaced at the same path since they were measured: their audio analysis is due again`;

test('parses a held walk', () => {
  assert.deepEqual(parseWalk(HELD), { bySize: 67, byTime: 222, held: 289, outcome: 'held' });
  assert.equal(parseWalk(CLEARED).outcome, 'cleared 289 for re-analysis');
  assert.equal(parseWalk('[info] Scanned 10 tracks'), null, 'no walk check in this log');
});

test('recommends accept only when nearly everything kept its size', () => {
  assert.equal(recommend({ bySize: 67, byTime: 222 }).answer, 'confirm');
  assert.equal(recommend({ bySize: 3, byTime: 400 }).answer, 'accept');
  assert.equal(recommend({ bySize: 0, byTime: 250 }).answer, 'accept');
  assert.equal(recommend({ bySize: 30, byTime: 250 }).answer, 'confirm');
});

function fakeSw(logs, holds = ['289 tracks look replaced at the same path since they were measured (more than 200)']) {
  const sent = [];
  return {
    sent,
    taggerStatus: async () => ({ tagger: { running: false, holds } }),
    taggerLogs: async () => Object.keys(logs).map((id) => ({ id })),
    taggerLog: async (id) => logs[id],
    reconcile: async (b) => sent.push(b),
    analyze: async () => sent.push('analyze'),
  };
}

test('check reads the newest log with a walk; a later clean walk clears the hold', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'health-'));
  const sw = fakeSw({ 'tagger-run-20261211-153400-tag': HELD, 'tagger-run-20261211-160000-analyze': '[info] analysing' });
  const h = new LibraryHealth({ sw, dataDir: dir });
  const s = await h.check();
  assert.equal(s.hold.count, 289);
  assert.equal(s.hold.answer, 'confirm');
  assert.equal(s.hold.logId, 'tagger-run-20261211-153400-tag');
  assert.equal(new Date(s.hold.at).toISOString(), '2026-12-11T15:34:00.000Z');

  sw.taggerStatus = async () => ({ tagger: { running: false, holds: [] } });
  sw.taggerLogs = async () => [{ id: 'tagger-run-20261211-153400-tag' }, { id: 'tagger-run-20261211-194000-reconcile' }];
  sw.taggerLog = async (id) => (id.endsWith('reconcile') ? CLEARED : HELD);
  const after = await h.check();
  assert.equal(after.hold, null);
  assert.equal(after.lastWalk.outcome, 'cleared 289 for re-analysis');
});

test('answers go to SUB/WAVE\'s reconcile route; a busy tagger is a clear 409', async () => {
  const sw = fakeSw({});
  const h = new LibraryHealth({ sw, dataDir: mkdtempSync(join(tmpdir(), 'health-')) });
  await h.answer('accept');
  await h.answer('confirm');
  assert.deepEqual(sw.sent, [{ acceptReplaced: true }, { confirmReplaced: true }]);
  await assert.rejects(() => h.answer('both'), /accept or confirm/);
  sw.reconcile = async () => { throw Object.assign(new Error('busy'), { status: 409 }); };
  await assert.rejects(() => h.answer('accept'), (e) => e.status === 409 && /already running/.test(e.message));
});

test('the daily report leads with a waiting hold, and a hold alone is not an empty report', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'health-'));
  await new LibraryHealth({ sw: fakeSw({ 'tagger-run-20261211-153400-tag': HELD }), dataDir: dir }).check();
  const r = buildReport(dir, { now: Date.parse('2026-12-12T15:30:00Z') });
  assert.equal(r.empty, false);
  assert.match(r.subject, /^Action needed/);
  assert.match(r.text, /SUB\/WAVE LIBRARY: WAITING FOR YOU\n {2}289 files .*67 by size, 222 by change time.*re-analyse \(confirm\)/);
  assert.match(r.html, /waiting for you/);
});

test('SUB/WAVE\'s status wins: a held log answered from the command line is not shown as waiting', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'health-'));
  const sw = fakeSw({ 'tagger-run-20261212-022400-tag': HELD }, []); // status: nothing held
  sw.taggerLogs = async () => ({ logs: [{ id: 'tagger-run-20261212-022400-tag' }] }); // object-wrapped list
  const s = await new LibraryHealth({ sw, dataDir: dir }).check();
  assert.equal(s.hold, null);
  assert.equal(s.lastWalk.outcome, 'held, since answered');
});

test('a hold in the status with no logged split recommends confirm', async () => {
  const s = await new LibraryHealth({ sw: fakeSw({}), dataDir: mkdtempSync(join(tmpdir(), 'health-')) }).check();
  assert.equal(s.hold.count, 289);
  assert.equal(s.hold.bySize, null);
  assert.equal(s.hold.answer, 'confirm');
});
