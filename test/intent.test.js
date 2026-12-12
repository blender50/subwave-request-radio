import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRules } from '../src/intent.js';
import { step } from '../src/engine.js';
import { closest, editDistance } from '../src/navidrome.js';

const cases = [
  ['play Foster the People', { kind: 'name', name: 'Foster the People' }],
  ['Can you play some Foster The People please', { kind: 'name', name: 'Foster The People' }],
  ['anything by Radiohead', { kind: 'name', name: 'Radiohead' }],
  ['play just Foster the People', { kind: 'artist', artist: 'Foster the People', adjust: 'just' }],
  ['nothing but Bowie!', { kind: 'artist', artist: 'Bowie', adjust: 'just' }],
  ['more Foster the People', { kind: 'name', name: 'Foster the People', adjust: 'more' }],
  ['less Bowie', { kind: 'artist', artist: 'Bowie', adjust: 'less' }],
  ['play even more', { kind: 'steer', adjust: 'more' }],
  ['more of this please', { kind: 'steer', adjust: 'more' }],
  ['keep them coming', { kind: 'steer', adjust: 'more' }],
  ['mix it up', { kind: 'steer', adjust: 'less' }],
  ['more like this', { kind: 'steer', adjust: 'like-this' }],
  ['stick closer to that sound', { kind: 'steer', adjust: 'closer' }],
  ['loosen it up', { kind: 'steer', adjust: 'looser' }],
  ['just them', { kind: 'steer', adjust: 'just' }],
  ['Houdini by Foster the People', { kind: 'song', title: 'Houdini', artist: 'Foster the People' }],
  ['Foster the People - Pumped Up Kicks', { kind: 'song', title: 'Pumped Up Kicks', artist: 'Foster the People' }],
  ["I'd love something mellow for a rainy morning while I make coffee and read", { kind: 'unknown' }],
];

for (const [input, want] of cases) {
  test(`rules: ${input}`, () => assert.deepEqual(parseRules(input), want));
}

test('share steps', () => {
  const s = [0.15, 0.3, 0.5, 0.7, 1];
  assert.equal(step(s, 0.3, +1), 0.5);
  assert.equal(step(s, 0.3, -1), 0.15);
  assert.equal(step(s, 1, +1), 1);
  assert.equal(step(s, 0.15, -1), 0.15);
  assert.equal(step(s, 0.4, +1), 0.5);
});

test('typo-tolerant artist match', () => {
  const lib = [{ name: 'Sarah Harmer' }, { name: 'Sarah McLachlan' }, { name: 'Sara Bareilles' }];
  assert.equal(editDistance('sarah garner', 'sarah harmer'), 2);
  assert.equal(closest(lib, 'sarah garner', (a) => a.name)?.name, 'Sarah Harmer');
  assert.equal(closest(lib, 'sarah connor', (a) => a.name), null, 'too far: no guess');
  assert.equal(closest([{ name: 'Muse' }], 'mule', (a) => a.name), null, 'short names need near-exact');
  assert.equal(closest([{ name: 'Portishead' }], 'portshead', (a) => a.name)?.name, 'Portishead');
});

test('with no LLM endpoint configured, the rules alone decide', async () => {
  const { parseIntent } = await import('../src/intent.js');
  const saved = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('no network expected'); };
  try {
    assert.equal((await parseIntent('something the rules cannot read at all', { url: '' })).kind, 'unknown');
    assert.equal((await parseIntent('play Foster the People', { url: '' })).via, 'rules');
  } finally {
    globalThis.fetch = saved;
  }
});
