import test from 'node:test';
import assert from 'node:assert/strict';
import { Navidrome } from '../src/navidrome.js';

// A library with Sarah Harmer's "Black Coffee" (on two albums), "Coffee Shop" by someone else,
// and two Feist songs that share a word.
function nd(songsByArtist) {
  const n = new Navidrome({ url: 'http://x', user: 'u', pass: 'p' });
  const all = Object.entries(songsByArtist).flatMap(([artist, titles]) => titles.map((title, i) => ({ id: `${artist}-${i}`, title, artist, artistId: `id-${artist}`, album: 'A' })));
  n.call = async (method, p) => {
    if (method === 'search3' && p.songCount) return { searchResult3: { song: all.filter((s) => s.title.toLowerCase().includes(String(p.query).toLowerCase())) } };
    if (method === 'search3') return { searchResult3: { artist: Object.keys(songsByArtist).filter((a) => a.toLowerCase().includes(String(p.query).toLowerCase())).map((name) => ({ id: `id-${name}`, name })) } };
    if (method === 'getArtist') return { artist: { album: [{ id: p.id }] } };
    if (method === 'getAlbum') return { album: { song: all.filter((s) => s.artistId === p.id) } };
    throw new Error(method);
  };
  return n;
}
const lib = {
  'Sarah Harmer': ['Black Coffee (Live)', 'Black Coffee - 2019 Remaster', 'Black Coffee', 'Basement Apt.', 'Don’t Get Your Back Up'],
  'Someone Else': ['Coffee'],
  Feist: ['Mushaboom', 'My Moon My Man', 'The Bad in Each Other', 'Inside and Out'],
};

test('a half-remembered title finds the one song by that artist whose title holds the words', async () => {
  const s = await nd(lib).findSong('Coffee', 'Sarah Harmer');
  assert.equal(s?.title, 'Black Coffee', 'the plain version, not the live or remastered copy, and not Someone Else’s "Coffee"');
});

test('an exact title still wins, and a title alone never guesses', async () => {
  assert.equal((await nd(lib).findSong('Coffee', 'Someone Else'))?.artist, 'Someone Else');
  assert.equal(await nd(lib).findSong('Black', null), null, 'no artist named: exact titles only');
});

test('one clear title is found; no clear winner, or an artist we lack: no guess', async () => {
  assert.equal((await nd(lib).findSong('moon', 'Feist'))?.title, 'My Moon My Man', 'one title holds the word: that one');
  assert.equal(await nd({ Feist: ['Inside Out', 'Out of Mind'] }).findSong('Out', 'Feist'), null, 'two titles, equally close');
  assert.equal(await nd(lib).findSong('Coffee', 'Kathleen Edwards'), null);
});

test('createPlaylist sends every song id, in order, then makes it public', async () => {
  const n = new Navidrome({ url: 'http://x', user: 'u', pass: 'p' });
  const urls = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (u) => {
    urls.push(new URL(String(u)));
    const method = new URL(String(u)).pathname.split('/').pop();
    const body = method === 'createPlaylist' ? { 'subsonic-response': { status: 'ok', playlist: { id: 'pl9' } } } : { 'subsonic-response': { status: 'ok' } };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    const id = await n.createPlaylist('Pretenders radio · Platter Pete · Wed, Dec 16', ['a', 'b', 'c'], { isPublic: true });
    assert.equal(id, 'pl9');
    assert.deepEqual(urls[0].searchParams.getAll('songId'), ['a', 'b', 'c']);
    assert.equal(urls[0].searchParams.get('name'), 'Pretenders radio · Platter Pete · Wed, Dec 16');
    assert.equal(urls[1].pathname.split('/').pop(), 'updatePlaylist');
    assert.equal(urls[1].searchParams.get('public'), 'true');
  } finally {
    globalThis.fetch = real;
  }
});

test('an artist only billed with someone ("Macklemore & Ryan Lewis") is found under their own name', async () => {
  const n = nd({ 'Macklemore & Ryan Lewis': ['Thrift Shop'], 'Simon & Garfunkel': ['America'] });
  assert.equal((await n.findArtist('Macklemore'))?.name, 'Macklemore & Ryan Lewis');
  assert.equal(await n.findArtist('Paul Simon'), null, 'a different artist is not a billing');
});

test('studioYears: studio albums only (original release year); none at all when every album is a compilation or live record', async () => {
  const n = new Navidrome({ url: 'http://x', user: 'u', pass: 'p' });
  let albums = [
    { id: 'a1', year: 1986, originalReleaseDate: { year: 1959 }, releaseTypes: ['album'] },
    { id: 'a2', year: 1964, releaseTypes: ['album'] },
    { id: 'a3', year: 1977, releaseTypes: ['album', 'live'] },
    { id: 'a4', year: 2005, isCompilation: true, releaseTypes: ['album', 'compilation'] },
  ];
  n.call = async (method) => (method === 'getArtist' ? { artist: { album: albums } } : {});
  assert.deepEqual((await n.studioYears('x')).sort(), [1959, 1964]);
  // Robert Johnson: 1930s recordings, owned only as later compilations. Their years mean nothing.
  albums = [{ id: 'r1', year: 1961, isCompilation: true, releaseTypes: ['album', 'compilation'] }, { id: 'r2', year: 1990, releaseTypes: ['album', 'compilation'] }];
  assert.deepEqual(await n.studioYears('x'), [], 'typed, none studio: no era');
  // A library without release types at all: every album's year, as the best there is.
  albums = [{ id: 'u1', year: 1999 }, { id: 'u2', year: 2003 }];
  assert.deepEqual(await n.studioYears('x'), [1999, 2003]);
});
