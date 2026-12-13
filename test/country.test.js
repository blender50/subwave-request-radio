import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Countries, countryFrom } from '../src/countries.js';
import { parseRules } from '../src/intent.js';
import { Engine } from '../src/engine.js';
import { Picker } from '../src/picker.js';
import { Store } from '../src/state.js';
import { setLevel } from '../src/log.js';

setLevel(process.env.LL || 'error');
const tmp = () => mkdtempSync(join(tmpdir(), 'srr-c-'));

// ---------- parsing ----------

const cases = [
  ['play some Canadian music', { kind: 'country', country: 'CA', countryName: 'Canadian', word: 'canadian' }],
  ['music from Canada', { kind: 'country', country: 'CA', countryName: 'Canadian', word: 'canada' }],
  ['CanCon please', { kind: 'country', country: 'CA', countryName: 'Canadian', word: 'cancon' }],
  ['something Australian', { kind: 'country', country: 'AU', countryName: 'Australian', word: 'australian' }],
  ['Aussie rock', { kind: 'country', country: 'AU', countryName: 'Australian', style: 'rock' }],
  ['British synth pop', { kind: 'country', country: 'GB', countryName: 'British', style: 'synth pop' }],
  ['Boards of Canada', { kind: 'name', name: 'Boards of Canada' }],
  ['Americana', { kind: 'name', name: 'Americana' }],
  ['Canadian football', { kind: 'name', name: 'Canadian football' }],
];
for (const [input, want] of cases) test(`rules: ${input}`, () => assert.deepEqual(parseRules(input), want));

// ---------- the country map ----------

test('countryFrom: country, else the region code, else nothing for a bare city', () => {
  assert.equal(countryFrom({ country: 'CA' }), 'CA');
  assert.equal(countryFrom({ area: { 'iso-3166-2-codes': ['CA-ON'] } }), 'CA');
  assert.equal(countryFrom({ area: { 'iso-3166-1-codes': ['AU'] } }), 'AU');
  assert.equal(countryFrom({ area: { name: 'Glasgow' } }), null);
});

function fakeMb(responses) {
  const calls = [];
  const fetch = async (url) => {
    calls.push(url);
    const r = responses(url, calls.length);
    if (r instanceof Error) throw r;
    return r;
  };
  return { fetch, calls };
}
const busy = () => Object.assign(new Error('503 busy'), { status: 503 });

test('map: MBID lookups, a busy server retried, name search only when every match agrees', async () => {
  const nd = {
    allArtists: async () => [
      { id: 'a1', name: 'Blue Rodeo', musicBrainzId: 'mb-br' },
      { id: 'a2', name: 'Air', musicBrainzId: 'mb-air' },
      { id: 'a3', name: 'Sarah Harmer' }, // no MBID: one exact match
      { id: 'a4', name: 'Nirvana' }, // no MBID: two exact matches, different countries
    ],
  };
  let airTries = 0;
  const { fetch } = fakeMb((url) => {
    if (url.includes('artist/mb-br')) return { country: 'CA', area: { name: 'Canada' } };
    if (url.includes('artist/mb-air')) return ++airTries < 2 ? busy() : { country: 'FR', area: { name: 'France' } };
    if (url.includes('Sarah%20Harmer')) return { artists: [{ name: 'Sarah Harmer', score: 100, country: 'CA' }, { name: 'Sarah Harmer Band', score: 80, country: 'US' }] };
    if (url.includes('Nirvana')) return { artists: [{ name: 'Nirvana', score: 100, country: 'US' }, { name: 'Nirvana', score: 100, country: 'GB' }] };
    throw new Error('unexpected ' + url);
  });
  const c = new Countries({ navidrome: nd, dataDir: tmp(), paceMs: 1, fetch });
  const s = await c.refresh();
  assert.equal(airTries, 2, 'retried after the 503');
  assert.equal(c.countryOf('Blue Rodeo'), 'CA');
  assert.equal(c.countryOf('Air'), 'FR');
  assert.equal(c.countryOf('Sarah Harmer'), 'CA');
  assert.equal(c.countryOf('Nirvana'), null, 'ambiguous: no guess');
  assert.deepEqual(c.artistsIn('CA').map((a) => a.name).sort(), ['Blue Rodeo', 'Sarah Harmer']);
  assert.equal(s.known, 3);
});

test('map: manual fixes win; a second build skips artists already known; removed artists drop out', async () => {
  const dir = tmp();
  let list = [{ id: 'a1', name: 'Air', musicBrainzId: 'mb-air' }, { id: 'a2', name: 'Feist', musicBrainzId: 'mb-feist' }];
  const nd = { allArtists: async () => list };
  const { fetch, calls } = fakeMb((url) => (url.includes('mb-air') ? { country: 'FR' } : { country: 'CA' }));
  let fixes = 'Air=GB';
  const c = new Countries({ navidrome: nd, dataDir: dir, paceMs: 1, fetch, overrides: () => fixes });
  await c.refresh();
  assert.equal(c.countryOf('Air'), 'GB');
  assert.deepEqual(c.artistsIn('GB').map((a) => a.name), ['Air']);
  fixes = '';
  assert.equal(c.countryOf('Air'), 'FR');
  const before = calls.length;
  list = [list[0]];
  const again = new Countries({ navidrome: nd, dataDir: dir, paceMs: 1, fetch }); // reloads countries.json
  await again.refresh();
  assert.equal(calls.length, before, 'nothing looked up twice');
  assert.equal(again.countryOf('Feist'), null, 'gone from the library');
});

// ---------- country radio ----------

const song = (id, artist, title, genres = ['Rock']) => ({ id, artist, title, artistId: `a-${artist}`, album: 'x', genres });
const CA = [
  ...[1, 2, 3].map((n) => song(`br${n}`, 'Blue Rodeo', `BR ${n}`, ['Country Rock'])),
  ...[1, 2, 3].map((n) => song(`th${n}`, 'The Tragically Hip', `TH ${n}`)),
  ...[1, 2, 3].map((n) => song(`sh${n}`, 'Sarah Harmer', `SH ${n}`, ['Folk'])),
];
const OTHER = [song('ac1', 'Alice in Chains', 'AIC 1'), song('am1', 'America', 'A Horse with No Name', ['Folk Rock'])];

function setup({ caArtists = ['Blue Rodeo', 'The Tragically Hip', 'Sarah Harmer'], queueAhead = 1, sounds = null } = {}) {
  const said = [];
  const queued = [];
  const upcoming = [];
  const all = [...CA, ...OTHER];
  const subwave = {
    nowPlaying: async () => ({ activeShow: { id: 'rr', name: 'Request Radio' } }),
    state: async () => ({ current: null, upcoming: [...upcoming] }),
    queueTrack: async (t) => (queued.push(t), upcoming.push({ subsonic_id: t.id, title: t.title, artist: t.artist }), { ok: true }),
    removeQueued: async () => ({ removed: false }),
    say: async (text) => said.push(text),
    // Sound-alikes of anything: an American track first, then Canadian ones.
    similarTracks: async () => ({ results: sounds || [{ id: 'ac1', similarity: 0.99 }, { id: 'th2', similarity: 0.97 }, { id: 'sh2', similarity: 0.96 }, { id: 'br1', similarity: 0.95 }] }),
  };
  const navidrome = {
    findArtist: async (n) => {
      const a = all.find((t) => t.artist.toLowerCase() === String(n).toLowerCase());
      return a ? { id: a.artistId, name: a.artist } : null;
    },
    findSong: async () => null,
    artistSongs: async (id) => all.filter((t) => t.artistId === id),
    getSong: async (id) => all.find((t) => t.id === id) || null,
    topSongs: async () => [],
    similarToArtist: async () => [],
    similarToSong: async () => [],
    genres: async () => [],
    songsByGenre: async () => [],
  };
  const countries = {
    artistsIn: (code) => (code === 'CA' ? caArtists.map((n) => ({ name: n, id: `a-${n}` })) : []),
    countryOf: (n) => (caArtists.includes(n) ? 'CA' : null),
  };
  const cfg = {
    show: 'Request Radio',
    llm: { url: '' },
    timing: { requestMatchTimeoutS: -1, statePollS: 10, queueAhead, jitLeadS: 150, stationDeadlineS: 120 },
    shaping: { defaultShare: 0.3, shareSteps: [0.15, 0.3, 0.5, 0.7, 1], songTopN: 8, songTopNSteps: [3, 5, 8], artistGap: 2, promptEvery: 0 },
  };
  const store = new Store(tmp());
  const picker = new Picker({ subwave, navidrome, similar: { similarArtists: async () => [] }, shaping: cfg.shaping, countries });
  const engine = new Engine({ cfg, store, subwave, navidrome, similar: {}, picker, countries });
  const airNext = async () => {
    const u = upcoming.shift();
    await engine.onWebhook({ event: 'track.play', sourceTrackId: u.subsonic_id, title: u.title, artist: u.artist, source: 'auto' });
  };
  return { engine, store, said, queued, airNext };
}

test('country request: Canadian radio, every pick Canadian, artists rotate, the DJ says so', async () => {
  const { engine, store, said, queued, airNext } = setup();
  await engine.onWebhook({ event: 'request.received', simulated: true, requestedBy: 'pat', text: 'play some Canadian music' });
  await engine.chain;
  assert.equal(engine.label(), 'Canadian radio');
  assert.equal(store.state.seed.mode, 'country');
  for (let i = 0; i < 6; i++) {
    await airNext();
    await engine.chain;
  }
  const artists = queued.map((t) => t.artist);
  assert.ok(artists.length >= 6);
  assert.ok(artists.every((a) => ['Blue Rodeo', 'The Tragically Hip', 'Sarah Harmer'].includes(a)), artists.join(', '));
  for (let i = 1; i < artists.length; i++) assert.notEqual(artists[i], artists[i - 1], 'no artist twice in a row');
  assert.ok(said.some((s) => /We're on Canadian radio now\. Thanks for the request, pat\./.test(s)), said.join(' | '));
  // The first pick has nothing before it to sound like; after that, Canadian sound-alikes are
  // chosen, and the American one (ac1) never is.
  const sources = readFileSync(store.events, 'utf8').trim().split('\n').map(JSON.parse).filter((e) => e.kind === 'queued');
  assert.ok(sources.some((e) => e.source === 'country:sound'), sources.map((e) => `${e.track.id}:${e.source}`).join(', '));
  assert.ok(!queued.some((t) => t.id === 'ac1'));
});

test('country with nothing in the library: the DJ says so and nothing changes', async () => {
  const { engine, store, said } = setup();
  await engine.onWebhook({ event: 'request.received', simulated: true, requestedBy: 'pat', text: 'some Swedish music' });
  await engine.chain;
  assert.equal(store.state.seed, null);
  await engine.onWebhook({ event: 'track.play', sourceTrackId: 'x', title: 'x', artist: 'x' });
  await engine.chain;
  assert.ok(said.some((s) => /not enough Swedish in the stacks/.test(s)), said.join(' | '));
});

test('a band named after a country wins when it is in the library', async () => {
  const { engine, store } = setup();
  await engine.onWebhook({ event: 'request.received', simulated: true, requestedBy: 'pat', text: 'play America' });
  await engine.chain;
  assert.equal(store.state.seed.mode, 'artist');
  assert.equal(store.state.seed.artist, 'America');
});

test('two slots filled at once: the second pick is not the same artist as the first (Blue Rodeo twice)', async () => {
  // Sound-alikes all point at Blue Rodeo first, as they did on air.
  const sounds = ['br1', 'br2', 'br3', 'th1', 'sh1'].map((id, i) => ({ id, similarity: 0.99 - i * 0.01 }));
  const { engine, queued, airNext } = setup({ queueAhead: 2, sounds });
  await engine.onWebhook({ event: 'request.received', simulated: true, requestedBy: 'pat', text: 'Canadian music' });
  await engine.chain;
  for (let i = 0; i < 5; i++) {
    await airNext();
    await engine.chain;
  }
  const artists = queued.map((t) => t.artist);
  assert.ok(artists.length >= 6, artists.join(', '));
  for (let i = 1; i < artists.length; i++) assert.notEqual(artists[i], artists[i - 1], artists.join(', '));
});
