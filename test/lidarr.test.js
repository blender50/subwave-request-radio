import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chooseAlbum } from '../src/lidarr.js';
import { Librarian } from '../src/librarian.js';
import { setLevel } from '../src/log.js';

setLevel('error');

const albums = [
  { id: 1, title: 'Failer', albumType: 'Album', secondaryTypes: [], releaseDate: '2003-01-01', ratings: { votes: 3 } },
  { id: 2, title: 'Back to Me', albumType: 'Album', secondaryTypes: [], releaseDate: '2005-03-08', ratings: { votes: 9 } },
  { id: 3, title: 'Total Freedom', albumType: 'Album', secondaryTypes: [], releaseDate: '2020-08-14' },
  { id: 4, title: 'Live at the Horseshoe', albumType: 'Album', secondaryTypes: ['Live'], releaseDate: '2024-01-01' },
  { id: 5, title: 'Greatest Hits', albumType: 'Album', secondaryTypes: ['Compilation'], releaseDate: '2025-01-01' },
  { id: 6, title: 'Hockey Skates', albumType: 'Single', secondaryTypes: [], releaseDate: '2026-01-01' },
  { id: 7, title: 'Future Record', albumType: 'Album', secondaryTypes: [], releaseDate: '2099-01-01' },
];

test('newest skips live, compilations, singles and unreleased', () => {
  assert.equal(chooseAlbum(albums, { pick: 'newest' }).title, 'Total Freedom');
});

test('popular = album holding most of the top tracks', () => {
  const top = ['Six O’Clock News', 'Hockey Skates', 'One More Night', 'Six O’Clock News'].map(() => 'Failer');
  assert.equal(chooseAlbum(albums, { pick: 'popular', popularTitles: [...top, 'Back to Me'] }).title, 'Failer');
});

test('popular falls back to rating votes, then newest', () => {
  assert.equal(chooseAlbum(albums, { pick: 'popular', popularTitles: [] }).title, 'Back to Me');
  const noVotes = albums.map(({ ratings, ...a }) => a);
  assert.equal(chooseAlbum(noVotes, { pick: 'popular' }).title, 'Total Freedom');
});

function lib({ mode = 'add', maxPerDay = 3, inLidarr = [], albumsFor = () => albums, addFrom = 'everyone', missingAction = 'add', relativesAction = 'add', peersPerRequest = 1 } = {}) {
  const calls = [];
  const lidarr = {
    configured: true,
    known: async () => ({ names: new Set(inLidarr.map((n) => n.toLowerCase())), ids: new Set() }),
    lookup: async (name) => (name === 'Nobody Real' ? null : { artistName: name, foreignArtistId: `mb-${name}` }),
    addArtist: async (f, o = {}) => (calls.push(o.latest ? ['add-latest', f.artistName] : ['add', f.artistName]), { id: calls.length }),
    waitForAlbums: async (id) => albumsFor(id),
    api: async (method, path) => (path.startsWith('/album') ? albums : {}),
    monitorAndSearch: async (id, artistId) => calls.push(['search', id, artistId]),
  };
  const similar = {
    similarArtists: async () => [{ name: 'Kathleen Edwards', match: 1 }, { name: 'Patty Griffin', match: 0.9 }, { name: 'Neko Case', match: 0.8 }],
    topAlbumTitles: async () => ['Failer', 'Failer'],
  };
  const navidrome = { findArtist: async (n) => (n === 'Sarah Harmer' ? { id: 'x', name: n } : null) };
  const l = new Librarian({ cfg: { mode, peersPerRequest, maxPerDay, albumPick: 'popular', peerLimit: 20, addFrom, missingAction, relativesAction }, dataDir: mkdtempSync(join(tmpdir(), 'lib-')), navidrome, similar, lidarr });
  return { l, calls };
}

test('add mode: one closest missing peer per request, popular album searched', async () => {
  const { l, calls } = lib();
  await l.onSeed('Sarah Harmer');
  assert.deepEqual(calls, [['add', 'Kathleen Edwards'], ['search', 1, 1]]);
});

test('never re-adds, skips what Lidarr already tracks, respects the daily cap', async () => {
  const { l, calls } = lib({ maxPerDay: 2, inLidarr: ['Kathleen Edwards'] });
  await l.onSeed('Sarah Harmer');
  await l.onSeed('Sarah Harmer');
  await l.onSeed('Sarah Harmer');
  assert.deepEqual(calls.filter((c) => c[0] === 'add').map((c) => c[1]), ['Patty Griffin', 'Neko Case']);
});

test('a requested artist we lack goes first', async () => {
  const { l, calls } = lib();
  await l.onSeed('Sarah Harmer', { wanted: 'Feist' });
  assert.deepEqual(calls[0], ['add', 'Feist']);
});

test('suggest mode never touches Lidarr', async () => {
  const { l, calls } = lib({ mode: 'suggest' });
  await l.onSeed('Sarah Harmer');
  assert.equal(calls.length, 0);
  assert.deepEqual((await l.preview('Sarah Harmer')).wouldAdd, ['Kathleen Edwards']);
});

test('monitorAndSearch monitors the artist too (new albums stay off)', async () => {
  const { Lidarr } = await import('../src/lidarr.js');
  const log = [];
  const l = new Lidarr({ url: 'http://x', key: 'k' });
  l.api = async (method, path, body) => {
    log.push([method, path, body && { monitored: body.monitored, monitorNewItems: body.monitorNewItems, albumIds: body.albumIds, name: body.name }]);
    return path === '/artist/67' && method === 'GET' ? { id: 67, monitored: false, monitorNewItems: 'none' } : {};
  };
  await l.monitorAndSearch(5, 67);
  assert.deepEqual(log.map((x) => x.slice(0, 2)), [['GET', '/artist/67'], ['PUT', '/artist/67'], ['PUT', '/album/monitor'], ['POST', '/command']]);
  assert.equal(log[1][2].monitored, true);
  assert.equal(log[1][2].monitorNewItems, 'none');
});

test('an artist added without an album still uses the request\'s slot; retry fills it without double-counting', async () => {
  const { l, calls } = lib({ albumsFor: () => [] });
  await l.onSeed('Sarah Harmer', { wanted: 'Cake' });
  assert.deepEqual(calls.filter((c) => c[0] === 'add').map((c) => c[1]), ['Cake'], 'no second artist for the same request');
  assert.equal(l.addsToday(), 1);
  await l.retryAlbums();
  assert.equal(l.addsToday(), 1, 'retry does not count again');
  assert.equal(l.state.adds[0].album, 'Failer');
});

test('an add that Lidarr left unmonitored is re-monitored and searched again', async () => {
  const { l } = lib();
  const seen = [];
  l.lidarr.ensureMonitored = async (id, album) => (seen.push([id, album]), { changed: seen.length === 1, searched: true });
  await l.onSeed('Sarah Harmer');
  l.state.attempted['kathleen edwards'].at -= 31 * 60e3;
  await l.retryAlbums(); // fixes it
  await l.retryAlbums(); // finds it monitored, older than 30 min: verified
  await l.retryAlbums(); // no more checks
  assert.equal(seen.length, 2);
  assert.equal(seen[0][1], 'Failer');
  assert.equal(l.state.attempted['kathleen edwards'].verified, true);
});

test('ensureMonitored: monitors artist and album, searches only when the album has no files', async () => {
  const { Lidarr } = await import('../src/lidarr.js');
  const run = async (files) => {
    const log = [];
    const l = new Lidarr({ url: 'http://x', key: 'k' });
    l.api = async (method, path) => {
      log.push(`${method} ${path}`);
      if (path === '/artist/9') return { id: 9, monitored: false };
      if (path.startsWith('/album?')) return [{ id: 3, title: 'Lucid', statistics: { trackFileCount: files } }];
      return {};
    };
    return { r: await l.ensureMonitored(9, 'Lucid'), log };
  };
  const a = await run(0);
  assert.deepEqual(a.r, { changed: true, searched: true });
  assert.ok(a.log.includes('POST /command'));
  const b = await run(10);
  assert.deepEqual(b.r, { changed: true, searched: false, reason: 'has files' });
});

test('newest: one-step add (Lidarr monitors and searches its latest album); nothing for us to monitor or search', async () => {
  const { l, calls } = lib();
  l.cfg.albumPick = 'newest';
  await l.onSeed('Sarah Harmer');
  assert.deepEqual(calls, [['add-latest', 'Kathleen Edwards']], 'no separate monitor/search step');
  assert.equal(l.state.attempted['kathleen edwards'].result, 'added');
  assert.ok(l.state.attempted['kathleen edwards'].album, 'records which album Lidarr picked');
});

test('addArtist sends Lidarr\'s Latest Album option only for the one-step add', async () => {
  const { Lidarr } = await import('../src/lidarr.js');
  const sent = [];
  const l = new Lidarr({ url: 'http://x', key: 'k' });
  l.defaults = async () => ({ rootFolderPath: '/m', qualityProfileId: 2, metadataProfileId: 1 });
  l.api = async (m, p, b) => (sent.push(b), { id: 9 });
  await l.addArtist({ artistName: 'A' }, { latest: true });
  await l.addArtist({ artistName: 'B' });
  assert.deepEqual(sent[0].addOptions, { monitor: 'latest', searchForMissingAlbums: true });
  assert.equal(sent[0].monitorNewItems, 'none');
  assert.deepEqual(sent[1].addOptions, { monitor: 'none', searchForMissingAlbums: false });
});

test('adds from the operator only: listener requests log gaps but add nothing; operator runs add', async () => {
  const { l, calls } = lib({ addFrom: 'operator' });
  await l.onSeed('Sarah Harmer', { wanted: 'Feist' }); // a listener (the default origin)
  assert.equal(calls.length, 0, 'listener request: nothing added');
  await l.onSeed('Sarah Harmer', { wanted: 'Feist', origin: 'operator' });
  assert.deepEqual(calls[0], ['add', 'Feist'], 'operator run: the requested artist is added');
});

test('missing artist added with its top relative; relatives of an artist you have are only suggested', async () => {
  const { l, calls } = lib({ peersPerRequest: 2, relativesAction: 'suggest' });
  await l.onSeed('Sarah Harmer', { wanted: 'Feist' }); // Feist isn't in the library
  assert.deepEqual(calls.filter((c) => c[0] === 'add').map((c) => c[1]), ['Feist', 'Kathleen Edwards'], 'the artist, then its closest relative');
  calls.length = 0;
  await l.onSeed('Sarah Harmer'); // in the library: relatives are suggestions, not adds
  assert.equal(calls.length, 0, 'nothing added');
  const names = (await l.suggestions()).map((s) => s.name);
  assert.deepEqual(names, ['Patty Griffin', 'Neko Case'], 'the next closest, not the ones already added');
});

test('suggestions: counted when they recur, added by hand outside the daily cap, dismissed for good', async () => {
  const { l, calls } = lib({ relativesAction: 'suggest', maxPerDay: 1 });
  await l.onSeed('Sarah Harmer');
  await l.onSeed('Sarah Harmer');
  let list = await l.suggestions();
  assert.equal(list[0].count, 2, 'came up twice');
  // Use up the cap with an automatic add, then add a suggestion by hand anyway.
  l.state.adds.push({ at: Date.now(), artist: 'Someone' });
  assert.equal(l.addsToday(), 1);
  const r = await l.addSuggested('Kathleen Edwards');
  assert.equal(r.result, 'added');
  assert.ok(calls.some((c) => c[0] === 'add' && c[1] === 'Kathleen Edwards'));
  assert.equal(l.addsToday(), 1, 'a hand add doesn\'t count towards the cap');
  list = await l.suggestions();
  assert.ok(!list.some((s) => s.name === 'Kathleen Edwards'), 'gone from the list once added');
  l.dismiss('Patty Griffin');
  await l.onSeed('Sarah Harmer');
  assert.ok(!(await l.suggestions()).some((s) => s.name === 'Patty Griffin'), 'dismissed for good');
});

test('what the daily cap holds back becomes a suggestion; relatives off adds and suggests nothing', async () => {
  const capped = lib({ maxPerDay: 0 });
  await capped.l.onSeed('Sarah Harmer', { wanted: 'Feist' });
  assert.equal(capped.calls.length, 0);
  assert.equal((await capped.l.suggestions())[0].name, 'Feist', 'the requested artist, first');
  const off = lib({ relativesAction: 'off' });
  await off.l.onSeed('Sarah Harmer');
  assert.equal(off.calls.length, 0);
  assert.equal((await off.l.suggestions()).length, 0);
});

test('a listener request with adds limited to the operator suggests instead', async () => {
  const { l, calls } = lib({ addFrom: 'operator' });
  await l.onSeed('Sarah Harmer', { wanted: 'Feist' });
  assert.equal(calls.length, 0);
  assert.equal((await l.suggestions())[0].name, 'Feist');
});

test('dismissed: blocks listener requests and relatives; restore brings it back; your own request lifts it', async () => {
  const { l, calls } = lib();
  l.dismiss('Feist');
  await l.onSeed('Sarah Harmer', { wanted: 'Feist' }); // a listener asks for Feist
  assert.ok(!calls.some((c) => c[1] === 'Feist'), 'not added for a listener');
  assert.ok(!(await l.suggestions()).some((s) => s.name === 'Feist'), 'not suggested either');
  assert.deepEqual(l.dismissedList().map((d) => d.name), ['Feist']);
  await l.onSeed('Sarah Harmer', { wanted: 'Feist', origin: 'operator' }); // you ask for Feist (Start run)
  assert.ok(calls.some((c) => c[0] === 'add' && c[1] === 'Feist'), 'added: your request lifts the dismissal');
  assert.equal(l.dismissedList().length, 0);
  l.dismiss('Neko Case');
  assert.equal(l.restore('Neko Case'), true);
  assert.equal(l.dismissedList().length, 0, 'restored');
});

test('reset the 24-hour count: every slot free at once, history kept', async () => {
  const { l } = lib({ maxPerDay: 2 });
  l.state.adds.push({ at: Date.now() - 3600e3, artist: 'A' }, { at: Date.now() - 60e3, artist: 'B' }, { at: Date.now() - 30 * 3600e3, artist: 'Old' });
  assert.equal(l.addsToday(), 2);
  assert.equal(l.resetQuota(), 2, 'the two in the window');
  assert.equal(l.addsToday(), 0);
  assert.equal(l.state.adds.length, 3, 'history kept');
});

test('a requested artist Lidarr already has (still downloading) counts as missing: its slot is used, its top relative added', async () => {
  const { l, calls } = lib({ peersPerRequest: 2, relativesAction: 'suggest', inLidarr: ['Robert Johnson'] });
  await l.onSeed('Robert Johnson', { wanted: 'Robert Johnson', origin: 'operator' });
  const adds = calls.filter((c) => c[0] === 'add').map((c) => c[1]);
  assert.deepEqual(adds, ['Kathleen Edwards'], 'not Robert Johnson again; the top relative, not just a suggestion');
  assert.deepEqual((await l.suggestions()).map((s) => s.name), ['Patty Griffin', 'Neko Case'], 'the next closest, suggested');
  assert.equal(await l.inLidarr('Robert Johnson'), true);
});

test('an artist with only compilations (early blues): the compilation is chosen, never live or singles', () => {
  const blues = [
    { id: 11, title: 'The Anthology', albumType: 'Album', secondaryTypes: ['Compilation'], releaseDate: '2001-01-01', ratings: { votes: 40 } },
    { id: 12, title: 'Hoochie Coochie Man: Best Of', albumType: 'Album', secondaryTypes: ['Compilation'], releaseDate: '2010-01-01', ratings: { votes: 5 } },
    { id: 13, title: 'Live at Newport', albumType: 'Album', secondaryTypes: ['Live'], releaseDate: '1960-01-01', ratings: { votes: 90 } },
    { id: 14, title: 'Rollin\' Stone', albumType: 'Single', secondaryTypes: [], releaseDate: '1950-01-01' },
  ];
  assert.equal(chooseAlbum(blues, { pick: 'popular' }).title, 'The Anthology', 'most votes among compilations');
  assert.equal(chooseAlbum(blues, { pick: 'newest' }).title, 'Hoochie Coochie Man: Best Of');
  assert.equal(chooseAlbum(albums, { pick: 'newest' }).title, 'Total Freedom', 'studio albums still win when there are any');
});

test('Suggestions → Add with Popular and/or Newest: each ticked album is monitored, once each', async () => {
  const both = lib({ relativesAction: 'suggest' });
  await both.l.onSeed('Sarah Harmer');
  const r = await both.l.addSuggested('Kathleen Edwards', { picks: ['popular', 'newest'] });
  assert.equal(r.result, 'added');
  assert.deepEqual(both.calls.filter((c) => c[0] === 'search').map((c) => c[1]).sort(), [1, 3], 'Failer (popular) and Total Freedom (newest)');
  assert.equal(r.album, 'Failer + Total Freedom');
  const one = lib({ relativesAction: 'suggest' });
  await one.l.onSeed('Sarah Harmer');
  await one.l.addSuggested('Kathleen Edwards', { picks: ['newest'] });
  assert.deepEqual(one.calls.filter((c) => c[0] === 'search').map((c) => c[1]), [3], 'only the newest');
  await assert.rejects(() => one.l.addSuggested('Patty Griffin', { picks: [] }), /Tick Popular, Newest or both/);
});

test('a Lidarr add that fails (a timeout) is tried once more, then goes on the Suggestions list', async () => {
  const { l } = lib();
  let fails = 2;
  l.addOne = async (name) => (fails-- > 0 ? { result: 'error', err: 'The operation was aborted due to timeout' } : { result: 'added', album: 'The Heist' });
  l.retryDelayMs = 5;
  await l.addAndRecord('Macklemore', { for: 'Macklemore', requested: true });
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(!l.state.attempted.macklemore, 'not marked as tried, so a later request tries again');
  assert.ok(l.state.suggestions.macklemore?.requested, 'on the Suggestions list');
  // Once is enough when the retry works.
  const b = lib().l;
  let once = 1;
  b.addOne = async () => (once-- > 0 ? { result: 'error', err: 'timeout' } : { result: 'added', album: 'x' });
  b.retryDelayMs = 5;
  await b.addAndRecord('Tones and I', { for: 'Macklemore' });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(b.state.attempted['tones and i'].result, 'added');
  assert.ok(!b.state.suggestions?.['tones and i']);
});

test('a Christmas album is never the pick for an artist, even when December makes it the most played', () => {
  const al = (title, date, votes = 0) => ({ title, albumType: 'Album', secondaryTypes: [], releaseDate: date, ratings: { votes } });
  const albums = [al('The Christmas Song', '1962-01-01', 50), al('Unforgettable', '1954-01-01', 40), al('Love Is the Thing', '1957-01-01', 10), al('A Christmas Album', '2030-01-01')];
  // December: the top tracks are Christmas songs (Deezer's /top leaves them out now, but an album
  // vote or the newest release can still be one).
  assert.equal(chooseAlbum(albums, { pick: 'popular', popularTitles: [] }).title, 'Unforgettable', 'votes, minus the Christmas album');
  assert.equal(chooseAlbum([al('Love Is the Thing', '1957-01-01'), al('Christmas With Nat', '1990-01-01')], { pick: 'newest' }).title, 'Love Is the Thing');
  assert.equal(chooseAlbum([al('The Christmas Song', '1962-01-01')], { pick: 'popular' }).title, 'The Christmas Song', 'all there is');
});

test('careerYears: the studio albums of a whole discography, monitored or not; null for an artist Lidarr doesn’t track', async () => {
  const { Lidarr } = await import('../src/lidarr.js');
  const l = new Lidarr({ url: 'http://x', key: 'k' });
  l.api = async (method, path) => {
    if (path === '/artist') return [{ id: 7, artistName: 'Tony Bennett' }];
    if (path === '/album?artistId=7')
      return [
        { title: 'Cloud 7', albumType: 'Album', secondaryTypes: [], releaseDate: '1955-01-01T00:00:00Z', monitored: false },
        { title: 'Duets', albumType: 'Album', secondaryTypes: [], releaseDate: '2006-09-26T00:00:00Z', monitored: true },
        { title: 'Live at Carnegie Hall', albumType: 'Album', secondaryTypes: ['Live'], releaseDate: '1962-01-01T00:00:00Z' },
        { title: 'Greatest Hits', albumType: 'Album', secondaryTypes: ['Compilation'], releaseDate: '1972-01-01T00:00:00Z' },
        { title: 'I Left My Heart (single)', albumType: 'Single', secondaryTypes: [], releaseDate: '1962-01-01T00:00:00Z' },
      ];
    return [];
  };
  assert.deepEqual(await l.careerYears('Tony Bennett'), [1955, 2006]);
  assert.equal(await l.careerYears('Patient Saints'), null);
});
