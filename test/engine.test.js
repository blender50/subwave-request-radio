import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Engine, boothFits } from '../src/engine.js';
import { Picker } from '../src/picker.js';
import { Store } from '../src/state.js';
import { setLevel } from '../src/log.js';

setLevel(process.env.LL || 'error');

const song = (id, artist, title, artistId = artist, genres = ['Indie Pop', 'Rock']) => ({ id, artist, title, artistId, album: 'x', genres });
const FTP = [1, 2, 3, 4, 5, 6].map((n) => song(`ftp${n}`, 'Foster the People', `FTP ${n}`, 'a-ftp'));
const FILLER = [1, 2, 3].map((n) => song(`rage${n}`, 'Rage Against the Machine', `RATM ${n}`, 'a-ratm', ['Rock', 'Rap Metal']));
const SIM = [
  ...[1, 2, 3].map((n) => song(`mgmt${n}`, 'MGMT', `MGMT ${n}`, 'a-mgmt')),
  ...[1, 2, 3].map((n) => song(`phx${n}`, 'Phoenix', `PHX ${n}`, 'a-phx')),
  ...[1, 2, 3].map((n) => song(`pa${n}`, 'Passion Pit', `PP ${n}`, 'a-pp')),
];

function setup({ show: showName = 'Request Radio', hideQueue = false, dryRun = false, matchTimeout = -1, queueAhead = 1, current = null, ndOverrides = {}, swOverrides = {} } = {}) {
  const showRef = { name: showName };
  const said = [];
  const queued = [];
  const upcoming = [];
  const booth = []; // tracks the booth has queued for requests
  const removedIds = [];
  const subwave = {
    nowPlaying: async () => ({ activeShow: showRef.name ? { id: 'request-radio', name: showRef.name } : null }),
    state: async () => ({ current: typeof current === 'function' ? current() : current, upcoming: [...(hideQueue ? [] : upcoming), ...booth] }),
    queueTrack: async (t) => (queued.push(t), upcoming.push({ subsonic_id: t.id, title: t.title, artist: t.artist }), { ok: true }),
    removeQueued: async (id) => {
      const i = upcoming.findIndex((u) => u.subsonic_id === id);
      if (i < 0) return { removed: false, reason: 'not-queued' };
      upcoming.splice(i, 1);
      removedIds.push(id);
      return { removed: true };
    },
    say: async (text) => said.push(text),
    similarTracks: async () => ({ results: SIM.map((s, i) => ({ ...s, similarity: 0.95 - i * 0.01 })) }),
    ...swOverrides,
  };
  const navidrome = {
    findArtist: async (n) => (/foster/i.test(n) ? { id: 'a-ftp', name: 'Foster the People' } : /mgmt/i.test(n) ? { id: 'a-mgmt', name: 'MGMT' } : null),
    findSong: async (t) => [...FTP, ...SIM].find((s) => s.title.toLowerCase() === String(t).toLowerCase()) || null,
    topSongs: async (a) => [...FTP, ...SIM].filter((s) => s.artist === a).slice(0, 3),
    artistSongs: async (id) => [...FTP, ...SIM].filter((s) => s.artistId === id),
    similarToArtist: async () => [...FILLER, ...SIM],
    genres: async () => [{ value: 'Rock', songCount: 5000 }, { value: 'Indie Pop', songCount: 40 }, { value: 'Rap Metal', songCount: 30 }].map((g) => ({ name: g.value, songs: g.songCount })),
    songsByGenre: async (g) => [...FTP, ...SIM, ...FILLER].filter((s) => s.genres.includes(g)),
    similarToSong: async () => [],
    getSong: async (id) => [...FTP, ...SIM, ...FILLER].find((s) => s.id === id) || null,
    ...ndOverrides,
  };
  const similar = { enabled: true, similarArtists: async () => [{ name: 'MGMT', match: 0.9 }], similarTracks: async () => [] };
  const cfg = {
    dryRun,
    show: 'Request Radio',
    llm: { url: 'http://invalid', model: 'x', timeoutS: 1 },
    timing: { requestMatchTimeoutS: matchTimeout, statePollS: 10, queueAhead, jitLeadS: 150, stationDeadlineS: 120 },
    shaping: { defaultShare: 0.3, shareSteps: [0.15, 0.3, 0.5, 0.7, 1], songTopN: 8, songTopNSteps: [3, 5, 8, 12, 20], artistGap: 3, promptEvery: 0 },
  };
  const store = new Store(mkdtempSync(join(tmpdir(), 'srr-')));
  const picker = new Picker({ subwave, navidrome, similar, shaping: cfg.shaping });
  const engine = new Engine({ cfg, store, subwave, navidrome, similar, picker });
  // Air the next queued track.
  const airNext = async () => {
    const u = upcoming.shift();
    const t = queued.find((q) => q.title === u.title);
    await engine.onWebhook({ event: 'track.play', sourceTrackId: t.id, title: t.title, artist: t.artist, source: 'request' });
  };
  // Air a track the way a dry run sees it: SUB/WAVE plays something that isn't ours.
  const airOther = async (n) => engine.onWebhook({ event: 'track.play', sourceTrackId: `other${n}`, title: `Other ${n}`, artist: 'Someone', source: 'auto' });
  return { engine, store, said, queued, airNext, airOther, booth, upcoming, removedIds, showRef };
}

test('artist request seeds artist radio with ~30% share and no repeats', async () => {
  const { engine, store, said, queued, airNext } = setup();
  await engine.onWebhook({ event: 'request.received', simulated: true, requestedBy: 'alex', text: 'play Foster the People' });
  assert.equal(store.state.seed.mode, 'artist');
  assert.equal(queued[0].artist, 'Foster the People');
  for (let i = 0; i < 9; i++) await airNext();
  const ids = queued.map((q) => q.id);
  assert.equal(new Set(ids).size, ids.length, 'no repeats');
  const ftp = queued.filter((q) => q.artist === 'Foster the People').length;
  assert.ok(ftp >= 3 && ftp <= 5, `seed share near 30%, got ${ftp}/${queued.length}`);
  assert.match(said.join(' '), /Foster the People radio.*alex/i);
});

test('"just X" plays only that artist, then eases out when exhausted', async () => {
  const { engine, store, queued, said, airNext } = setup();
  await engine.onWebhook({ event: 'request.received', simulated: true, requestedBy: 'sam', text: 'just Foster the People' });
  assert.equal(store.state.share, 1);
  for (let i = 0; i < 7; i++) await airNext();
  assert.deepEqual(queued.slice(0, 6).map((q) => q.artist), Array(6).fill('Foster the People'));
  assert.notEqual(queued[6].artist, 'Foster the People');
  assert.match(said.join(' '), /whole Foster the People collection/);
  assert.equal(store.state.share, 0.3);
});

test('"even more" raises the share without reseeding', async () => {
  const { engine, store } = setup();
  await engine.onWebhook({ event: 'request.received', simulated: true, requestedBy: 'a', text: 'play Foster the People' });
  await engine.onWebhook({ event: 'request.received', simulated: true, requestedBy: 'a', text: 'even more' });
  assert.equal(store.state.share, 0.5);
  assert.equal(store.state.seed.artist, 'Foster the People');
});

test('song request plays the song, then sound-alikes from other artists', async () => {
  const { engine, store, queued, airNext } = setup();
  await engine.onWebhook({ event: 'request.received', simulated: true, requestedBy: 'a', text: 'FTP 2 by Foster the People' });
  assert.equal(store.state.seed.mode, 'song');
  assert.equal(queued[0].id, 'ftp2');
  await airNext();
  assert.notEqual(queued[1].artist, 'Foster the People');
});

test('missing artist falls back to the nearest library artist and says so', async () => {
  const { engine, store, said, airNext, queued } = setup();
  await engine.onWebhook({ event: 'request.received', simulated: true, requestedBy: 'jo', text: 'play Empire of the Sun' });
  await engine.poll(); // timeout is 0 → fallback
  await engine.chain;
  assert.equal(store.state.seed.artist, 'MGMT');
  await engine.poll();
  await engine.chain;
  await airNext();
  assert.match(said.join(' '), /can't find Empire of the Sun.*roll with MGMT/i);
  assert.ok(queued.length >= 1);
});

test('does nothing outside the show', async () => {
  const { engine, store, queued } = setup({ show: null });
  await engine.onWebhook({ event: 'request.received', simulated: true, requestedBy: 'a', text: 'play Foster the People' });
  assert.equal(store.state.seed, null);
  assert.equal(queued.length, 0);
});

test('polls do not pile up picks when /state does not list them yet', async () => {
  const { engine, queued } = setup({ hideQueue: true });
  await engine.onWebhook({ event: 'request.received', simulated: true, requestedBy: 'a', text: 'play Foster the People' });
  for (let i = 0; i < 5; i++) await engine.poll();
  await engine.chain;
  assert.equal(queued.length, 1, 'only QUEUE_AHEAD picks while ours is still fresh');
});

test('dry run: share follows picks, ~30% seed artist', async () => {
  const { engine, queued, airOther } = setup({ hideQueue: true, dryRun: true });
  await engine.onWebhook({ event: 'request.received', simulated: true, requestedBy: 'a', text: 'play Foster the People' });
  for (let i = 0; i < 9; i++) await airOther(i);
  assert.equal(queued.length, 10);
  const ftp = queued.filter((q) => q.artist === 'Foster the People').length;
  assert.ok(ftp >= 3 && ftp <= 4, `got ${ftp}/10 seed-artist picks`);
});

test('real request: booth plays the artist first, so our first pick is a similar artist', async () => {
  const { engine, queued } = setup();
  await engine.onWebhook({ event: 'request.received', requestedBy: 'a', text: 'play Foster the People' });
  assert.notEqual(queued[0].artist, 'Foster the People');
});

test('real song request: we do not queue the requested song again', async () => {
  const { engine, queued } = setup();
  await engine.onWebhook({ event: 'request.received', requestedBy: 'a', text: 'FTP 2 by Foster the People' });
  assert.notEqual(queued[0].id, 'ftp2');
});

test('announcement waits for the requested track; "up next" in between', async () => {
  const { engine, said, airOther } = setup();
  await engine.onWebhook({ event: 'request.received', requestedBy: 'alex', text: 'play Foster the People' });
  await airOther(1); // something already lined up plays first
  assert.match(said.at(-1), /Foster the People is coming up next.*alex/);
  assert.doesNotMatch(said.join(' '), /radio now/);
  // The booth's request track airs.
  await engine.onWebhook({ event: 'track.play', sourceTrackId: 'ftp9', title: 'Houdini', artist: 'Foster the People', source: 'request', requestedBy: 'alex' });
  assert.match(said.at(-1), /Foster the People radio now.*alex/);
});

test('if the request track airs straight away there is no "up next"', async () => {
  const { engine, said } = setup();
  await engine.onWebhook({ event: 'request.received', requestedBy: 'alex', text: 'play Foster the People' });
  await engine.onWebhook({ event: 'track.play', sourceTrackId: 'ftp9', title: 'Houdini', artist: 'Foster the People', source: 'request', requestedBy: 'alex' });
  assert.equal(said.length, 1);
  assert.match(said[0], /radio now/);
});

test('real request: no picks until the booth has queued the requested track', async () => {
  const { engine, queued, booth } = setup({ matchTimeout: 120, queueAhead: 2 });
  await engine.onWebhook({ event: 'request.received', requestedBy: 'alex', text: 'play Foster the People' });
  await engine.poll();
  await engine.chain;
  assert.equal(queued.length, 0, 'held while the booth is still working');
  booth.push({ title: 'Houdini', artist: 'Foster the People', requestedBy: 'alex', source: 'request' });
  await engine.poll();
  await engine.chain;
  assert.equal(queued.length, 1, 'queued once the request is in the queue');
  assert.notEqual(queued[0].artist, 'Foster the People');
});

test('steering requests do not hold the queue', async () => {
  const { engine, queued } = setup({ matchTimeout: 120 });
  await engine.onWebhook({ event: 'request.received', simulated: true, requestedBy: 'a', text: 'play Foster the People' });
  const before = queued.length;
  await engine.onWebhook({ event: 'request.received', requestedBy: 'a', text: 'even more' });
  await engine.poll();
  await engine.chain;
  assert.ok(queued.length >= before);
});

test('artist radio does not give up when similar artists run thin (Daft Punk case)', async () => {
  // Only one similar track known to Navidrome; the sidecar must fall back to sound-alikes / the artist's own tracks.
  const { engine, queued, airNext } = setup({ ndOverrides: { similarToArtist: async () => [SIM[0]] } });
  await engine.onWebhook({ event: 'request.received', requestedBy: 'a', text: 'play Foster the People' });
  for (let i = 0; i < 6; i++) await airNext();
  assert.ok(queued.length >= 6, `kept picking, got ${queued.length}`);
});

test('successor slot stays open for requests until just before the station deadline', async () => {
  let started = Date.now();
  const { engine, queued } = setup({ queueAhead: 2, current: () => ({ title: 'x', artist: 'y', duration: 300, startedAt: started }) });
  engine.cfg.timing.promoteRequests = false; // the hold only applies without promotion
  await engine.onWebhook({ event: 'request.received', simulated: true, requestedBy: 'a', text: 'play Foster the People' });
  assert.equal(queued.length, 1, 'only the next track while > 150s remain');
  started = Date.now() - 160e3; // 140s left
  await engine.poll();
  await engine.chain;
  assert.equal(queued.length, 2, 'successor filled before the station would');
});

test('generic-genre filler from Navidrome similar is rejected', async () => {
  const { engine, queued, airNext } = setup();
  await engine.onWebhook({ event: 'request.received', simulated: true, requestedBy: 'a', text: 'play Foster the People' });
  for (let i = 0; i < 8; i++) await airNext();
  assert.ok(!queued.some((q) => q.artist === 'Rage Against the Machine'), queued.map((q) => q.artist).join(', '));
});

test('no qualifying neighbours: one more of the requested artist, then hand back with a DJ line', async () => {
  const { engine, store, queued, said, airNext } = setup({
    ndOverrides: { similarToArtist: async () => FILLER, songsByGenre: async () => [], findArtist: async (n) => (/foster/i.test(n) ? { id: 'a-ftp', name: 'Foster the People' } : null) },
    swOverrides: { similarTracks: async () => ({ results: FILLER.map((s) => ({ ...s, similarity: 0.95 })) }) },
  });
  await engine.onWebhook({ event: 'request.received', simulated: true, requestedBy: 'a', text: 'play Foster the People' });
  for (let i = 0; i < 3; i++) await airNext().catch(() => {});
  assert.deepEqual(queued.map((q) => q.artist), ['Foster the People', 'Foster the People'], 'request + one more, no filler');
  assert.equal(store.state.seed, null, 'handed back to the station');
  assert.match(said.join(' '), /Foster the People — one of a kind.*regular rotation/);
});

test('hand-back line waits for the last of the artist\'s tracks to air', async () => {
  const { engine, said, airNext } = setup({
    queueAhead: 2,
    ndOverrides: { similarToArtist: async () => FILLER, songsByGenre: async () => [], findArtist: async (n) => (/foster/i.test(n) ? { id: 'a-ftp', name: 'Foster the People' } : null) },
    swOverrides: { similarTracks: async () => ({ results: [] }) },
  });
  await engine.onWebhook({ event: 'request.received', simulated: true, requestedBy: 'a', text: 'play Foster the People' });
  await airNext(); // first FTP airs; the second is still queued
  assert.doesNotMatch(said.join(' '), /one of a kind/);
  await airNext(); // the last FTP airs
  assert.match(said.at(-1), /one of a kind/);
});

test('sound-alikes without genre tags are looked up in Navidrome before scoring', async () => {
  const bare = SIM.map(({ id, title, artist }) => ({ id, title, artist, similarity: 0.9 })); // CLAP rows: no genres
  const { engine, queued, airNext } = setup({
    ndOverrides: { similarToArtist: async () => [], songsByGenre: async () => [] },
    swOverrides: { similarTracks: async () => ({ results: bare }) },
  });
  await engine.onWebhook({ event: 'request.received', simulated: true, requestedBy: 'a', text: 'play Foster the People' });
  for (let i = 0; i < 4; i++) await airNext();
  const others = queued.filter((q) => q.artist !== 'Foster the People');
  assert.ok(others.length >= 2, queued.map((q) => q.artist).join(', '));
  assert.ok(others.every((q) => q.genres?.includes('Indie Pop')), 'enriched with library tags');
});

test('untagged artist borrows genres from Deezer to find neighbours', async () => {
  const LOONY = [1, 2, 3].map((n) => ({ ...song(`ly${n}`, 'Loony', `LY ${n}`, 'a-ly'), genres: [] }));
  const SOUL = [1, 2].map((n) => song(`sade${n}`, 'Sade', `Sade ${n}`, 'a-sade', ['Contemporary R&B']));
  const all = [...LOONY, ...SOUL, ...FILLER];
  const { engine, queued, airNext } = setup({
    ndOverrides: {
      findArtist: async (n) => (/loony/i.test(n) ? { id: 'a-ly', name: 'Loony' } : null),
      topSongs: async () => [],
      artistSongs: async (id) => all.filter((s) => s.artistId === id),
      similarToArtist: async () => [],
      genres: async () => [{ name: 'Rock', songs: 5000 }, { name: 'Contemporary R&B', songs: 12 }, { name: 'Rap Metal', songs: 30 }],
      songsByGenre: async (g) => all.filter((s) => s.genres.includes(g)),
      getSong: async (id) => all.find((s) => s.id === id) || null,
    },
    swOverrides: { similarTracks: async () => ({ results: FILLER.map((s) => ({ ...s, similarity: 0.9 })) }) },
  });
  engine.picker.sim = { similarArtists: async () => [], borrowedGenres: async () => ({ from: 'artist', genres: [{ name: 'R&B', n: 3 }] }) };
  await engine.onWebhook({ event: 'request.received', simulated: true, requestedBy: 'a', text: 'play Loony' });
  for (let i = 0; i < 3; i++) await airNext().catch(() => {});
  assert.ok(queued.some((q) => q.artist === 'Sade'), queued.map((q) => q.artist).join(', '));
  assert.ok(!queued.some((q) => q.artist === 'Rage Against the Machine'));
});

test('borrowed genres: the rare family (R&B) decides, common pop alone does not qualify', async () => {
  const LOONY = [1, 2, 3].map((n) => ({ ...song(`ly${n}`, 'Loony', `LY ${n}`, 'a-ly'), genres: [] }));
  const RNB = [1, 2].map((n) => song(`jh${n}`, 'Jorja Smith', `JS ${n}`, 'a-js', ['Alternative R&B']));
  const BRIT = [1, 2].map((n) => song(`bl${n}`, 'Blur', `Blur ${n}`, 'a-blur', ['Britpop', 'Pop Rock']));
  const INDIE = [1, 2].map((n) => song(`ip${n}`, 'Feist', `Feist ${n}`, 'a-feist', ['Indie Pop']));
  const BECK = [1, 2].map((n) => song(`bk${n}`, 'Beck', `Beck ${n}`, 'a-beck', ['Alternative Hip Hop', 'Pop']));
  const all = [...LOONY, ...RNB, ...BRIT, ...INDIE, ...BECK];
  const { engine, queued, airNext } = setup({
    ndOverrides: {
      findArtist: async (n) => (/loony/i.test(n) ? { id: 'a-ly', name: 'Loony' } : null),
      topSongs: async () => [],
      artistSongs: async (id) => all.filter((s) => s.artistId === id),
      similarToArtist: async () => [],
      genres: async () => [
        { name: 'Alternative R&B', songs: 40 }, { name: 'Contemporary R&B', songs: 200 },
        { name: 'Hip Hop', songs: 400 }, { name: 'Alternative Hip Hop', songs: 30 }, { name: 'Pop', songs: 1500 }, { name: 'Indie Pop', songs: 900 },
        { name: 'Pop Rock', songs: 2000 }, { name: 'Britpop', songs: 300 }, { name: 'Rock', songs: 9000 },
      ],
      songsByGenre: async (g) => all.filter((s) => s.genres.includes(g)),
      getSong: async (id) => all.find((s) => s.id === id) || null,
    },
    swOverrides: { similarTracks: async () => ({ results: [...BRIT, ...INDIE, ...BECK].map((s) => ({ id: s.id, title: s.title, artist: s.artist, similarity: 0.9 })) }) },
  });
  engine.cfg.shaping.similarMinGenre = 0.28;
  engine.picker.sim = { similarArtists: async () => [], borrowedGenres: async () => ({ from: 'artist', genres: [{ name: 'R&B', n: 3 }, { name: 'Rap/Hip Hop', n: 1 }, { name: 'Pop', n: 1 }] }) };
  const rows = await (async () => {
    await engine.onWebhook({ event: 'request.received', simulated: true, requestedBy: 'a', text: 'play Loony' });
    return engine.picker.scoreCandidates(engine.st, { keepRejected: true });
  })();
  const byArtist = Object.fromEntries(rows.map((r) => [r.artist, r]));
  assert.ok(byArtist['Jorja Smith'].accepted, `R&B accepted (${byArtist['Jorja Smith'].genreScore.toFixed(2)})`);
  assert.ok(!byArtist['Blur'].accepted, `Britpop rejected (${byArtist['Blur'].genreScore.toFixed(2)})`);
  assert.ok(!byArtist['Feist'].accepted, `indie pop alone rejected (${byArtist['Feist'].genreScore.toFixed(2)})`);
  assert.ok(!byArtist['Beck'].accepted, `side genres only (hip hop + pop) rejected (${byArtist['Beck'].genreScore.toFixed(2)})`);
  if (byArtist['Beck'].genreScore >= 0.28) assert.equal(byArtist['Beck'].reason, 'misses main genre (R&B)');
  for (let i = 0; i < 2; i++) await airNext().catch(() => {});
  assert.ok(queued.some((q) => q.artist === 'Jorja Smith'), queued.map((q) => q.artist).join(', '));
});

test('librarian runs for UI runs and anonymous requests, not for test requests', async () => {
  const { engine } = setup();
  const seen = [];
  const origins = [];
  engine.librarian = { onSeed: async (a, o) => (seen.push(a), origins.push(o?.origin)) };
  await engine.onWebhook({ event: 'request.received', simulated: true, requestedBy: 'test', text: 'play MGMT' });
  assert.deepEqual(seen, [], '/simulate-request leaves Lidarr alone');
  await engine.uiSeed('Foster the People');
  assert.deepEqual(seen, ['Foster the People'], 'UI run (no requester) triggers it');
  assert.deepEqual(origins, ['operator'], 'and is marked as the operator\'s');
});

test('poor booth stand-in is overridden by a real relative of the requested artist', async () => {
  const { engine, store, said, booth } = setup({
    matchTimeout: 120,
    ndOverrides: { findArtist: async (n) => (/mgmt/i.test(n) ? { id: 'a-mgmt', name: 'MGMT' } : /foster/i.test(n) ? { id: 'a-ftp', name: 'Foster the People' } : null) },
  });
  // "Empire of the Sun" isn't in the library; the booth answers with Foster the People (not a relative).
  await engine.onWebhook({ event: 'request.received', requestedBy: 'jo', text: 'play Empire of the Sun' });
  booth.push({ title: 'FTP 1', artist: 'Foster the People', requestedBy: 'jo', source: 'request' });
  await engine.poll();
  await engine.chain;
  assert.equal(store.state.seed.artist, 'MGMT', 'run follows the real relative');
  await engine.onWebhook({ event: 'track.play', sourceTrackId: 'ftp1', title: 'FTP 1', artist: 'Foster the People', source: 'request', requestedBy: 'jo' });
  assert.match(said.at(-1), /can't find Empire of the Sun.*little Foster the People while I line up some MGMT/);
});

test('request behind our picks: our picks are removed so it plays next, then we refill behind it', async () => {
  const { engine, queued, booth, upcoming, removedIds } = setup({ queueAhead: 2, matchTimeout: 120 });
  await engine.onWebhook({ event: 'request.received', simulated: true, requestedBy: 'a', text: 'play Foster the People' });
  assert.equal(queued.length, 2, 'two of ours queued');
  // A listener asks for MGMT; the booth's track lands behind our two picks.
  await engine.onWebhook({ event: 'request.received', requestedBy: 'jo', text: 'play MGMT' });
  booth.push({ subsonic_id: 'mgmtX', title: 'Kids', artist: 'MGMT', requestedBy: 'jo', source: 'request' });
  await engine.poll();
  await engine.chain;
  assert.equal(removedIds.length, 2, 'both of ours removed');
  // Refilled behind the request, with a similar artist — not MGMT straight after the booth's MGMT.
  assert.equal(upcoming.length, 1);
  assert.notEqual(upcoming[0].artist, 'MGMT');
});

test('with promotion on, both slots fill at once so the station picker never gets one', async () => {
  const { engine, queued } = setup({ queueAhead: 2, current: () => ({ title: 'x', artist: 'y', duration: 300, startedAt: new Date().toISOString() }) });
  await engine.onWebhook({ event: 'request.received', simulated: true, requestedBy: 'a', text: 'play Foster the People' });
  assert.equal(queued.length, 2);
});

test('show end: our unplayed picks are removed so they do not spill into the next show', async () => {
  const { engine, queued, removedIds, showRef, store } = setup({ queueAhead: 2 });
  await engine.onWebhook({ event: 'request.received', simulated: true, requestedBy: 'a', text: 'play Foster the People' });
  assert.equal(queued.length, 2);
  showRef.name = 'Side Two';
  await engine.poll();
  await engine.chain;
  assert.equal(removedIds.length, 2);
  assert.equal(store.state.showActive, false);
  assert.equal(queued.length, 2, 'nothing new queued after the show ended (same poll, stale state)');
  await engine.poll();
  await engine.chain;
  assert.equal(queued.length, 2, 'nor on later polls');
  assert.equal(store.state.seed, null);
});

test('asks for requests after N quiet music tracks, then 2N and 4N, then waits for a request; talk breaks and repeats do not count', async () => {
  const { engine, said, airOther } = setup();
  engine.cfg.shaping.promptEvery = 6;
  const asks = () => said.filter((s) => /Requests are open|request line's open|What do you want to hear/.test(s)).length;
  for (let i = 1; i <= 5; i++) {
    await airOther(i);
    await engine.onWebhook({ event: 'track.play', title: 'Station ID', artist: 'DJ' }); // no source track
    await airOther(i); // same track again
  }
  assert.equal(asks(), 0, 'five music tracks: not yet');
  await airOther(6);
  assert.equal(asks(), 1, 'sixth music track: ask once');
  for (let i = 7; i <= 11; i++) await airOther(i);
  assert.equal(asks(), 1);
  await airOther(12);
  assert.equal(asks(), 2);
  // Then less often: the third ask at 24, and none after that however long the quiet lasts.
  for (let i = 13; i <= 23; i++) await airOther(i);
  assert.equal(asks(), 2, 'not at 18');
  await airOther(24);
  assert.equal(asks(), 3, 'third ask at 24');
  for (let i = 25; i <= 80; i++) await airOther(i);
  assert.equal(asks(), 3, 'quiet until a request');
  // A request starts the count again.
  await engine.onWebhook({ event: 'request.received', simulated: true, requestedBy: 'jo', text: 'play Foster the People' });
  await engine.chain;
  for (let i = 81; i <= 86; i++) await airOther(i);
  // (Worded for the run now on: "You're on Foster the People radio…".)
  assert.equal(engine.st.quietAsks, 1, 'six quiet tracks after the request: ask again');
  assert.ok(said.some((l) => /Foster the People radio/.test(l)));
});

test('request prompts rotate and never repeat back to back', async () => {
  const { requestPrompt } = await import('../src/engine.js');
  const lines = [1, 2, 3, 4, 5, 6].map((n) => requestPrompt('Loony radio', n));
  for (let i = 1; i < lines.length; i++) assert.notEqual(lines[i], lines[i - 1]);
  assert.ok(lines.every((l) => /Loony radio/i.test(l)));
  assert.match(requestPrompt('Loony radio', 5), /^Loony radio rolls on/);
  assert.notEqual(requestPrompt(null, 1), requestPrompt(null, 2));
});

test('a run started from the web UI replaces the old run\'s queued picks and announces when it airs', async () => {
  const { engine, queued, upcoming, removedIds, said, airNext } = setup({ queueAhead: 2 });
  await engine.onWebhook({ event: 'request.received', simulated: true, requestedBy: 'a', text: 'play Foster the People' });
  assert.equal(upcoming.length, 2, 'old run has two queued');
  const saidBefore = said.length;
  await engine.uiSeed('MGMT');
  await engine.chain;
  assert.equal(removedIds.length, 2, 'old picks removed');
  assert.equal(upcoming[0].artist, 'MGMT', 'new run plays right after the current song');
  assert.ok(!said.slice(saidBefore).some((l) => /MGMT radio/.test(l)), 'not announced before it airs');
  await airNext(); // MGMT's first track goes on air
  assert.match(said.slice(saidBefore).join(' '), /We're on MGMT radio now/);
  assert.ok(queued.filter((q) => q.artist === 'MGMT').length >= 1);
});

test('a run started from the web UI is credited as a studio pick, never as a listener request', async () => {
  const { engine, said, airNext } = setup({ queueAhead: 2 });
  engine.cfg.operatorName = 'Sam';
  await engine.uiSeed('MGMT');
  await engine.chain;
  await airNext();
  const line = said.join(' ');
  assert.match(line, /Sam in the studio picked MGMT\. We're on MGMT radio now\./);
  assert.doesNotMatch(line, /Thanks for the request, Sam/);
});

test('without an operator name, a web UI run has no credit', async () => {
  const { engine, said, airNext } = setup({ queueAhead: 2 });
  await engine.uiSeed('MGMT');
  await engine.chain;
  await airNext();
  assert.match(said.join(' '), /^We're on MGMT radio now\. Keep the requests coming\./);
});

// ---------- SUB/WAVE 1.36 queue edits: rows have a qid, /state a queueRev ----------

// Upgrade setup()'s fake station to 1.36: every row gets a qid (and source), /state carries the
// queue's revision, and move / qid-delete behave like routes/dj.ts (409 'queue-changed' on a stale rev).
function v136(ctx, { moveRoute = true, staleOnce = false } = {}) {
  const { engine, upcoming, booth, removedIds } = ctx;
  const sw = engine.sw;
  let n = 0;
  const rows = () => [...upcoming, ...booth];
  const tag = () => {
    for (const r of rows()) {
      if (!r.qid) r.qid = `q${++n}`;
      if (r.requestedBy === undefined) r.requestedBy = 'studio'; // what queueTrack pushes; station picks set null
      if (!r.source) r.source = r.requestedBy === 'studio' ? 'operator' : r.requestedBy ? 'request' : 'ai';
    }
  };
  const rev = () => (tag(), rows().map((r) => r.qid).join(','));
  const moves = [];
  const plainState = sw.state;
  sw.state = async () => ({ ...(await plainState()), upcoming: (tag(), rows()), queueRev: rev() });
  let stale = staleOnce;
  sw.moveQueued = async (qid, to, expectRev) => {
    if (!moveRoute) return { ok: false, unsupported: true };
    if (stale || expectRev !== rev()) {
      stale = false;
      return { ok: false, reason: 'queue-changed', queueRev: rev() };
    }
    moves.push({ qid, to });
    for (const list of [upcoming, booth]) {
      const i = list.findIndex((r) => r.qid === qid);
      if (i >= 0) upcoming.unshift(list.splice(i, 1)[0]);
    }
    return { ok: true, moved: true, queueRev: rev(), upcoming: rows() };
  };
  sw.removeQueued = async (id, { qid = null, expectRev = null } = {}) => {
    if (expectRev && expectRev !== rev()) return { removed: false, reason: 'queue-changed', queueRev: rev() };
    for (const list of [upcoming, booth]) {
      const i = qid ? list.findIndex((r) => r.qid === qid) : list.findIndex((r) => r.subsonic_id === id);
      if (i >= 0) {
        list.splice(i, 1);
        removedIds.push(id);
        return { removed: true, queueRev: rev(), upcoming: rows() };
      }
    }
    return { removed: false, reason: 'not-queued' };
  };
  return { moves };
}

test('1.36: a request that starts a run is moved to play next, and our earlier run\'s picks make way', async () => {
  const ctx = setup({ queueAhead: 2, matchTimeout: 120 });
  const { moves } = v136(ctx);
  const { engine, upcoming, booth, removedIds } = ctx;
  await engine.onWebhook({ event: 'request.received', simulated: true, requestedBy: 'a', text: 'play Foster the People' });
  await engine.poll(); // gives the Foster picks their queue row ids
  const oldRows = upcoming.map((u) => u.qid);
  await engine.onWebhook({ event: 'request.received', requestedBy: 'jo', text: 'play MGMT' });
  booth.push({ subsonic_id: 'mgmtX', title: 'Kids', artist: 'MGMT', requestedBy: 'jo', source: 'request' });
  await engine.poll();
  await engine.chain;
  assert.equal(moves.length, 1, 'one move');
  assert.equal(moves[0].to, 'next');
  assert.equal(upcoming[0].title, 'Kids', 'the request plays next');
  assert.equal(removedIds.length, 2, 'the Foster run\'s two picks came out');
  assert.ok(oldRows.length === 2 && !upcoming.some((u) => oldRows.includes(u.qid)), 'the old run\'s rows are gone');
});

test('1.36: a stale queue revision is retried once against the new order', async () => {
  const ctx = setup({ queueAhead: 2, matchTimeout: 120 });
  const { moves } = v136(ctx, { staleOnce: true });
  const { engine, upcoming, booth, removedIds } = ctx;
  await engine.onWebhook({ event: 'request.received', simulated: true, requestedBy: 'a', text: 'play Foster the People' });
  await engine.onWebhook({ event: 'request.received', requestedBy: 'jo', text: 'play MGMT' });
  booth.push({ subsonic_id: 'mgmtX', title: 'Kids', artist: 'MGMT', requestedBy: 'jo', source: 'request' });
  await engine.poll();
  await engine.chain;
  assert.equal(moves.length, 1);
  assert.equal(upcoming[0].title, 'Kids');
});

test('1.36 without the move route: falls back to removing our picks ahead of the request', async () => {
  const ctx = setup({ queueAhead: 2, matchTimeout: 120 });
  v136(ctx, { moveRoute: false });
  const { engine, booth, removedIds } = ctx;
  await engine.onWebhook({ event: 'request.received', simulated: true, requestedBy: 'a', text: 'play Foster the People' });
  await engine.onWebhook({ event: 'request.received', requestedBy: 'jo', text: 'play MGMT' });
  booth.push({ subsonic_id: 'mgmtX', title: 'Kids', artist: 'MGMT', requestedBy: 'jo', source: 'request' });
  await engine.poll();
  await engine.chain;
  assert.equal(removedIds.length, 2, 'both of ours removed');
  assert.equal(engine.moveUnsupported, true, 'remembered for next time');
});

test('1.36: clearing our picks removes our row, never a listener\'s request for the same track', async () => {
  const ctx = setup({ queueAhead: 2 });
  v136(ctx);
  const { engine, upcoming } = ctx;
  await engine.onWebhook({ event: 'request.received', simulated: true, requestedBy: 'a', text: 'play Foster the People' });
  const ours = upcoming[0];
  // A listener asked for the very same track, and their row sits first: the bare DELETE would take it.
  upcoming.unshift({ subsonic_id: ours.subsonic_id, title: ours.title, artist: ours.artist, requestedBy: 'jo', source: 'request' });
  await engine.uiSeed('MGMT');
  await engine.chain;
  assert.ok(upcoming.some((r) => r.requestedBy === 'jo' && r.subsonic_id === ours.subsonic_id), 'the listener\'s row is still queued');
  assert.ok(!upcoming.some((r) => r.qid === ours.qid), 'our row is gone');
});

test('1.36: a request queued behind the station\'s own pick jumps it, and the pick is dropped (the Aerosmith case)', async () => {
  const ctx = setup({ queueAhead: 2, matchTimeout: 120 });
  v136(ctx);
  const { engine, upcoming, removedIds } = ctx;
  // Open for requests: nothing of ours queued, the station's picker has the next slot.
  upcoming.push({ subsonic_id: 'st1', title: 'Voodoo Medicine Man', artist: 'Aerosmith', requestedBy: null });
  await engine.onWebhook({ event: 'request.received', requestedBy: 'steve', text: 'play MGMT' });
  // In SUB/WAVE's queue, rows stand in the order they were added: the booth's track is in before our picks.
  upcoming.push({ subsonic_id: 'mgmtX', title: 'Kids', artist: 'MGMT', requestedBy: 'steve', source: 'request' });
  await engine.poll();
  await engine.chain;
  // The run starts on the request, so the station's pick is taken out before the booth's track
  // even lands (or jumped and dropped, if it was already there): either way the request plays next.
  assert.equal(upcoming[0].title, 'Kids', 'the request plays next');
  assert.deepEqual(removedIds, ['st1'], 'the station pick it jumped is gone');
  assert.ok(!upcoming.some((u) => u.artist === 'Aerosmith'));
  assert.ok(upcoming.length >= 2, 'our run fills in behind the request');
});

test('1.36: a mood request the booth handles still plays next, but the station\'s pick stays', async () => {
  const ctx = setup({ queueAhead: 2, matchTimeout: 120 });
  const { moves } = v136(ctx);
  const { engine, upcoming, booth, removedIds } = ctx;
  upcoming.push({ subsonic_id: 'st1', title: 'Voodoo Medicine Man', artist: 'Aerosmith', requestedBy: null });
  await engine.onWebhook({ event: 'request.received', requestedBy: 'jo', text: "I'd love something mellow for a rainy morning while I make coffee and read" });
  booth.push({ subsonic_id: 'mellow1', title: 'Teardrop', artist: 'Massive Attack', requestedBy: 'jo', source: 'request' });
  await engine.poll();
  await engine.chain;
  assert.equal(moves.length, 1);
  assert.equal(upcoming[0].title, 'Teardrop', 'the request plays next');
  assert.equal(removedIds.length, 0, 'nothing dropped: no run follows a mood request');
  assert.equal(upcoming[1].artist, 'Aerosmith', 'the station pick just plays one slot later');
});

test('1.36: another listener\'s request ahead is never jumped or dropped', async () => {
  const ctx = setup({ queueAhead: 2, matchTimeout: 120 });
  const { moves } = v136(ctx);
  const { engine, upcoming, booth, removedIds } = ctx;
  upcoming.push({ subsonic_id: 'pat1', title: 'Song for Pat', artist: 'Someone', requestedBy: 'pat', source: 'request' });
  await engine.onWebhook({ event: 'request.received', requestedBy: 'jo', text: 'play MGMT' });
  booth.push({ subsonic_id: 'mgmtX', title: 'Kids', artist: 'MGMT', requestedBy: 'jo', source: 'request' });
  await engine.poll();
  await engine.chain;
  assert.equal(moves.length, 0, 'nothing of ours or the station\'s was ahead');
  assert.equal(removedIds.length, 0);
  assert.equal(upcoming[0].requestedBy, 'pat', 'first come, first served between listeners');
});

test("the booth's track answers a description: song radio on it, no apology, no Lidarr lookup for the phrase", async () => {
  const COFFEE = { id: 'cs1', title: 'Coffee Stain', artist: 'Sarah Harmer', artistId: 'a-sh', album: 'You Were Here' };
  const { engine, store, said, booth } = setup({
    matchTimeout: 120,
    ndOverrides: {
      findArtist: async (n) => (/^sarah harmer$/i.test(n) ? { id: 'a-sh', name: 'Sarah Harmer' } : null),
      findSong: async (t) => (/^coffee stain$/i.test(t) ? COFFEE : null),
    },
  });
  const gaps = [];
  engine.librarian = { onSeed: async (a, o) => gaps.push([a, o?.wanted]) };
  await engine.onWebhook({ event: 'request.received', requestedBy: 'steve', text: 'could you play that Sarah Harmer song about coffee' });
  booth.push({ subsonic_id: 'cs1', title: 'Coffee Stain', artist: 'Sarah Harmer', requestedBy: 'steve', source: 'request' });
  await engine.poll();
  await engine.chain;
  assert.equal(store.state.seed?.mode, 'song');
  assert.equal(store.state.seed?.title, 'Coffee Stain');
  await engine.onWebhook({ event: 'track.play', sourceTrackId: 'cs1', title: 'Coffee Stain', artist: 'Sarah Harmer', source: 'request', requestedBy: 'steve' });
  assert.ok(!said.some((l) => /can't find/i.test(l)), `no apology: ${said.join(' | ')}`);
  assert.ok(!gaps.some(([a, w]) => /song about/i.test(a) || /song about/i.test(w || '')), 'Lidarr never asked for the phrase');
});

test('boothFits: song words and artist, a name inside a description, or a plain artist name', () => {
  const item = { title: 'Coffee Stain', artist: 'Sarah Harmer' };
  assert.equal(boothFits({ kind: 'song', title: 'Coffee', artist: 'Sarah Harmer' }, 'Coffee', item), 'song');
  assert.equal(boothFits({ kind: 'song', title: 'Coffee', artist: 'Feist' }, 'Coffee', item), null, 'other artist');
  assert.equal(boothFits({ kind: 'song', title: 'Black Coffee', artist: 'Sarah Harmer' }, 'Black Coffee', item), null, 'not every word');
  assert.equal(boothFits({ kind: 'name', name: 'that Sarah Harmer song about coffee' }, 'that Sarah Harmer song about coffee', item), 'song');
  assert.equal(boothFits({ kind: 'name', name: 'Sarah Harmer' }, 'Sarah Harmer', item), 'artist');
  assert.equal(boothFits({ kind: 'name', name: 'Empire of the Sun' }, 'Empire of the Sun', item), null, 'a real stand-in');
  assert.equal(boothFits({ kind: 'name', name: 'harmer' }, 'harmer', item), null, 'part of a name is not the artist');
});

test('two requests from one listener a minute apart: the booth track goes to the right one, and the newer run wins', async () => {
  const COFFEE = { id: 'cs1', title: 'Coffee Stain', artist: 'Sarah Harmer', artistId: 'a-sh' };
  const MOON = { id: 'mm1', title: 'My Moon My Man', artist: 'Feist', artistId: 'a-feist' };
  const { engine, store, said, booth } = setup({
    matchTimeout: 120,
    ndOverrides: {
      findArtist: async (n) => (/^sarah harmer$/i.test(n) ? { id: 'a-sh', name: 'Sarah Harmer' } : /^feist$/i.test(n) ? { id: 'a-feist', name: 'Feist' } : null),
      // "Coffee" fits two Sarah Harmer songs, so it isn't found; "My Moon My Man" is.
      findSong: async (t) => (/^coffee stain$/i.test(t) ? COFFEE : /^my moon my man$/i.test(t) ? MOON : null),
    },
  });
  const gaps = [];
  engine.librarian = { onSeed: async (a) => gaps.push(a) };
  await engine.onWebhook({ event: 'request.received', requestedBy: 'Stereo Steve', text: 'play Coffee by Sarah Harmer' });
  assert.equal(store.state.pending.at(-1).state, 'miss-waiting');
  await engine.onWebhook({ event: 'request.received', requestedBy: 'Stereo Steve', text: 'play My Moon My Man by Feist' });
  assert.equal(store.state.seed.title, 'My Moon My Man');
  // The booth answers the Feist request first: it isn't the coffee request's stand-in.
  booth.push({ subsonic_id: 'mm1', title: 'My Moon My Man', artist: 'Feist', requestedBy: 'Stereo Steve', source: 'request' });
  await engine.poll();
  await engine.chain;
  assert.equal(store.state.seed.title, 'My Moon My Man', 'still the Feist run');
  assert.equal(store.state.pending.find((p) => /coffee/i.test(p.text)).state, 'superseded', 'the older request stops waiting');
  // The booth's coffee track turns up later: it plays, but doesn't take the run back.
  booth.push({ subsonic_id: 'cs1', title: 'Coffee Stain', artist: 'Sarah Harmer', requestedBy: 'Stereo Steve', source: 'request' });
  await engine.poll();
  await engine.chain;
  assert.equal(store.state.seed.title, 'My Moon My Man');
  assert.ok(!said.some((l) => /can't find/i.test(l)), `no apology: ${said.join(' | ')}`);
  assert.ok(!gaps.includes('Sarah Harmer') || gaps.indexOf('Sarah Harmer') < gaps.indexOf('Feist'), 'no gap lookup from a mix-up after the Feist run');
});

test('boothRowFor: a row that answers the request wins over one that answers the same listener\'s other request', () => {
  const { engine, store } = setup();
  const coffee = { requestedBy: 'Stereo Steve', intent: { kind: 'song', title: 'Coffee', artist: 'Sarah Harmer' }, wanted: 'Sarah Harmer', state: 'miss-waiting', at: 1 };
  const feist = { requestedBy: 'Stereo Steve', intent: { kind: 'song', title: 'My Moon My Man', artist: 'Feist' }, state: 'hit', at: 2, answer: { mode: 'song', id: 'mm1', title: 'My Moon My Man', artist: 'Feist' } };
  store.state.pending = [coffee, feist];
  const rows = [
    { subsonic_id: 'mm1', title: 'My Moon My Man', artist: 'Feist', requestedBy: 'Stereo Steve' },
    { subsonic_id: 'cs1', title: 'Coffee Stain', artist: 'Sarah Harmer', requestedBy: 'Stereo Steve' },
  ];
  assert.equal(engine.boothRowFor(coffee, rows)?.title, 'Coffee Stain');
  assert.equal(engine.boothRowFor(feist, rows)?.title, 'My Moon My Man');
  assert.equal(engine.boothRowFor(coffee, rows.slice(0, 1)), null, 'only the Feist row: not the coffee request\'s');
});

test('a superseded request\'s booth track is not moved ahead of the newer run, and a web-UI run never claims a booth track', async () => {
  const { engine, store } = setup({ queueAhead: 2 });
  const moves = [];
  engine.sw.moveQueued = async (qid, to) => (moves.push([qid, to]), { ok: true, queueRev: 'r2', upcoming: [] });
  // Tonight's queue: the Feist run's two picks, then the booth's stand-in for the superseded Shawn
  // Colvin request. The operator ("Stereo Steve") shares the listener's name.
  store.state.seed = { mode: 'artist', artist: 'Feist', at: 2, sid: 's2' };
  store.state.queuedByUs = [
    { id: 'f1', title: 'Mushaboom', artist: 'Feist', at: Date.now(), seedSid: 's2' },
    { id: 'f2', title: 'Inside and Out', artist: 'Feist', at: Date.now(), seedSid: 's2' },
  ];
  store.state.pending = [
    { requestedBy: 'Stereo Steve', text: 'play Shawn Colvin', intent: { kind: 'name', name: 'Shawn Colvin' }, wanted: 'Shawn Colvin', at: 1, state: 'superseded', awaitBooth: false, viaBooth: true },
    { requestedBy: 'Stereo Steve', text: 'play Feist', intent: { kind: 'name', name: 'Feist' }, at: 2, state: 'hit', awaitBooth: false, viaBooth: false, studio: true, answer: { mode: 'artist', artist: 'Feist' } },
  ];
  const state = {
    queueRev: 'r1',
    upcoming: [
      { qid: 'q1', subsonic_id: 'f1', title: 'Mushaboom', artist: 'Feist', requestedBy: 'studio', source: 'operator' },
      { qid: 'q2', subsonic_id: 'f2', title: 'Inside and Out', artist: 'Feist', requestedBy: 'studio', source: 'operator' },
      { qid: 'q3', subsonic_id: 'sp1', title: 'Mellon Collie and the Infinite Sadness', artist: 'The Smashing Pumpkins', requestedBy: 'Stereo Steve', source: 'request' },
    ],
  };
  await engine.promoteRequests(state);
  assert.deepEqual(moves, [], 'the stand-in stays behind the Feist run');
});

test('Start run also removes the station\'s leftover automatic picks (never a request or a hand-queued track); status says up next until the run airs', async () => {
  const ctx = setup({ queueAhead: 3 });
  v136(ctx);
  const { engine, upcoming, removedIds, store } = ctx;
  // The previous show's pick is waiting, behind a listener's request and a track queued by hand.
  upcoming.push(
    { subsonic_id: 'tdc', title: 'The Dark Canuck', artist: 'The Tragically Hip', requestedBy: null },
    { subsonic_id: 'req1', title: 'Song for Pat', artist: 'Someone', requestedBy: 'pat', source: 'request' },
    { subsonic_id: 'hand1', title: 'Hand Picked', artist: 'Op', requestedBy: 'studio', source: 'operator' },
  );
  await engine.uiSeed('Foster the People');
  await engine.chain;
  assert.ok(removedIds.includes('tdc'), 'the station pick made way');
  assert.ok(!removedIds.includes('req1') && !removedIds.includes('hand1'), 'the request and the hand-queued track stay');
  assert.equal(engine.status().airing, 'up-next', 'not on air yet');
  const first = store.state.queuedByUs[0];
  await engine.onWebhook({ event: 'track.play', sourceTrackId: first.id, title: first.title, artist: first.artist, source: 'operator', requestedBy: 'studio' });
  assert.equal(engine.status().airing, 'on-air');
});

test('inside a run, a station pick that slips in is taken out and the slot refilled; a row the mixer holds is tried once', async () => {
  const ctx = setup({ queueAhead: 2 });
  v136(ctx);
  const { engine, upcoming, removedIds, store } = ctx;
  await engine.uiSeed('Foster the People');
  await engine.chain;
  assert.equal(store.state.queuedByUs.length, 2);
  // The station's picker, which started before the run, delivers a pick.
  upcoming.push({ subsonic_id: 'vh1', title: 'Best of Both Worlds', artist: 'Van Halen', requestedBy: null });
  await engine.poll();
  await engine.chain;
  assert.ok(removedIds.includes('vh1'), 'taken out');
  assert.ok(!upcoming.some((u) => u.subsonic_id === 'vh1'));
  // One the mixer won't give back: tried once, then left alone.
  let tries = 0;
  const plain = engine.sw.removeQueued;
  engine.sw.removeQueued = async (id, o) => (id === 'held1' ? (tries++, { removed: false, reason: 'committed' }) : plain(id, o));
  upcoming.unshift({ subsonic_id: 'held1', title: 'Held', artist: 'Station', requestedBy: null });
  await engine.poll();
  await engine.chain;
  await engine.poll();
  await engine.chain;
  assert.equal(tries, 1, 'not retried every poll');
});

test('Start run for an artist not in the library: no wait for a booth that isn\'t coming, and "on order" when Lidarr has it', async () => {
  const { engine, said, store } = setup({
    matchTimeout: 120,
    ndOverrides: { findArtist: async () => null, findSong: async () => null },
  });
  engine.picker.libraryArtistsLike = async () => []; // nothing like him on the shelves
  engine.librarian = { onSeed: async () => {}, inLidarr: async (n) => /robert johnson/i.test(n) };
  const t0 = Date.now();
  await engine.uiSeed('Robert Johnson');
  await engine.chain;
  assert.ok(Date.now() - t0 < 5000, 'straight away, not after REQUEST_MATCH_TIMEOUT_S');
  assert.equal(store.state.pending.at(-1).state, 'fallback');
  await engine.flushAnnouncements?.();
  const all = [...said, ...(store.state.announcements || [])].join(' | ');
  assert.match(all, /Robert Johnson is on order/);
  assert.doesNotMatch(all, /Can't find Robert Johnson/);
});

test('"can\'t find" becomes "on order" if Lidarr got the artist between the request and the line airing', async () => {
  const { engine, said, booth } = setup({
    matchTimeout: 120,
    ndOverrides: { findArtist: async (n) => (/mgmt/i.test(n) ? { id: 'a-mgmt', name: 'MGMT' } : /foster/i.test(n) ? { id: 'a-ftp', name: 'Foster the People' } : null) },
  });
  let inLidarr = false; // the librarian adds the artist while the booth's stand-in is queued
  engine.librarian = { onSeed: async () => { inLidarr = true; }, inLidarr: async (n) => inLidarr && /empire of the sun/i.test(n) };
  await engine.onWebhook({ event: 'request.received', requestedBy: 'pete', text: 'play Empire of the Sun' });
  booth.push({ title: 'FTP 1', artist: 'Foster the People', requestedBy: 'pete', source: 'request' });
  await engine.poll();
  await engine.chain;
  await engine.onWebhook({ event: 'track.play', sourceTrackId: 'ftp1', title: 'FTP 1', artist: 'Foster the People', source: 'request', requestedBy: 'pete' });
  assert.match(said.at(-1), /Empire of the Sun is on order and not in the stacks yet, so here's a little Foster the People while I line up some MGMT/);
});

test('a run ends after RUN_MAX_MINUTES without a new request or steer (0 = never); steering keeps it going', async () => {
  const { engine, store } = setup({ queueAhead: 1 });
  engine.cfg.shaping.runMaxMinutes = 30;
  await engine.onWebhook({ event: 'request.received', simulated: true, requestedBy: 'a', text: 'play Foster the People' });
  assert.ok(store.state.seed);
  store.state.heldAnnouncement = null; // the run is on air
  store.state.seed.at = Date.now() - 20 * 60e3;
  await engine.poll();
  await engine.chain;
  assert.ok(store.state.seed, '20 minutes: still on');
  store.state.seed.at = Date.now() - 40 * 60e3;
  engine.applyAdjust('more', 'a'); // a steer just now
  await engine.poll();
  await engine.chain;
  assert.ok(store.state.seed, 'steered just now: still on');
  store.state.seed.touched = Date.now() - 31 * 60e3;
  await engine.poll();
  await engine.chain;
  assert.equal(store.state.seed, null, 'ended');
  assert.match((store.state.announcements || []).join(' '), /That's our Foster the People radio stretch\. Requests are open/);
  engine.cfg.shaping.runMaxMinutes = 0;
  await engine.onWebhook({ event: 'request.received', simulated: true, requestedBy: 'a', text: 'play Foster the People' });
  store.state.heldAnnouncement = null;
  store.state.seed.at = Date.now() - 600 * 60e3;
  await engine.poll();
  await engine.chain;
  assert.ok(store.state.seed, '0: never ends');
});

test('a poor stand-in still in the queue is taken out: the run on the closest relative answers the request', async () => {
  const ctx = setup({
    queueAhead: 2,
    matchTimeout: 120,
    ndOverrides: { findArtist: async (n) => (/mgmt/i.test(n) ? { id: 'a-mgmt', name: 'MGMT' } : /foster/i.test(n) ? { id: 'a-ftp', name: 'Foster the People' } : null) },
  });
  v136(ctx);
  const { engine, store, said, upcoming, removedIds } = ctx;
  await engine.onWebhook({ event: 'request.received', requestedBy: 'pete', text: 'play Empire of the Sun' });
  // The booth answers with an unrelated artist; its row is waiting in the queue.
  upcoming.push({ subsonic_id: 'vm1', title: 'Whatever Happened to P.J. Proby', artist: 'Van Morrison', requestedBy: 'pete', source: 'request' });
  await engine.poll();
  await engine.chain;
  assert.equal(store.state.seed.artist, 'MGMT', 'the run is on the closest relative');
  assert.ok(removedIds.includes('vm1'), 'the stand-in is gone');
  // The run's first MGMT track airs: no "here's a little Van Morrison".
  const first = store.state.queuedByUs[0];
  await engine.onWebhook({ event: 'track.play', sourceTrackId: first.id, title: first.title, artist: first.artist, source: 'operator', requestedBy: 'studio' });
  const all = [...said, ...(store.state.announcements || [])].join(' | ');
  assert.match(all, /can't find Empire of the Sun in the stacks, but maybe we can roll with MGMT/);
  assert.doesNotMatch(all, /Van Morrison/);
});

test('a request for an artist we lack becomes a set in their vein, centred on them; they join it once they land', async () => {
  let landed = false;
  const { engine, store, said } = setup({
    queueAhead: 2,
    ndOverrides: {
      findArtist: async (n) => (/mgmt/i.test(n) ? { id: 'a-mgmt', name: 'MGMT' } : /phoenix/i.test(n) ? { id: 'a-phx', name: 'Phoenix' } : /foster/i.test(n) && landed ? { id: 'a-ftp', name: 'Foster the People' } : null),
      findSong: async () => null,
    },
  });
  // Relatives we own (Deezer): MGMT and Phoenix.
  engine.picker.libraryArtistsLike = async () => [{ id: 'a-mgmt', name: 'MGMT', match: 0.9, via: 'deezer' }, { id: 'a-phx', name: 'Phoenix', match: 0.8, via: 'deezer' }, { id: 'a-pp', name: 'Passion Pit', match: 0.7, via: 'deezer' }];
  // The listener misspells them; Deezer knows the proper name.
  engine.picker.canonicalName = async (n) => (/foster/i.test(n) ? 'Foster the People' : n);
  const ordered = [];
  engine.librarian = { onSeed: async (name) => ordered.push(name), inLidarr: async (n) => n === 'Foster the People' };
  await engine.uiSeed("Foster the People's");
  await engine.chain;
  const seed = store.state.seed;
  assert.deepEqual([seed.mode, seed.artist, seed.missing], ['artist', 'Foster the People', true], 'centred on the requested artist');
  assert.equal(engine.label(), 'Foster the People radio');
  assert.ok(store.state.queuedByUs.length >= 1);
  assert.ok(store.state.queuedByUs.every((q) => ['MGMT', 'Phoenix', 'Passion Pit'].includes(q.artist)), 'picks from their relatives');
  assert.deepEqual(ordered, ['Foster the People'], 'Lidarr gets the proper name');
  // The run's first pick airs: the DJ says what it is.
  const first = store.state.queuedByUs[0];
  await engine.onWebhook({ event: 'track.play', sourceTrackId: first.id, title: first.title, artist: first.artist, source: 'operator', requestedBy: 'studio' });
  // Lidarr has them (on order): the line says so, and offers a set in their vein.
  const heard = [...said, ...(store.state.announcements || [])].join(' | ');
  assert.match(heard, /Foster the People is on order and not in the stacks yet, so here's a set in that vein/);
  assert.doesNotMatch(heard, /roll with|line up|'s's|People's/);
  // Lidarr's download lands: the next picks include them, starting with one of theirs.
  landed = true;
  engine.picker.now = () => new Date(Date.now() + 11 * 60e3); // past the 10-minute check
  store.state.queuedByUs = [];
  const pick = await engine.picker.next(store.state);
  assert.equal(pick.track.artist, 'Foster the People', 'they open the next stretch');
  assert.equal(store.state.seed.artistId, 'a-ftp');
});

test('a run built on one relative plays the requested artist once, when they land, and says so', async () => {
  let landed = false;
  const { engine, store, said } = setup({
    queueAhead: 2,
    ndOverrides: {
      findArtist: async (n) => (/mgmt/i.test(n) ? { id: 'a-mgmt', name: 'MGMT' } : /foster/i.test(n) && landed ? { id: 'a-ftp', name: 'Foster the People' } : null),
      findSong: async () => null,
    },
  });
  engine.picker.libraryArtistsLike = async () => [{ id: 'a-mgmt', name: 'MGMT', match: 0.9, via: 'deezer' }]; // one relative: no set in their vein
  engine.picker.canonicalName = async (n) => n;
  engine.librarian = { onSeed: async () => {}, inLidarr: async () => true };
  await engine.uiSeed('Foster the People');
  await engine.chain;
  assert.equal(store.state.seed?.artist, 'MGMT');
  assert.equal(store.state.seed.awaiting?.artist, 'Foster the People');
  // Lidarr's download lands: the next pick is theirs, once, and the DJ says so when it airs.
  store.state.seed.awaiting = { artist: 'Foster the People', who: 'Platter Pete' };
  // As for a listener's request: the run's stand-in line is held until its first track airs.
  store.state.announcements = [];
  said.length = 0;
  store.state.heldAnnouncement = { text: "Foster the People is on order and not in the stacks yet, so let's roll with MGMT for now.", who: 'Platter Pete', mode: 'artist', artist: 'MGMT' };
  landed = true;
  engine.picker.now = () => new Date(Date.now() + 11 * 60e3);
  await engine.chain;
  store.state.queuedByUs = [];
  await engine.tick('test');
  await engine.chain;
  const ours = store.state.queuedByUs.filter((x) => x.artist === 'Foster the People');
  assert.equal(ours.length, 1, 'theirs, once (then their share)');
  assert.ok(!store.state.seed.awaiting);
  // The run is theirs now: Foster the People radio, the same run (set list) carrying on. A stand-in
  // line still waiting ("…roll with MGMT for now") is dropped: the arrival line replaces it.
  assert.equal(store.state.heldAnnouncement, null);
  assert.equal(store.state.seed.artist, 'Foster the People');
  assert.equal(engine.label(), 'Foster the People radio');
  assert.equal(store.state.picks.seed, 1, 'their arrival counts as their first play; the next pick is a relative');
  const q = ours[0];
  assert.equal(store.state.queuedByUs.find((x) => x.id === q.id)?.keep, true, 'marked as a request answer');
  await engine.onWebhook({ event: 'track.play', sourceTrackId: q.id, title: q.title, artist: q.artist, source: 'operator', requestedBy: 'studio' });
  await engine.flushAnnouncements?.();
  assert.match([...said, ...(store.state.announcements || [])].join(' | '), /Foster the People just came into the stacks, so here's the one you asked for, Platter Pete\. We'll stay with Foster the People a while\./);
  assert.doesNotMatch([...said, ...(store.state.announcements || [])].join(' | '), /roll with MGMT/);
});

test('set lists: the booth track and our picks in order, station picks left out; saved as a playlist; auto-saved when the run ends', async () => {
  const made = [];
  const { engine, store, airNext, airOther } = setup({
    ndOverrides: { createPlaylist: async (name, ids, opts) => (made.push({ name, ids, opts }), `pl${made.length}`) },
  });
  engine.cfg.playlists = { autoSave: false, public: true, minTracks: 2 };
  await engine.onWebhook({ event: 'request.received', simulated: true, requestedBy: 'alex', text: 'play Foster the People' });
  await engine.chain;
  // The booth's track for alex's request, then a station pick, then ours.
  await engine.onWebhook({ event: 'track.play', sourceTrackId: 'booth1', title: 'Pumped Up Kicks', artist: 'Foster the People', source: 'request', requestedBy: 'alex' });
  await airOther(1);
  await airNext();
  await airNext();
  const run = engine.runs()[0];
  assert.equal(run.label, 'Foster the People radio');
  assert.equal(run.who, 'alex');
  assert.ok(run.onAir);
  assert.equal(run.tracks[0].id, 'booth1');
  assert.equal(run.tracks.length, 3);
  assert.ok(!run.tracks.some((t) => t.id === 'other1'), 'station pick left out');

  const saved = await engine.saveRun(run.sid);
  assert.equal(made[0].name.startsWith('Foster the People radio · alex · '), true, made[0].name);
  assert.deepEqual(made[0].ids, run.tracks.map((t) => t.id));
  assert.equal(made[0].opts.isPublic, true);
  assert.equal(saved.count, 3);

  // Auto-save: the next request ends this run; one more track aired since the manual save, so it
  // isn't skipped... but it was saved already, so auto-save leaves it alone.
  engine.cfg.playlists.autoSave = true;
  await airNext();
  await engine.onWebhook({ event: 'request.received', simulated: true, requestedBy: 'sam', text: 'play MGMT' });
  await engine.chain;
  await new Promise((r) => setImmediate(r));
  assert.equal(made.length, 1, 'a run saved by hand is not saved again automatically');
  const [now, prev] = engine.runs();
  assert.equal(now.label, 'MGMT radio');
  assert.ok(prev.endedAt && !prev.onAir);
  // Air until MGMT's run has two tracks of its own (FTP picks queued before the request may air first).
  for (let i = 0; i < 6 && engine.runs()[0].tracks.length < 2; i++) await airNext();
  assert.equal(engine.runs()[0].tracks.length, 2);
  // MGMT's run ends with the show; it is saved automatically.
  store.reset();
  engine.closeRuns();
  await new Promise((r) => setImmediate(r));
  assert.equal(made.length, 2);
  assert.ok(made[1].name.startsWith('MGMT radio · sam'), made[1].name);
  assert.equal(engine.runs().length, 2, 'set lists outlive a show reset');
});

test('no relatives owned: a stand-in that does not fit the sound makes way for something that does', async () => {
  const ctx = setup({
    queueAhead: 2,
    matchTimeout: 120,
    ndOverrides: { findArtist: async (n) => (/mgmt/i.test(n) ? { id: 'a-mgmt', name: 'MGMT' } : null) },
  });
  v136(ctx);
  const { engine, store, said, upcoming, removedIds } = ctx;
  engine.picker.libraryArtistsLike = async () => []; // none of Macklemore's relatives on the shelves
  engine.picker.canonicalName = async (n) => n;
  const real = engine.picker.scoreCandidates.bind(engine.picker);
  // Macklemore's sound, as the library has it: MGMT fits; William Shatner doesn't.
  engine.picker.scoreCandidates = async (st, o) => (st.seed.missing ? [{ id: 'mgmt1', artist: 'MGMT', artistId: 'a-mgmt', accepted: true, score: 1 }] : real(st, o));
  await engine.onWebhook({ event: 'request.received', requestedBy: 'pete', text: 'play Macklemore' });
  upcoming.push({ subsonic_id: 'ws1', title: 'Common People', artist: 'William Shatner', requestedBy: 'pete', source: 'request' });
  await engine.poll();
  await engine.chain;
  assert.equal(store.state.seed.artist, 'MGMT', 'the closest sound we own');
  assert.equal(store.state.seed.leanTo, 'Macklemore');
  assert.ok(removedIds.includes('ws1'), 'Shatner taken out');
  const first = store.state.queuedByUs[0];
  await engine.onWebhook({ event: 'track.play', sourceTrackId: first.id, title: first.title, artist: first.artist, source: 'operator', requestedBy: 'studio' });
  const all = [...said, ...(store.state.announcements || [])].join(' | ');
  assert.match(all, /can't find Macklemore in the stacks, but maybe we can roll with MGMT/);
  assert.doesNotMatch(all, /Shatner/);
});

test('a missed artist goes by their own spelling ("eminem" → "Eminem"), not a different name', async () => {
  const { sameSpelling } = await import('../src/engine.js');
  assert.ok(sameSpelling('eminem', 'Eminem'));
  assert.ok(sameSpelling("Yeah Yeah Yeah's", 'Yeah Yeah Yeahs'));
  assert.ok(sameSpelling('Macklemoore', 'Macklemore'));
  assert.ok(!sameSpelling('Holiday', 'Billie Holiday'));
  assert.ok(!sameSpelling('eminem', 'Kendrick Lamar'));
  const { engine, store, said } = setup({ ndOverrides: { findArtist: async (n) => (/mgmt/i.test(n) ? { id: 'a-mgmt', name: 'MGMT' } : null), findSong: async () => null } });
  engine.picker.canonicalName = async (n) => (/eminem/i.test(n) ? 'Eminem' : n);
  engine.picker.libraryArtistsLike = async () => [{ id: 'a-mgmt', name: 'MGMT', match: 0.9, via: 'deezer' }];
  const asked = [];
  engine.librarian = { onSeed: async (name) => asked.push(name), inLidarr: async () => false };
  await engine.uiSeed('eminem');
  await engine.chain;
  assert.equal(store.state.seed.artist, 'MGMT');
  assert.deepEqual(asked, ['Eminem'], 'Lidarr and Suggestions get "Eminem"');
  const first = store.state.queuedByUs[0];
  await engine.onWebhook({ event: 'track.play', sourceTrackId: first.id, title: first.title, artist: first.artist, source: 'operator', requestedBy: 'studio' });
  const all = [...said, ...(store.state.announcements || [])].join(' | ');
  assert.match(all, /can't find Eminem in the stacks/);
  assert.doesNotMatch(all, /eminem/);
});

test('a late answer to an earlier request keeps its place when a newer request clears the old run', async () => {
  const ctx = setup({ queueAhead: 2, matchTimeout: 120 });
  v136(ctx);
  const { engine, store, upcoming, booth, removedIds } = ctx;
  await engine.onWebhook({ event: 'request.received', simulated: true, requestedBy: 'pete', text: 'play Foster the People' });
  await engine.poll();
  // The first of the run's two picks is the earlier request's artist, just landed (Eminem's "Without Me").
  const answer = store.state.queuedByUs[0];
  answer.keep = true;
  await engine.onWebhook({ event: 'request.received', requestedBy: 'pete', text: 'play MGMT' });
  booth.push({ subsonic_id: 'mgmtX', title: 'Kids', artist: 'MGMT', requestedBy: 'pete', source: 'request' });
  await engine.poll();
  await engine.chain;
  assert.equal(upcoming[0].title, 'Kids', 'the new request plays next');
  assert.ok(!removedIds.includes(answer.id), 'the late answer stays');
  assert.ok(upcoming.some((u) => u.subsonic_id === answer.id));
  assert.equal(removedIds.length, 1, 'the other old pick made way');
  assert.ok(store.state.queuedByUs.some((q) => q.id === answer.id && q.keep));
});

test('the booth ends a request as no-match: fall back at once, not after REQUEST_MATCH_TIMEOUT_S', async () => {
  let log = [];
  const { engine, store } = setup({
    queueAhead: 2,
    matchTimeout: 120,
    ndOverrides: { findArtist: async (n) => (/mgmt/i.test(n) ? { id: 'a-mgmt', name: 'MGMT' } : null), findSong: async () => null },
    swOverrides: { recentRequests: async () => log },
  });
  engine.picker.libraryArtistsLike = async () => [{ id: 'a-mgmt', name: 'MGMT', match: 0.9, via: 'deezer' }];
  engine.picker.canonicalName = async (n) => n;
  engine.librarian = { onSeed: async () => {}, inLidarr: async () => false };
  await engine.onWebhook({ event: 'request.received', requestedBy: 'Platter Pete', text: 'play Eminem' });
  await engine.poll();
  await engine.chain;
  assert.equal(store.state.pending.at(-1).state, 'miss-waiting', 'still waiting: the booth is working on it');
  assert.equal(store.state.seed, null);
  // The booth records its answer: nothing in the library.
  log = [{ t: new Date().toISOString(), requester: 'Platter Pete', text: 'play Eminem', status: 'resolved', outcome: 'no-match' }];
  await engine.poll();
  await engine.chain;
  assert.equal(store.state.seed?.artist, 'MGMT', 'the run starts now, two minutes early');
  // A refusal by the booth's repeat cooldown is the same: nothing is coming.
  log = [{ t: new Date().toISOString(), requester: 'Platter Pete', text: 'play Eminem again', status: 'resolved', outcome: 'matched', pickSource: 'direct:cooldown' }];
  await engine.onWebhook({ event: 'request.received', requestedBy: 'Platter Pete', text: 'play Eminem again' });
  await engine.poll();
  await engine.chain;
  assert.notEqual(store.state.pending.at(-1).state, 'miss-waiting', 'a cooldown refusal ends the wait too');
  // Someone else's no-match, or an older one, doesn't count.
  log = [{ t: new Date(Date.now() - 3600e3).toISOString(), requester: 'Platter Pete', text: 'play Beck', outcome: 'no-match' }, { t: new Date().toISOString(), requester: 'jo', text: 'play Beck', outcome: 'no-match' }];
  await engine.onWebhook({ event: 'request.received', requestedBy: 'Platter Pete', text: 'play Beck' });
  await engine.poll();
  await engine.chain;
  assert.equal(store.state.pending.at(-1).state, 'miss-waiting');
});

test('"play Frank Sinatra": a well-known artist we lack is a miss for him, not CAKE’s song "Frank Sinatra"', async () => {
  const cake = { id: 'cake1', title: 'Frank Sinatra', artist: 'CAKE', artistId: 'a-cake', genres: ['Alternative'] };
  const { engine, store } = setup({
    matchTimeout: 120,
    ndOverrides: { findArtist: async () => null, findSong: async (t) => (/frank sinatra/i.test(t) ? cake : null) },
  });
  engine.librarian = { onSeed: async () => {}, inLidarr: async () => false };
  engine.picker.artistInfo = async (n) => (/frank sinatra/i.test(n) ? { name: 'Frank Sinatra', fans: 4_000_000 } : /holiday/i.test(n) ? { name: 'Holiday', fans: 300 } : null);
  await engine.onWebhook({ event: 'request.received', requestedBy: 'Jazzy Jeff', text: 'play Frank Sinatra' });
  await engine.chain;
  assert.notEqual(store.state.seed?.mode, 'song', 'not song radio on CAKE');
  const p = store.state.pending.at(-1);
  assert.equal(p.state, 'miss-waiting', 'a miss for Frank Sinatra, waiting on the booth');
  assert.equal(p.intent.artistLike, true);
  // Asked for the song by name, it's the song.
  assert.equal((await engine.resolve({ kind: 'name', name: 'Frank Sinatra', songOnly: true }))?.title, 'Frank Sinatra');
  // An obscure act that shares a title doesn't take over: "Holiday" (300 fans) is still a title lookup.
  assert.equal(await engine.knownArtist('Holiday'), false);
  // "Some Frank Sinatra" never matches a title, even without Deezer.
  engine.picker.artistInfo = async () => null;
  assert.equal(await engine.resolve({ kind: 'name', name: 'Frank Sinatra', artistOnly: true }), null);
});

test('a set in a missing artist’s vein: when they land first, the "on order" line gives way to "just came into the stacks"', async () => {
  let landed = false;
  const { engine, store, said } = setup({
    queueAhead: 1,
    ndOverrides: {
      findArtist: async (n) => (/mgmt/i.test(n) ? { id: 'a-mgmt', name: 'MGMT' } : /phoenix/i.test(n) ? { id: 'a-phx', name: 'Phoenix' } : /passion/i.test(n) ? { id: 'a-pp', name: 'Passion Pit' } : /foster/i.test(n) && landed ? { id: 'a-ftp', name: 'Foster the People' } : null),
      findSong: async () => null,
    },
  });
  engine.picker.libraryArtistsLike = async () => [{ id: 'a-mgmt', name: 'MGMT', match: 0.9, via: 'deezer' }, { id: 'a-phx', name: 'Phoenix', match: 0.8, via: 'deezer' }, { id: 'a-pp', name: 'Passion Pit', match: 0.7, via: 'deezer' }];
  engine.picker.canonicalName = async (n) => n;
  engine.librarian = { onSeed: async () => {}, inLidarr: async () => true };
  await engine.uiSeed('Foster the People');
  await engine.chain;
  assert.equal(store.state.seed.missing, true);
  // As for a listener's request: the set's line is held until its first track airs, and it hasn't yet.
  store.state.announcements = [];
  said.length = 0;
  store.state.heldAnnouncement = { text: "Foster the People is on order and not in the stacks yet, so here's a set in that vein.", who: 'Tim', missing: true, mode: 'artist', artist: 'Foster the People' };
  store.state.runs[0].who = 'Tim';
  // They land; the next pick is theirs.
  landed = true;
  engine.picker.now = () => new Date(Date.now() + 4 * 60e3);
  store.state.queuedByUs = [];
  await engine.tick('test');
  await engine.chain;
  const theirs = store.state.queuedByUs.find((q) => q.artist === 'Foster the People');
  assert.ok(theirs, 'their track is next');
  assert.equal(store.state.heldAnnouncement, null, 'the "on order" line is dropped');
  await engine.onWebhook({ event: 'track.play', sourceTrackId: theirs.id, title: theirs.title, artist: theirs.artist, source: 'operator', requestedBy: 'studio' });
  const heard = [...said, ...(store.state.announcements || [])].join(' | ');
  assert.match(heard, /Foster the People just came into the stacks, so here's the one you asked for, Tim\./);
  assert.doesNotMatch(heard, /on order/);
});
