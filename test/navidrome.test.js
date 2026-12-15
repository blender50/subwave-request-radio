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
