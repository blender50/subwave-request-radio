import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Similar, libraryGenresFor } from '../src/similar.js';
import { setLevel } from '../src/log.js';

setLevel('error');

// Two Deezer artists named "Loony" (as on the real API, Dec 2026).
function fakeDeezer(extra = {}) {
  const routes = {
    'search/artist': { data: [{ id: 335075, name: 'Loony', nb_fan: 967 }, { id: 181876167, name: 'Loony', nb_fan: 24 }, { id: 372856, name: 'UMI', nb_fan: 48873 }] },
    'artist/335075/top': { data: [{ title: 'iN CODE', album: { title: 'JOYRiDE' } }, { title: 'be cool', album: { title: 'be cool' } }] },
    'artist/335075/albums': { data: [{ title: 'JOYRiDE', genre_id: 165 }, { title: 'soft thing', genre_id: 165 }] },
    'artist/181876167/top': { data: [{ title: 'Old Friends', album: { title: 'LOONY' } }] },
    'artist/181876167/albums': { data: [{ title: 'LOONY', genre_id: 132 }] },
    'artist/335075/related': { data: [{ id: 1, name: 'Raveena' }, { id: 2, name: 'UMI' }] },
    'genre/165': { name: 'R&B' },
    ...extra,
  };
  const calls = [];
  globalThis.fetch = async (url) => {
    const u = new URL(String(url));
    calls.push(u.host + u.pathname);
    const key = u.host === 'musicbrainz.org' ? 'mb' : u.pathname.replace(/^\//, '');
    const body = routes[key];
    return { ok: body !== undefined, status: body === undefined ? 404 : 200, text: async () => JSON.stringify(body ?? { error: 'nf' }) };
  };
  return calls;
}

test('same-named Deezer artists: owned titles pick the right one', async () => {
  fakeDeezer();
  const s = new Similar();
  s.setHints(async () => ({ mbid: null, titles: new Set(['joyride', 'in code', 'part i']) }));
  const rel = await s.similarArtists('Loony');
  assert.deepEqual(rel.map((r) => r.name), ['Raveena', 'UMI']);
});

test('same-named Deezer artists: MusicBrainz link wins when present', async () => {
  const calls = fakeDeezer({ mb: { relations: [{ url: { resource: 'https://www.deezer.com/artist/335075' } }] } });
  const s = new Similar();
  s.setHints(async () => ({ mbid: 'abc', titles: new Set() }));
  assert.equal(await s.deezer.artistId('Loony'), 335075);
  assert.ok(calls.some((c) => c.split('/')[0] === 'musicbrainz.org'), 'asked MusicBrainz');
  assert.ok(!calls.some((c) => c.includes('/top')), 'no title comparison needed');
});

test('same-named Deezer artists with no hints: most fans', async () => {
  fakeDeezer();
  const s = new Similar();
  assert.equal(await s.deezer.artistId('Loony'), 335075);
});

test('borrowed genres come from the artist\'s Deezer albums', async () => {
  fakeDeezer();
  const s = new Similar();
  const b = await s.borrowedGenres('Loony');
  assert.equal(b.from, 'artist');
  assert.deepEqual(b.genres, [{ name: 'R&B', n: 2 }]);
});

test('Deezer genre names map onto library genre tags', () => {
  const lib = ['Contemporary R&B', 'Neo-Soul', 'Rock', 'Trip Hop', 'Hip-Hop', 'Indie Pop', 'Soul'];
  assert.deepEqual(libraryGenresFor('R&B', lib), ['Contemporary R&B', 'Neo-Soul']);
  assert.deepEqual(libraryGenresFor('R&B', ['British Rhythm & Blues', 'Rhythm & Blues', 'Alternative R&B']), ['Alternative R&B']);
  assert.deepEqual(libraryGenresFor('Rap/Hip Hop', lib), ['Hip-Hop']);
  assert.deepEqual(libraryGenresFor('Alternative', lib), ['Indie Pop']);
  assert.deepEqual(libraryGenresFor('Rock', lib), ['Rock']);
  // From the live Loony run: no metal under hip hop, no Britpop under pop.
  assert.deepEqual(libraryGenresFor('Rap/Hip Hop', ['Hip Hop', 'Rap Metal', 'Pop Rap', 'Alternative Hip Hop']), ['Hip Hop', 'Pop Rap', 'Alternative Hip Hop']);
  assert.deepEqual(libraryGenresFor('Pop', ['Pop', 'Britpop', 'Indie Pop', 'Pop Rock']), ['Pop', 'Indie Pop', 'Pop Rock']);
});

test('ListenBrainz: agreement lifts a name, ListenBrainz-only names come in lower, each tagged by source', async () => {
  const { mergeSimilar } = await import('../src/similar.js');
  const m = mergeSimilar(
    [{ name: 'Zero 7', match: 1 }, { name: 'Air', match: 0.6 }],
    [{ name: 'Air', match: 0.5 }, { name: 'Portishead', match: 1 }, { name: 'Nirvana', match: 0.4 }],
    10,
  );
  assert.deepEqual(m.map((a) => [a.name, a.via.join('+')]), [['Zero 7', 'deezer'], ['Air', 'deezer+listenbrainz'], ['Portishead', 'listenbrainz'], ['Nirvana', 'listenbrainz']]);
  assert.equal(m[1].match.toFixed(2), '0.75');
  assert.equal(m[2].match.toFixed(2), '0.60');
});

test('ListenBrainz is asked by MBID only, and the librarian can leave it out', async () => {
  const calls = fakeDeezer({ 'search/artist': { data: [{ id: 1, name: 'Morcheeba', nb_fan: 10 }] }, 'artist/1/related': { data: [{ id: 2, name: 'Zero 7' }] } });
  globalThis.fetch = ((inner) => async (url) => {
    if (String(url).includes('listenbrainz')) {
      calls.push(String(url));
      return { ok: true, status: 200, text: async () => JSON.stringify([{ artist_mbid: 'm-pt', name: 'Portishead', score: 900 }, { artist_mbid: 'm-z7', name: 'Zero 7', score: 600 }]) };
    }
    return inner(url);
  })(globalThis.fetch);
  const s = new Similar();
  s.setHints(async () => ({ mbid: 'm-morch', titles: new Set() }));
  const all = await s.similarArtists('Morcheeba');
  assert.deepEqual(all.map((a) => a.name), ['Zero 7', 'Portishead']);
  assert.ok(calls.some((c) => c.includes('artist_mbids=m-morch')));
  const conservative = await s.similarArtists('Morcheeba', 30, { withListenBrainz: false });
  assert.deepEqual(conservative.map((a) => a.name), ['Zero 7']);
});

test('mbTags: the exact-name artist’s tags, most voted first; unvoted tags left out', async () => {
  const { mbTags } = await import('../src/similar.js');
  const real = globalThis.fetch;
  let asked = '';
  globalThis.fetch = async (u) => {
    asked = String(u);
    const body = { artists: [
      { name: 'Gang of Four (Chinese politics)', score: 99, tags: [{ name: 'politics', count: 5 }] },
      { name: 'Gang of Four', score: 100, tags: [{ name: 'new wave', count: 3 }, { name: 'post-punk', count: 9 }, { name: 'british', count: 0 }, { name: 'dance-punk', count: 4 }] },
    ] };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    const tags = await mbTags('Gang of Four');
    assert.deepEqual(tags.map((t) => t.name), ['post-punk', 'dance-punk', 'new wave']);
    assert.match(asked, /musicbrainz\.org\/ws\/2\/artist\?query=artist%3A%22Gang%20of%20Four%22/);
  } finally {
    globalThis.fetch = real;
  }
});
