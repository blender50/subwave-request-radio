import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isChristmas, inSeason } from '../src/seasonal.js';
import { parseRules } from '../src/intent.js';
import { Engine } from '../src/engine.js';
import { Picker } from '../src/picker.js';
import { Store } from '../src/state.js';
import { setLevel } from '../src/log.js';

setLevel(process.env.LL || 'error');

// ---------- what counts as Christmas, and when ----------

test('isChristmas: tag, Christmas album, or a clearly Christmas title', () => {
  assert.ok(isChristmas({ title: 'Anything', genres: ['Christmas Music'] }));
  assert.ok(isChristmas({ title: 'Blue Christmas', genres: ['Rock'] }));
  assert.ok(isChristmas({ title: 'Ring of Fire', album: 'Classic Christmas' }));
  assert.ok(isChristmas({ title: 'Jingle Bells' }));
  assert.ok(!isChristmas({ title: 'Holiday', album: 'Holiday', artist: 'Madonna' }), 'a "Holiday" album is not Christmas');
  assert.ok(!isChristmas({ title: 'Ring of Fire', album: 'At Folsom Prison', genres: ['Country'] }));
  assert.ok(isChristmas({ title: 'Santa Baby' }));
  assert.ok(isChristmas({ title: 'Here Comes Santa Claus' }));
  assert.ok(!isChristmas({ title: 'Santa Fe/Beautiful Obsession' }), 'a place, not Santa');
  assert.ok(!isChristmas({ title: 'On the Atchison, Topeka and the Santa Fe' }));
  assert.ok(!isChristmas({ title: 'Santa Monica' }));
});

test('inSeason: plain and wrapping seasons; a bad value hides nothing', () => {
  const d = (m, day) => new Date(2026, m - 1, day);
  assert.ok(inSeason('11-15..12-31', d(12, 12)));
  assert.ok(!inSeason('11-15..12-31', d(7, 4)));
  assert.ok(!inSeason('11-15..12-31', d(11, 14)));
  assert.ok(inSeason('12-01..01-06', d(1, 3)));
  assert.ok(!inSeason('12-01..01-06', d(2, 1)));
  assert.ok(inSeason('nonsense', d(7, 4)));
});

const cases = [
  ['play some Christmas music', { kind: 'genre', genre: 'christmas' }],
  ['xmas songs', { kind: 'genre', genre: 'christmas' }],
  ['holiday music', { kind: 'genre', genre: 'christmas' }],
  ['play Holiday', { kind: 'name', name: 'Holiday' }],
  ['Canadian Christmas', { kind: 'country', country: 'CA', countryName: 'Canadian', style: 'christmas' }],
  ['some jazz', { kind: 'name', name: 'jazz' }],
  ['play christmas jazz', { kind: 'genre', genre: 'christmas', style: 'jazz' }],
  ['some jazzy Christmas music', { kind: 'genre', genre: 'christmas', style: 'jazz' }],
  ['country christmas', { kind: 'genre', genre: 'christmas', style: 'country' }],
  ['Christmas Vacation', { kind: 'name', name: 'Christmas Vacation' }],
];
for (const [input, want] of cases) test(`rules: ${input}`, () => assert.deepEqual(parseRules(input), want));

// ---------- a small library ----------

const song = (id, artist, title, genres, album = 'x') => ({ id, artist, title, artistId: `a-${artist}`, album, genres });
const CASH = [
  song('jc1', 'Johnny Cash', 'Ring of Fire', ['Country']),
  song('jc2', 'Johnny Cash', 'Hurt', ['Country']),
  song('jc3', 'Johnny Cash', 'Jackson', ['Country']),
  song('jcx1', 'Johnny Cash', 'Silent Night', ['Country'], 'Classic Christmas'),
  song('jcx2', 'Johnny Cash', 'Jingle Bells', ['Country']),
  song('jcx3', 'Johnny Cash', 'The Christmas Guest', ['Christmas Music']),
];
const BR = [
  song('br1', 'Blue Rodeo', 'Try', ['Country Rock']),
  song('br2', 'Blue Rodeo', 'Lost Together', ['Country Rock']),
  song('brx1', 'Blue Rodeo', 'Glad Tidings', ['Christmas Music'], 'A Merrie Christmas to You'),
  song('brx2', 'Blue Rodeo', 'Christmas Is Here', ['Country Rock'], 'A Merrie Christmas to You'),
];
const JAZZ = Array.from({ length: 16 }, (_, i) => song(`jz${i}`, `Jazz Artist ${i % 4}`, `Jazz ${i}`, ['Jazz']));
const XMAS_OTHERS = Array.from({ length: 12 }, (_, i) => song(`gx${i}`, `Crooner ${i % 3}`, `Winter Song ${i}`, ['Christmas Music']));
// Jazz players' Christmas album, tagged only "Christmas Music": Christmas jazz by who plays it.
const JAZZ_XMAS = Array.from({ length: 9 }, (_, i) => song(`jzx${i}`, `Jazz Artist ${i % 4}`, `Snowfall ${i}`, ['Christmas Music'], 'A Jazz Christmas'));
// One stray "Jazz" tag doesn't make Bob Dylan a jazz player.
const DYLAN = [
  ...Array.from({ length: 4 }, (_, i) => song(`dy${i}`, 'Bob Dylan', `Dylan ${i}`, ['Rock'])),
  song('dy4', 'Bob Dylan', 'Dylan 4', ['Rock', 'Jazz']),
  song('dyx', 'Bob Dylan', 'I’ll Be Home for Christmas', ['Christmas Music'], 'Christmas in the Heart'),
];
const SILENT = song('gxs', 'Crooner 9', 'Silent Night (Remastered)', ['Christmas Music']);
const BLUES = Array.from({ length: 5 }, (_, i) => song(`bl${i}`, 'Blues Man', `Blues ${i}`, ['Blues']));
const ALL = [...CASH, ...BR, ...JAZZ, ...XMAS_OTHERS, ...JAZZ_XMAS, ...DYLAN, SILENT, ...BLUES];

function setup({ month = 7, queueAhead = 1 } = {}) {
  const queued = [];
  const upcoming = [];
  const said = [];
  const subwave = {
    nowPlaying: async () => ({ activeShow: { id: 'rr', name: 'Request Radio' } }),
    state: async () => ({ current: null, upcoming: [...upcoming] }),
    queueTrack: async (t) => (queued.push(t), upcoming.push({ subsonic_id: t.id, title: t.title, artist: t.artist }), { ok: true }),
    removeQueued: async (id) => {
      const i = upcoming.findIndex((u) => u.subsonic_id === id);
      if (i < 0) return { removed: false };
      upcoming.splice(i, 1);
      return { removed: true };
    },
    say: async (text) => said.push(text),
    similarTracks: async () => ({ results: [] }),
  };
  const genreCounts = new Map();
  for (const t of ALL) for (const g of t.genres) genreCounts.set(g, (genreCounts.get(g) || 0) + 1);
  const navidrome = {
    findArtist: async (n) => {
      const a = ALL.find((t) => t.artist.toLowerCase() === String(n).toLowerCase());
      return a ? { id: a.artistId, name: a.artist } : null;
    },
    findSong: async (title, artist) => ALL.find((t) => t.title.toLowerCase() === String(title).toLowerCase() && (!artist || t.artist.toLowerCase() === artist.toLowerCase())) || null,
    artistSongs: async (id) => ALL.filter((t) => t.artistId === id),
    topSongs: async (a) => ALL.filter((t) => t.artist === a),
    getSong: async (id) => ALL.find((t) => t.id === id) || null,
    genres: async () => [...genreCounts].map(([name, songs]) => ({ name, songs })),
    songsByGenre: async (g, count, offset = 0) => ALL.filter((t) => t.genres.includes(g)).slice(offset, offset + count),
    searchSongs: async (q) => ALL.filter((t) => `${t.title} ${t.album}`.toLowerCase().includes(q.toLowerCase())),
    similarToArtist: async () => [],
    similarToSong: async () => [],
  };
  const countries = {
    artistsIn: (c) => (c === 'CA' ? [{ name: 'Blue Rodeo', id: 'a-Blue Rodeo' }] : []),
    countryOf: (n) => (n === 'Blue Rodeo' ? 'CA' : null),
  };
  const cfg = {
    show: 'Request Radio',
    llm: { url: '' },
    timing: { requestMatchTimeoutS: -1, statePollS: 10, queueAhead, jitLeadS: 150, stationDeadlineS: 120 },
    shaping: { defaultShare: 0.3, shareSteps: [0.15, 0.3, 0.5, 0.7, 1], songTopN: 8, songTopNSteps: [3, 5, 8], artistGap: 0, promptEvery: 0, christmasOffSeason: true, christmasSeason: '11-15..12-31' },
  };
  const store = new Store(mkdtempSync(join(tmpdir(), 'srr-g-')));
  const picker = new Picker({ subwave, navidrome, similar: { similarArtists: async () => [], similarTracks: async () => [] }, shaping: cfg.shaping, countries });
  picker.now = () => new Date(2026, month - 1, 10);
  const engine = new Engine({ cfg, store, subwave, navidrome, similar: {}, picker, countries });
  const airNext = async () => {
    const u = upcoming.shift();
    if (!u) return;
    await engine.onWebhook({ event: 'track.play', sourceTrackId: u.subsonic_id, title: u.title, artist: u.artist, source: 'auto' });
    await engine.chain;
  };
  const ask = async (text) => {
    await engine.onWebhook({ event: 'request.received', simulated: true, requestedBy: 'pat', text });
    await engine.chain;
  };
  return { engine, store, queued, said, airNext, ask, picker, upcoming, subwave };
}

test('"some jazz": Jazz radio from the library genre, nothing else', async () => {
  const { engine, store, queued, airNext, ask } = setup();
  await ask('some jazz');
  assert.equal(store.state.seed?.mode, 'genre');
  assert.equal(engine.label(), 'Jazz radio');
  for (let i = 0; i < 5; i++) await airNext();
  assert.ok(queued.length >= 5);
  assert.ok(queued.every((t) => t.genres.includes('Jazz')), queued.map((t) => t.title).join(', '));
});

test('a genre with too few tracks is not turned into a run', async () => {
  const { store, ask } = setup();
  await ask('blues radio');
  assert.notEqual(store.state.seed?.mode, 'genre');
});

test('Christmas music in July: asked for, so it plays — tagged, Christmas albums and titles', async () => {
  const { engine, queued, said, airNext, ask } = setup({ month: 7 });
  await ask('play some Christmas music');
  assert.equal(engine.label(), 'Christmas radio');
  for (let i = 0; i < 8; i++) await airNext();
  assert.ok(queued.length >= 8);
  assert.ok(queued.every(isChristmas), queued.map((t) => t.title).join(', '));
  assert.ok(said.some((s) => /We're on Christmas radio now/.test(s)), said.join(' | '));
});

test('"Christmas jazz": the Christmas songs of the library’s jazz players, nothing else', async () => {
  const { engine, queued, airNext, ask } = setup({ month: 7 });
  await ask('play christmas jazz');
  assert.equal(engine.label(), 'Christmas Jazz radio');
  for (let i = 0; i < 9; i++) await airNext();
  assert.ok(queued.length >= 9);
  assert.ok(queued.every((t) => t.id.startsWith('jzx')), queued.map((t) => t.title).join(', '));
});

test('a style run answers the request itself: the booth’s guess comes out; an artist request keeps the booth’s track', async () => {
  const a = setup({ month: 7 });
  await a.engine.onWebhook({ event: 'request.received', requestedBy: 'elf', text: 'Xmas jazz' });
  a.upcoming.push({ subsonic_id: 'bb1', title: 'Flute Loop', artist: 'Beastie Boys', requestedBy: 'elf', source: 'request' });
  await a.engine.poll();
  await a.engine.chain;
  assert.ok(!a.upcoming.some((u) => u.subsonic_id === 'bb1'), 'the booth’s guess is gone');
  assert.ok(a.upcoming.length && a.upcoming.every((u) => u.subsonic_id.startsWith('jzx')), a.upcoming.map((u) => u.title).join(', '));
  const b = setup({ month: 7 });
  await b.engine.onWebhook({ event: 'request.received', requestedBy: 'elf', text: 'just Johnny Cash' });
  b.upcoming.push({ subsonic_id: 'jc2', title: 'Hurt', artist: 'Johnny Cash', requestedBy: 'elf', source: 'request' });
  await b.engine.poll();
  await b.engine.chain;
  assert.ok(b.upcoming.some((u) => u.subsonic_id === 'jc2' && u.requestedBy === 'elf'), 'the asked-for artist’s track stays');
});

test('little Christmas jazz: a jazz run with the Christmas jazz in it; too little of the style: plain Christmas', async () => {
  const a = setup({ month: 7 });
  a.picker.christmasStyleMin = 20; // 9 Christmas jazz tracks: too few for their own set
  await a.ask('christmas jazz');
  assert.equal(a.engine.label(), 'Jazz radio');
  for (let i = 0; i < 24; i++) await a.airNext();
  assert.ok(a.queued.every((t) => t.id.startsWith('jzx') || t.genres.includes('Jazz')), a.queued.map((t) => t.title).join(', '));
  assert.ok(!a.queued.some((t) => t.id === 'dyx'), 'not Dylan’s Christmas');
  assert.ok(a.queued.some((t) => /^jz\d/.test(t.id)), 'the rest of the jazz too');
  assert.ok(a.queued.some((t) => t.id.startsWith('jzx')), 'its Christmas songs play, in July too');
  const b = setup({ month: 7 });
  await b.ask('christmas blues'); // 5 blues tracks: no run of its own
  assert.equal(b.engine.label(), 'Christmas radio');
});

test('never the same song twice close together, whoever sings it: two "Silent Night"s that sound alike', async () => {
  const { queued, airNext, ask, subwave } = setup({ month: 12 });
  subwave.similarTracks = async () => ({ results: [{ id: 'jcx1' }, { id: 'gxs' }] }); // each other's nearest sound
  await ask('play some Christmas music');
  for (let i = 0; i < 10; i++) await airNext();
  const silent = queued.filter((t) => /^silent night/i.test(t.title));
  assert.ok(queued.length >= 10);
  assert.ok(silent.length <= 1, queued.map((t) => `${t.title} (${t.artist})`).join(', '));
});

test('out of season, a Johnny Cash run leaves his Christmas songs out', async () => {
  const { queued, airNext, ask } = setup({ month: 7 });
  await ask('just Johnny Cash');
  for (let i = 0; i < 2; i++) await airNext();
  assert.equal(queued.length, 3);
  assert.ok(queued.every((t) => !isChristmas(t)), queued.map((t) => t.title).join(', '));
});

test('in season, they are fair game', async () => {
  const { queued, airNext, ask } = setup({ month: 12 });
  await ask('just Johnny Cash');
  for (let i = 0; i < 5; i++) await airNext();
  assert.equal(queued.length, 6);
  assert.ok(queued.some(isChristmas));
});

test('a Christmas song asked for by name in July plays', async () => {
  const { queued, ask } = setup({ month: 7 });
  await ask('Silent Night by Johnny Cash');
  assert.equal(queued[0]?.id, 'jcx1');
});

test('"Canadian Christmas": Canadian artists, Christmas songs only', async () => {
  const { engine, queued, airNext, ask } = setup({ month: 7 });
  await ask('Canadian Christmas');
  assert.equal(engine.label(), 'Canadian Christmas radio');
  await airNext();
  assert.deepEqual(queued.map((t) => t.id).sort(), ['brx1', 'brx2']);
});

test('Christmas only when asked: kept out of other runs even in the season; a Christmas run still plays it', () => {
  const santa = { id: 's1', title: 'Must Be Santa', artist: 'Bob Dylan', album: 'Christmas in the Heart' };
  const mk = (shaping) => {
    const p = new Picker({ subwave: {}, navidrome: {}, similar: {}, shaping: { christmasOffSeason: true, christmasSeason: '11-15..12-31', ...shaping } });
    p.now = () => new Date(2026, 11, 15); // December 15: in season
    return p;
  };
  const costello = { seed: { mode: 'artist', artist: 'Elvis Costello' } };
  assert.equal(mk({ christmasOnlyWhenAsked: false }).offSeason(costello, santa), false, 'in season, the default lets it in');
  assert.equal(mk({ christmasOnlyWhenAsked: true }).offSeason(costello, santa), true, 'only when asked: kept out');
  assert.equal(mk({ christmasOnlyWhenAsked: true }).offSeason({ seed: { mode: 'genre', genre: 'christmas', christmas: true } }, santa), false, 'a Christmas run plays it');
});

// ---------- a run for an artist we don't have ----------

test('missing artist: relatives first; genre fill searches the tags the relatives carry, not Deezer families', async () => {
  const s = (id, artist, genres) => ({ id, artist, title: id, artistId: `a-${artist}`, album: 'x', genres });
  const REL = {
    'Arcade Fire': [s('af1', 'Arcade Fire', ['Indie Rock']), s('af2', 'Arcade Fire', ['Indie Rock'])],
    Liars: [s('li1', 'Liars', ['Indie Rock', 'Post-Punk']), s('li2', 'Liars', ['Post-Punk'])],
    'The Kills': [s('k1', 'The Kills', ['Indie Rock']), s('k2', 'The Kills', ['Garage Rock'])],
  };
  const byGenre = {
    'Indie Rock': [s('ir1', 'Interpol', ['Indie Rock']), s('ir2', 'Wolf Parade', ['Indie Rock'])],
    'Post-Punk': [s('pp1', 'Gang of Four', ['Post-Punk'])],
    'Christian Rock': [s('cr1', 'Some Worship Band', ['Christian Rock'])],
    'Alternative Folk': [s('fo1', 'The Avett Brothers', ['Alternative Folk'])],
  };
  const searched = [];
  const navidrome = {
    findArtist: async (n) => (REL[n] ? { id: `a-${n}`, name: n } : null),
    topSongs: async (n) => REL[n] || [],
    artistSongs: async () => [],
    similarToArtist: async () => [],
    songsByGenre: async (g) => (searched.push(g), byGenre[g] || []),
    getSong: async () => null,
    genres: async () => [['Rock', 5000], ['Indie Rock', 300], ['Post-Punk', 60], ['Garage Rock', 40], ['Christian Rock', 20], ['Alternative Folk', 25]].map(([name, songs]) => ({ name, songs })),
  };
  const similar = {
    similarArtists: async () => Object.keys(REL).map((name, i) => ({ name, match: 0.9 - i * 0.1 })),
    borrowedGenres: async () => ({ from: 'artist', genres: [{ name: 'Alternative', n: 6 }, { name: 'Rock', n: 4 }] }),
  };
  const picker = new Picker({ subwave: { similarTracks: async () => ({ results: [] }) }, navidrome, similar, shaping: { defaultShare: 0.3, artistGap: 0, similarMinGenre: 0.3 } });
  const st = { seed: { mode: 'artist', artist: 'Yeah Yeah Yeahs', artistId: null, missing: true }, playedIds: [], recentArtists: [], queuedByUs: [], picks: { total: 0, seed: 0 } };
  const rel = new Set(Object.keys(REL));
  const artists = [];
  for (let i = 0; i < 6; i++) {
    const p = await picker.next(st);
    artists.push(p.track.artist);
    st.playedIds.push(p.track.id);
    st.picks.total += 1;
  }
  assert.ok(artists.every((a) => rel.has(a)), `six relatives' tracks before any fill: ${artists}`);
  assert.ok(!searched.includes('Christian Rock') && !searched.includes('Alternative Folk'), `searched ${searched}`);
  assert.ok(searched.includes('Indie Rock'));
  // Relatives used up: genre fill, from the relatives' own tags.
  const fill = await picker.next(st);
  assert.ok(['Interpol', 'Wolf Parade', 'Gang of Four'].includes(fill.track.artist), fill.track.artist);
});

test('a run on a stand-in leans toward the artist who was asked for', async () => {
  const s = (id, artist, genres) => ({ id, artist, title: id, artistId: `a-${artist}`, album: 'x', genres });
  // Bob Dylan radio, standing in for Lou Reed.
  const LIB = {
    'Bob Dylan': [s('bd1', 'Bob Dylan', ['Folk Rock']), s('bd2', 'Bob Dylan', ['Folk Rock', 'Rock'])],
    'Johnny Cash': [s('jc1', 'Johnny Cash', ['Country', 'Folk Rock'])],
    'Elvis Costello': [s('ec1', 'Elvis Costello', ['New Wave', 'Rock']), s('ec2', 'Elvis Costello', ['New Wave'])],
  };
  const navidrome = {
    findArtist: async (n) => (LIB[n] ? { id: `a-${n}`, name: n } : null),
    topSongs: async (n) => LIB[n] || [],
    artistSongs: async (id) => Object.values(LIB).flat().filter((t) => t.artistId === id),
    similarToArtist: async () => [],
    songsByGenre: async () => [],
    getSong: async () => null,
    genres: async () => [['Rock', 5000], ['Folk Rock', 200], ['Country', 400], ['New Wave', 150]].map(([name, songs]) => ({ name, songs })),
  };
  const rel = { 'Bob Dylan': [['Johnny Cash', 0.9], ['Elvis Costello', 0.6]], 'Lou Reed': [['Bob Dylan', 0.7], ['Elvis Costello', 0.8], ['David Bowie', 0.95]] };
  const similar = { similarArtists: async (n) => (rel[n] || []).map(([name, match]) => ({ name, match, via: ['deezer'] })) };
  const picker = new Picker({ subwave: { similarTracks: async () => ({ results: [] }) }, navidrome, similar, shaping: { defaultShare: 0.3, artistGap: 0, similarMinGenre: 0.3 } });
  const st = (leanTo) => ({ seed: { mode: 'artist', artist: 'Bob Dylan', artistId: 'a-Bob Dylan', leanTo }, playedIds: [], recentArtists: [], queuedByUs: [] });
  const plain = await picker.scoreCandidates(st(undefined));
  assert.equal(plain[0].artist, 'Johnny Cash', 'Dylan radio on its own: Cash is his closest relative');
  picker.clearCache();
  const leaned = await picker.scoreCandidates(st('Lou Reed'));
  assert.equal(leaned[0].artist, 'Elvis Costello', 'standing in for Lou Reed: Costello first');
});

test('no intros, skits or interludes; other artists’ tracks between 90 s and the cap; the requested artist uncapped', async () => {
  const { isFiller } = await import('../src/picker.js');
  assert.ok(isFiller({ title: 'Swordfish (intro)' }));
  assert.ok(isFiller({ title: 'Skit #2' }));
  assert.ok(isFiller({ title: 'Interlude' }));
  assert.ok(isFiller({ title: 'Some Album - Outro' }));
  assert.ok(!isFiller({ title: 'Intro' }), 'The xx’s "Intro" is a song');
  assert.ok(!isFiller({ title: 'Introspection' }));
  const picker = new Picker({ subwave: {}, navidrome: {}, similar: {}, shaping: { maxFillMinutes: 10 } });
  const st = { seed: { mode: 'artist', artist: 'Apollo 440' }, playedIds: [], recentArtists: [], queuedByUs: [] };
  const t = (artist, duration, title = 'x') => ({ id: `${artist}${duration}`, artist, title, duration });
  assert.ok(!picker.eligible(st, t('The Orb', 18 * 60)), 'an 18-minute live mix is not filler');
  assert.ok(picker.eligible(st, t('The Orb', 6 * 60)));
  assert.ok(!picker.eligible(st, t('John Travolta', 70)), 'too short');
  assert.ok(picker.eligible(st, t('Apollo 440', 13 * 60)), 'the requested artist runs long');
  assert.ok(picker.eligible(st, t('Apollo 440', 70)), 'and short');
  assert.ok(!picker.eligible(st, t('Apollo 440', 200, 'Electro Glide (intro)')), 'but not their intros');
  picker.shaping.maxFillMinutes = 0;
  assert.ok(picker.eligible(st, t('The Orb', 18 * 60)), '0 = no cap');
  picker.shaping.skipFiller = false;
  assert.ok(picker.eligible(st, t('Apollo 440', 200, 'Electro Glide (intro)')), 'skipping filler can be turned off');
});

test('one track per compilation per run; an artist’s own album is not held to it', async () => {
  const picker = new Picker({ subwave: {}, navidrome: {}, similar: {}, shaping: { maxFillMinutes: 10, artistGap: 0 } });
  const st = { seed: { mode: 'artist', artist: 'Apollo 440' }, playedIds: [], recentArtists: [], queuedByUs: [], fillDirs: { 'paul oakenfold/swordfish': 'lemon jelly' } };
  const t = (id, artist, path) => ({ id, artist, title: id, duration: 300, path });
  assert.ok(!picker.eligible(st, t('jj', 'Jan Johnston', 'Paul Oakenfold/Swordfish/01-03 - Unafraid.flac')), 'another cut from the soundtrack');
  assert.ok(picker.eligible(st, t('lj2', 'Lemon Jelly', 'Paul Oakenfold/Swordfish/01-09 - Other.flac')), 'the same artist again is the artist gap’s business');
  assert.ok(picker.eligible(st, t('orb', 'The Orb', 'The Orb/Live 93/01.flac')));
  assert.ok(picker.eligible(st, t('a440', 'Apollo 440', 'Paul Oakenfold/Swordfish/01-11 - x.flac')), 'the requested artist is never held back');
});

test('song radio spaces the requested song’s artist like anyone else; artist radio keeps its share', async () => {
  const picker = new Picker({ subwave: {}, navidrome: {}, similar: {}, shaping: { artistGap: 3 } });
  const t = { id: 'mrl2', artist: 'Macklemore & Ryan Lewis', title: 'Thrift Shop' };
  const song = { seed: { mode: 'song', artist: 'Macklemore & Ryan Lewis', trackId: 'mrl1' }, playedIds: [], recentArtists: ['Macklemore & Ryan Lewis'], queuedByUs: [] };
  assert.ok(!picker.eligible(song, t), 'just played: not again so soon');
  song.recentArtists = ['A', 'B', 'C', 'Macklemore & Ryan Lewis'];
  assert.ok(picker.eligible(song, t), 'back after the gap');
  const artist = { ...song, seed: { mode: 'artist', artist: 'Macklemore & Ryan Lewis' }, recentArtists: ['Macklemore & Ryan Lewis'] };
  assert.ok(picker.eligible(artist, t), 'artist radio: their share, not the gap');
});

test('the library is checked for an ordered artist every ARRIVAL_CHECK_MINUTES', () => {
  const picker = new Picker({ subwave: {}, navidrome: {}, similar: {}, shaping: { arrivalCheckMinutes: 3 } });
  const t0 = new Date('2026-12-18T17:00:00Z');
  picker.now = () => t0;
  const a = picker.checkSlot();
  picker.now = () => new Date(t0.getTime() + 2 * 60e3);
  assert.equal(picker.checkSlot(), a, 'same check within 3 minutes');
  picker.now = () => new Date(t0.getTime() + 4 * 60e3);
  assert.notEqual(picker.checkSlot(), a, 'a fresh look after 3');
  picker.shaping.arrivalCheckMinutes = 10;
  picker.now = () => t0;
  const b = picker.checkSlot();
  picker.now = () => new Date(t0.getTime() + 4 * 60e3);
  assert.equal(picker.checkSlot(), b, 'set to 10: not yet');
});

test('no relatives owned: the closest sound comes from MusicBrainz tags (post-punk), not Deezer families (Alternative → Avett)', async () => {
  const s = (id, artist, genres) => ({ id, artist, title: id, artistId: `a-${artist}`, album: 'x', genres, duration: 200 });
  const byGenre = {
    'Post-Punk': [s('jd1', 'Joy Division', ['Post-Punk']), s('th1', 'Talking Heads', ['Post-Punk', 'New Wave'])],
    'New Wave': [s('th1', 'Talking Heads', ['Post-Punk', 'New Wave'])],
    'Alternative Folk': [s('av1', 'The Avett Brothers', ['Alternative Folk'])],
  };
  let deezerAsked = false;
  const navidrome = {
    findArtist: async () => null,
    topSongs: async () => [],
    artistSongs: async () => [],
    similarToArtist: async () => [],
    songsByGenre: async (g) => byGenre[g] || [],
    getSong: async () => null,
    genres: async () => [['Rock', 5000], ['Post-Punk', 80], ['New Wave', 120], ['Alternative Folk', 25]].map(([name, songs]) => ({ name, songs })),
  };
  const similar = {
    similarArtists: async () => [], // none of their relatives on the shelves
    tags: async () => [{ name: 'post-punk', n: 9 }, { name: 'dance-punk', n: 4 }, { name: 'new wave', n: 3 }],
    borrowedGenres: async () => ((deezerAsked = true), { from: 'artist', genres: [{ name: 'Alternative', n: 6 }] }),
  };
  const picker = new Picker({ subwave: { similarTracks: async () => ({ results: [] }) }, navidrome, similar, shaping: { artistGap: 0, similarMinGenre: 0.3 } });
  const rows = await picker.scoreCandidates({ seed: { mode: 'artist', artist: 'Gang of Four', artistId: null, missing: true }, playedIds: [], recentArtists: [] }, { keepRejected: true });
  const ok = rows.filter((c) => c.accepted).map((c) => c.artist);
  assert.ok(ok.includes('Joy Division') && ok.includes('Talking Heads'), `${ok}`);
  assert.ok(!ok.includes('The Avett Brothers'));
  assert.equal(deezerAsked, false, 'Deezer families only when MusicBrainz has nothing that matches');
  assert.ok(rows.every((c) => c.why.includes('genre(musicbrainz)')));
});

test('style match is two-way: a seed tagged just "Jazz" doesn’t match Abbey Road’s 24 album tags', async () => {
  const s = (id, artist, genres) => ({ id, artist, title: id, artistId: `a-${artist}`, album: 'x', genres, duration: 200 });
  const ABBEY = ['Rock', 'Pop Rock', 'Pop', 'Classic Rock', 'Psychedelic', 'Psychedelic Rock', 'Merseybeat', 'Art Rock', 'Dance', 'Jazz', 'Psychedelic Pop', 'Art Pop', 'Progressive Pop', 'Ambient', 'Classical', 'Electronic', 'Britpop', 'Rock And Roll', 'Trance', 'Beat Music', 'House', 'Progressive', 'Hard Rock'];
  const OSCAR = [1, 2, 3].map((n) => s(`op${n}`, 'Oscar Peterson', ['Jazz']));
  const jazzPool = [s('beatles1', 'The Beatles', ABBEY), s('tb1', 'Tony Bennett', ['Vocal Jazz', 'Jazz', 'Traditional Pop']), s('sg1', 'St Germain', ['Jazz', 'Nu Jazz'])];
  const navidrome = {
    findArtist: async () => null,
    topSongs: async () => OSCAR,
    artistSongs: async () => OSCAR,
    similarToArtist: async () => jazzPool,
    songsByGenre: async (g) => (g === 'Jazz' ? jazzPool : []),
    getSong: async () => null,
    genres: async () => [['Rock', 6000], ['Pop', 4000], ['Jazz', 400], ['Vocal Jazz', 60], ['Traditional Pop', 80], ['Nu Jazz', 30], ...ABBEY.filter((g) => !['Rock', 'Pop', 'Jazz'].includes(g)).map((g) => [g, 300])].map(([name, songs]) => ({ name, songs })),
  };
  const picker = new Picker({ subwave: { similarTracks: async () => ({ results: [] }) }, navidrome, similar: { similarArtists: async () => [] }, shaping: { artistGap: 0, similarMinGenre: 0.3 } });
  const rows = await picker.scoreCandidates({ seed: { mode: 'artist', artist: 'Oscar Peterson', artistId: 'a-op' }, playedIds: [], recentArtists: [] }, { keepRejected: true });
  const by = Object.fromEntries(rows.map((c) => [c.artist, c]));
  assert.ok(by['Tony Bennett'].accepted, `Tony Bennett ${by['Tony Bennett'].genreScore}`);
  assert.ok(by['St Germain'].accepted);
  assert.ok(!by['The Beatles'].accepted, `The Beatles ${by['The Beatles'].genreScore}`);
});

test('a thin profile ("Jazz" alone) is filled out from MusicBrainz, and "Vocal Jazz" counts as jazz where "Rock" doesn’t', async () => {
  const s = (id, artist, genres) => ({ id, artist, title: id, artistId: `a-${artist}`, album: 'x', genres, duration: 200 });
  const OSCAR = [1, 2, 3].map((n) => s(`op${n}`, 'Oscar Peterson', ['Jazz']));
  const pool = [s('mo1', 'Midnight Oil', ['Rock', 'Jazz']), s('tb1', 'Tony Bennett', ['Vocal Jazz', 'Jazz', 'Traditional Pop']), s('mr1', 'Max Roach', ['Bebop', 'Jazz']), s('sg1', 'St Germain', ['Jazz', 'Nu Jazz'])];
  let searched = [];
  const navidrome = {
    findArtist: async () => null,
    topSongs: async () => OSCAR,
    artistSongs: async () => OSCAR,
    similarToArtist: async () => pool,
    songsByGenre: async (g) => (searched.push(g), []),
    getSong: async () => null,
    genres: async () => [['Rock', 6000], ['Pop', 4000], ['Jazz', 400], ['Vocal Jazz', 60], ['Traditional Pop', 80], ['Bebop', 40], ['Swing', 50], ['Cool Jazz', 30], ['Hard Bop', 25], ['Nu Jazz', 30]].map(([name, songs]) => ({ name, songs })),
  };
  const similar = { similarArtists: async () => [], tags: async () => [{ name: 'jazz', n: 14 }, { name: 'piano', n: 9 }, { name: 'bebop', n: 7 }, { name: 'swing', n: 6 }, { name: 'cool jazz', n: 3 }, { name: 'hard bop', n: 3 }] };
  const picker = new Picker({ subwave: { similarTracks: async () => ({ results: [] }) }, navidrome, similar, shaping: { artistGap: 0, similarMinGenre: 0.3 } });
  const rows = await picker.scoreCandidates({ seed: { mode: 'artist', artist: 'Oscar Peterson', artistId: 'a-op' }, playedIds: [], recentArtists: [] }, { keepRejected: true });
  const g = Object.fromEntries(rows.map((c) => [c.artist, c.genreScore]));
  for (const jazz of ['Max Roach', 'St Germain', 'Tony Bennett']) assert.ok(g[jazz] >= 0.3 && g[jazz] > g['Midnight Oil'], `${jazz} ${g[jazz]} vs Midnight Oil ${g['Midnight Oil']}`);
  assert.ok(g['Midnight Oil'] < 0.4, `Midnight Oil ${g['Midnight Oil']} (was 1.00, then 0.71)`);
  assert.ok(['Bebop', 'Swing'].some((x) => searched.includes(x)), `the fill searches his MusicBrainz genres too: ${searched}`);
});

test('era: picks far from the seed’s studio-album years fade; within 8 years, no change', async () => {
  const s = (id, artist, genres, year) => ({ id, artist, title: id, artistId: `a-${artist}`, album: 'x', genres, duration: 200, year });
  const OSCAR = [1, 2, 3].map((n) => s(`op${n}`, 'Oscar Peterson', ['Jazz'], 1959));
  const pool = [s('mo1', 'Midnight Oil', ['Rock', 'Jazz'], 1982), s('tb1', 'Tony Bennett', ['Vocal Jazz', 'Jazz', 'Traditional Pop'], 2006), s('bb1', 'Beastie Boys', ['Hip Hop', 'Jazz Rap', 'Jazz'], 1994), s('jb1', 'Jeff Beck', ['Jazz Fusion', 'Jazz', 'Rock'], 1975), s('nd1', 'Undated', ['Vocal Jazz', 'Jazz', 'Traditional Pop'], null), { ...s('bh1', 'Billie Holiday', ['Vocal Jazz', 'Jazz'], 1990), albumId: 'comp1' }];
  const navidrome = {
    findArtist: async () => null,
    topSongs: async () => OSCAR,
    artistSongs: async () => OSCAR,
    albumKind: async (id) => (id === 'comp1' ? { studio: false, typed: true, year: 1990 } : null),
    // Studio careers: the seed's (1959–64), Tony Bennett's (1952–2021), Midnight Oil's (1978–2022).
    studioYears: async (id) => ({ 'a-op': [1959, 1964], 'a-Tony Bennett': [1952, 1962, 2006, 2021], 'a-Midnight Oil': [1978, 1982, 2022] })[id] || [],
    similarToArtist: async () => pool,
    songsByGenre: async () => [],
    getSong: async () => null,
    genres: async () => [['Rock', 6000], ['Jazz', 400], ['Vocal Jazz', 60], ['Traditional Pop', 80], ['Hip Hop', 500], ['Jazz Rap', 20], ['Jazz Fusion', 40]].map(([name, songs]) => ({ name, songs })),
  };
  const picker = new Picker({ subwave: { similarTracks: async () => ({ results: [] }) }, navidrome, similar: { similarArtists: async () => [] }, shaping: { artistGap: 0, similarMinGenre: 0.3 } });
  const rows = await picker.scoreCandidates({ seed: { mode: 'artist', artist: 'Oscar Peterson', artistId: 'a-op' }, playedIds: [], recentArtists: [] }, { keepRejected: true });
  const by = Object.fromEntries(rows.map((c) => [c.artist, c]));
  assert.equal(by['Tony Bennett'].eraFactor, 1, 'a 2006 track, but a 1950s career: a contemporary');
  assert.equal(by['Undated'].eraFactor, 1, 'no year: no effect');
  assert.ok(by['Jeff Beck'].accepted, `Jeff Beck ${by['Jeff Beck'].genreScore}`);
  assert.ok(by['Midnight Oil'].eraFactor < 0.8 && by['Midnight Oil'].genreScore < by['Tony Bennett'].genreScore);
  assert.ok(!by['Beastie Boys'].accepted, `Beastie Boys ${by['Beastie Boys'].genreScore} (era ${by['Beastie Boys'].eraFactor})`);
  assert.equal(by['Billie Holiday'].eraFactor, 1, 'a 1990 compilation of 1950s jazz is not marked down');
  // Tony Bennett's 2006 Duets track: a contemporary by career, so not marked down.
  const tb2006 = (await picker.scoreCandidates({ seed: { mode: 'artist', artist: 'Oscar Peterson', artistId: 'a-op' }, playedIds: [], recentArtists: [] }, { keepRejected: true })).find((c) => c.artist === 'Tony Bennett');
  assert.equal(tb2006.eraFactor, 1);
  // Owning only his 2006 Duets, Lidarr's whole discography still shows a 1950s career.
  const owned = navidrome.studioYears;
  navidrome.studioYears = async (id) => (id === 'a-Tony Bennett' ? [2006] : owned(id));
  picker.lidarr = { configured: true, careerYears: async (name) => (name === 'Tony Bennett' ? [1952, 1962, 2006] : null) };
  picker.clearCache();
  const viaLidarr = (await picker.scoreCandidates({ seed: { mode: 'artist', artist: 'Oscar Peterson', artistId: 'a-op' }, playedIds: [], recentArtists: [] }, { keepRejected: true })).find((c) => c.artist === 'Tony Bennett');
  assert.equal(viaLidarr.eraFactor, 1, 'a contemporary by Lidarr’s discography');
  picker.lidarr = { configured: true, careerYears: async () => null }; // not in Lidarr: the library's albums
  picker.clearCache();
  const notTracked = (await picker.scoreCandidates({ seed: { mode: 'artist', artist: 'Oscar Peterson', artistId: 'a-op' }, playedIds: [], recentArtists: [] }, { keepRejected: true })).find((c) => c.artist === 'Tony Bennett');
  assert.ok(notTracked.eraFactor < 1, 'owning only Duets, and not in Lidarr: judged by 2006');
  navidrome.studioYears = owned;
  picker.lidarr = null;
  // A seed with no studio-album years (Robert Johnson): no era at all.
  const seedYears = navidrome.studioYears;
  navidrome.studioYears = async (id) => (id === 'a-rj' ? [] : seedYears(id));
  picker.clearCache();
  const none = await picker.scoreCandidates({ seed: { mode: 'artist', artist: 'Robert Johnson', artistId: 'a-rj' }, playedIds: [], recentArtists: [] }, { keepRejected: true });
  assert.ok(none.every((c) => c.eraFactor === 1));
});
