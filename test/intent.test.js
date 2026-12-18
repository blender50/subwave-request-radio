import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRules } from '../src/intent.js';
import { step } from '../src/engine.js';
import { closest, editDistance } from '../src/navidrome.js';

const cases = [
  ['play Foster the People', { kind: 'name', name: 'Foster the People' }],
  ['Can you play some Foster The People please', { kind: 'name', name: 'Foster The People', artistOnly: true }],
  ['anything by Radiohead', { kind: 'name', name: 'Radiohead', artistOnly: true }],
  ['play some Frank Sinatra', { kind: 'name', name: 'Frank Sinatra', artistOnly: true }],
  ['play the artist Frank Sinatra', { kind: 'name', name: 'Frank Sinatra', artistOnly: true }],
  ['play Frank Sinatra radio', { kind: 'name', name: 'Frank Sinatra', artistOnly: true }],
  ['play the song Frank Sinatra', { kind: 'name', name: 'Frank Sinatra', songOnly: true }],
  ['play Frank Sinatra', { kind: 'name', name: 'Frank Sinatra' }],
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

test('LLM fallback: asks with thinking off; a server that rejects that is asked again without it, and remembered', async () => {
  const { parseIntent, listModels } = await import('../src/intent.js');
  const saved = globalThis.fetch;
  const bodies = [];
  const reply = (o, status = 200) => ({ ok: status < 300, status, text: async () => JSON.stringify(o) });
  globalThis.fetch = async (url, opts) => {
    if (url.endsWith('/models')) return reply({ data: [{ id: 'qwen3.5:9b' }, { id: 'nomic-embed-text:latest' }] });
    const b = JSON.parse(opts.body);
    bodies.push(b);
    if (url.startsWith('http://strict') && 'reasoning_effort' in b) return reply({ error: { message: 'Unsupported parameter: reasoning_effort' } }, 400);
    return reply({ choices: [{ message: { content: '{"kind":"artist","artist":"Sarah Harmer","title":null,"adjust":null}' } }] });
  };
  try {
    const odd = 'whatever that coffee lady sings, put her on';
    const r = await parseIntent(odd, { url: 'http://north:11434/v1', model: 'qwen3.5:9b', timeoutS: 5 });
    assert.deepEqual([r.kind, r.artist, r.via], ['artist', 'Sarah Harmer', 'llm']);
    assert.equal(bodies[0].reasoning_effort, 'none', 'thinking off');
    bodies.length = 0;
    await parseIntent(odd, { url: 'http://strict/v1', model: 'm', timeoutS: 5 });
    assert.deepEqual(bodies.map((b) => 'reasoning_effort' in b), [true, false], 'rejected, then asked without it');
    bodies.length = 0;
    await parseIntent(odd, { url: 'http://strict/v1', model: 'm', timeoutS: 5 });
    assert.deepEqual(bodies.map((b) => 'reasoning_effort' in b), [false], 'remembered for that server');
    bodies.length = 0;
    assert.equal((await parseIntent(odd, { url: 'http://north:11434/v1', model: '', timeoutS: 5 })).via, 'rules', 'no model chosen: rules only');
    assert.equal(bodies.length, 0);
    assert.deepEqual(await listModels('http://north:11434/v1/'), ['nomic-embed-text:latest', 'qwen3.5:9b']);
  } finally {
    globalThis.fetch = saved;
  }
});

test('descriptions are flagged, and a configured model gets the first say on them', async () => {
  const { parseRules, parseIntent } = await import('../src/intent.js');
  assert.equal(parseRules('could you play that Sarah Harmer song about coffee').describes, true);
  assert.equal(parseRules('play this charming man').describes, true, 'a title that reads like one: still a name, but flagged');
  assert.equal(parseRules('play Sarah Harmer').describes, undefined);
  const saved = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: '{"kind":"song","title":"Coffee","artist":"Sarah Harmer"}' } }] }) });
  try {
    const r = await parseIntent('could you play that Sarah Harmer song about coffee', { url: 'http://m/v1', model: 'q', timeoutS: 5 });
    assert.deepEqual([r.kind, r.title, r.artist, r.via], ['song', 'Coffee', 'Sarah Harmer', 'llm']);
    const plain = await parseIntent('could you play that Sarah Harmer song about coffee', { url: '', model: '' });
    assert.deepEqual([plain.kind, plain.via], ['name', 'rules'], 'no model: the rules\' name, flagged');
  } finally {
    globalThis.fetch = saved;
  }
});
