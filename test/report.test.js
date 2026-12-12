import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildReport } from '../src/report.js';
import { sendMail } from '../src/smtp.js';

const iso = (minsAgo) => new Date(Date.now() - minsAgo * 60e3).toISOString();

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'rep-'));
  const ev = [
    { t: iso(300), kind: 'request', who: 'Stereo Sam', text: 'play Sarah Harmer', outcome: 'hit', seed: { mode: 'artist', artist: 'Sarah Harmer' } },
    { t: iso(200), kind: 'request', who: 'anon', text: 'play Empire of the Sun', outcome: 'miss-waiting' },
    { t: iso(199), kind: 'request.fallback', text: 'play Empire of the Sun', wanted: 'Empire of the Sun', alt: { artist: 'MGMT' } },
    { t: iso(100), kind: 'request', who: 'anon', text: 'play Zzyzx Band', outcome: 'miss-waiting' },
    { t: iso(98), kind: 'request.fallback', text: 'play Zzyzx Band', wanted: 'Zzyzx Band', alt: null },
    { t: iso(90), kind: 'request', who: 'anon', text: 'even more', outcome: 'steer', intent: { adjust: 'more' } },
    { t: iso(80), kind: 'queued', track: {} },
    { t: iso(3000), kind: 'request', who: 'old', text: 'play Old Stuff', outcome: 'hit', seed: { mode: 'artist', artist: 'X' } },
  ];
  writeFileSync(join(dir, 'events.jsonl'), ev.map((e) => JSON.stringify(e)).join('\n') + '\n');
  const at = Date.now() - 3600e3;
  writeFileSync(join(dir, 'lidarr.json'), JSON.stringify({
    attempted: {
      'empire of the sun': { at, name: 'Empire of the Sun', for: 'MGMT', requested: true, result: 'added', album: 'Walking on a Dream' },
      dawes: { at, name: 'Dawes', for: 'Sarah Harmer', requested: false, result: 'added', album: 'Nothing Is Wrong' },
      'zzyzx band': { at, name: 'Zzyzx Band', for: 'Zzyzx Band', requested: true, result: 'not-found' },
      old: { at: Date.now() - 50 * 3600e3, name: 'Old', result: 'added', album: 'x' },
    },
    adds: [
      { at: at - 60e3, artist: 'Empire of the Sun', album: 'Walking on a Dream', requested: true },
      { at, artist: 'Dawes', album: 'Nothing Is Wrong' },
      { at: Date.now() - 30 * 3600e3, artist: 'Old', album: 'x' },
    ],
  }));
  writeFileSync(join(dir, 'library-gaps.jsonl'), [
    { t: iso(300), seed: 'Sarah Harmer', missing: ['Dawes', 'Patty Griffin', 'Neko Case'] },
    { t: iso(200), seed: 'MGMT', missing: ['Patty Griffin', 'Empire of the Sun'] },
  ].map((e) => JSON.stringify(e)).join('\n') + '\n');
  return dir;
}

test('report covers requests, adds by kind, misses/errors and gaps; ignores older than 24 h', () => {
  const r = buildReport(fixture(), { tz: 'America/Vancouver' });
  assert.match(r.subject, /4 requests, 2 added to Lidarr, 3 issue/);
  assert.match(r.text, /Stereo Sam: "play Sarah Harmer" → Sarah Harmer radio/);
  assert.match(r.text, /REQUESTED ARTISTS \(1\)\n  \S+ [ap]\.m\.  Empire of the Sun: "Walking on a Dream"/);
  assert.match(r.text, /RELATED ARTISTS \(1\)\n  \S+ [ap]\.m\.  Dawes: "Nothing Is Wrong" \(for Sarah Harmer\)/);
  assert.match(r.text, /"play Empire of the Sun" → not in library; rolled with MGMT/);
  assert.match(r.text, /"play Zzyzx Band" → not found; nothing close/);
  assert.match(r.text, /lidarr   Zzyzx Band → no exact match in Lidarr/);
  assert.match(r.text, /Patty Griffin \(2\)/);
  assert.match(r.text, /LIDARR DAILY LIMIT \(2 of 3 used in the last 24 h; 1 available now\)/);
  assert.match(r.text, /added .*Dawes: "Nothing Is Wrong"  → slot frees/);
  assert.doesNotMatch(r.text, /added .*Old/);
  assert.doesNotMatch(r.text, /Old Stuff|Old:/);
  assert.match(r.html, /<table/);
  assert.equal(r.empty, false);
});

test('empty day is flagged so it can be skipped', () => {
  const r = buildReport(mkdtempSync(join(tmpdir(), 'rep-')));
  assert.equal(r.empty, true);
});

test('SMTP: AUTH LOGIN, envelope and multipart body', async () => {
  const seen = [];
  const server = net.createServer((s) => {
    s.write('220 test ESMTP\r\n');
    let data = false, body = '';
    s.on('data', (d) => {
      for (const line of d.toString().split('\r\n').filter((x, i, a) => x || i < a.length - 1)) {
        if (data) {
          if (line === '.') { data = false; seen.push(['BODY', body]); s.write('250 queued\r\n'); } else body += line + '\n';
          continue;
        }
        seen.push(line);
        if (line.startsWith('EHLO')) s.write('250-test\r\n250 AUTH LOGIN\r\n');
        else if (line === 'AUTH LOGIN') s.write('334 VXNlcm5hbWU6\r\n');
        else if (seen.filter((x) => typeof x === 'string').length === 3) s.write('334 UGFzc3dvcmQ6\r\n');
        else if (seen.filter((x) => typeof x === 'string').length === 4) s.write('235 ok\r\n');
        else if (line === 'DATA') ((data = true), s.write('354 go\r\n'));
        else if (line === 'QUIT') s.end('221 bye\r\n');
        else s.write('250 ok\r\n');
      }
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  await sendMail({ host: '127.0.0.1', port, secure: 'none', user: 'me@x.com', pass: 'pw', from: 'Radio <me@x.com>' },
    { to: 'listener@example.com', subject: 'Request Radio: 4 requests', text: 'hello', html: '<p>hello</p>' });
  server.close();
  assert.equal(seen[2], Buffer.from('me@x.com').toString('base64'));
  assert.equal(seen[3], Buffer.from('pw').toString('base64'));
  assert.ok(seen.includes('MAIL FROM:<me@x.com>'));
  assert.ok(seen.includes('RCPT TO:<listener@example.com>'));
  const body = seen.find((x) => Array.isArray(x))[1];
  assert.match(body, /multipart\/alternative/);
  assert.match(body, /text\/html/);
});

test('full quota shows when the next slot frees', () => {
  const dir = fixture();
  const r = buildReport(dir, { tz: 'America/Vancouver', maxPerDay: 2 });
  assert.match(r.text, /2 of 2 used in the last 24 h; next slot frees /);
});

test('runs started from the web UI show as "(web UI)", named or not', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rep-'));
  const ev = [
    { t: iso(60), kind: 'request', who: 'Sam', text: 'The Kills', outcome: 'hit', origin: 'ui', seed: { mode: 'artist', artist: 'The Kills' } },
    { t: iso(50), kind: 'request', who: null, text: 'Loony', outcome: 'hit', origin: 'ui', seed: { mode: 'artist', artist: 'Loony' } },
  ];
  writeFileSync(join(dir, 'events.jsonl'), ev.map((e) => JSON.stringify(e)).join('\n') + '\n');
  const r = buildReport(dir, {});
  assert.match(r.text, /Sam \(web UI\): "The Kills"/);
  assert.match(r.text, /studio \(web UI\): "Loony"/);
});
