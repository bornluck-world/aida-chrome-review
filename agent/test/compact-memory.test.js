import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestAgent } from './helpers.js';
import { ProviderError } from '../src/providers/base.js';

/**
 * D568: a compaction folds the model's own memory lines into #smf1. Short-term
 * lines the model added, ticked on and never edited by the person go to the
 * summariser in a <memory> block; once a summary written with them is saved
 * they are ticked off and marked `folded`, never removed. The person's lines,
 * lines they edited, lines already off and long-term lines are left alone.
 */

/** A summariser that records what it is sent; `during` runs before it answers each part. */
function summariser({ window = 200_000, failOn = null, during = null } = {}) {
  const seen = [];
  return {
    seen,
    name: 'sum',
    type: 'stub',
    model: 'sum-1',
    models: [{ id: 'sum-1', contextTokens: window, maxOutputTokens: 2_000 }],
    contextTokens: window,
    supportsTools: false,
    async *stream({ messages, system }) {
      seen.push({ text: messages.map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n'), system });
      await during?.(seen.length);
      if (failOn === seen.length) {
        yield { type: 'error', code: 'upstream_failed', message: 'down' };
        yield { type: 'done', stopReason: 'error' };
        return;
      }
      yield { type: 'text', text: `summary ${seen.length}` };
      yield { type: 'done', stopReason: 'end_turn' };
    },
    async test() { return { ok: true }; },
  };
}

function use(agent, provider) {
  agent.ctx.providers = {
    size: 1,
    default: provider,
    resolve: (name) => {
      if (name && name !== provider.name) throw new ProviderError('unknown_provider', `No provider named "${name}".`);
      return provider;
    },
    list: () => [{ name: provider.name, type: provider.type, model: provider.model, ok: true, isDefault: true }],
  };
}

const auth = (agent) => ({ authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' });
const compact = (agent, id) => agent.fetch(`/sessions/${id}/compact`, { method: 'POST', headers: auth(agent), body: '{}' })
  .then(async (r) => ({ status: r.status, body: await r.json() }));
const patchLine = (agent, id, fid, body) => agent.fetch(`/sessions/${id}/memory/${fid}`, { method: 'PATCH', headers: auth(agent), body: JSON.stringify(body) })
  .then(async (r) => ({ status: r.status, body: await r.json() }));

/** A conversation with lines of every kind: the model's (on, off, edited by you), yours, and a long-term one. */
async function furnished(agent, { turns = 2, chars = 40 } = {}) {
  const s = agent.ctx.sessions.create({ title: 'Memory' });
  const messages = [];
  for (let i = 0; i < turns; i += 1) {
    messages.push({ id: `m-u${i}`, role: 'user', content: `question ${i}` });
    messages.push({ id: `m-a${i}`, role: 'assistant', content: 'word '.repeat(chars / 5), provider: 'sum', model: 'sum-1' });
  }
  agent.ctx.sessions.update(s.id, { provider: 'sum', model: 'sum-1', messages });
  const add = (text, by, on = true) => agent.ctx.sessions.addShort(s.id, { text, by, on }).fragment;
  const lines = {
    tea: add('Prefers green tea', 'model'),
    deploy: add('Deploys to eu-west-9', 'model'),
    mine: add('Call me Sam', 'you'),
    off: add('Old note', 'model', false),
    edited: add('Uses npm', 'model'),
  };
  // Edited by the person, in the Memory tab: theirs now.
  const edit = await patchLine(agent, s.id, lines.edited.id, { text: 'Uses pnpm' });
  assert.equal(edit.status, 200, JSON.stringify(edit.body));
  agent.ctx.sessions.addLong({ text: 'Long-term: writes in British English', by: 'model', from: s.id });
  await agent.ctx.sessions.flush(s.id);
  return { id: s.id, lines };
}

const short = (agent, id) => Object.fromEntries((agent.ctx.sessions.memoryLists(id)?.short ?? []).filter((f) => !f.first).map((f) => [f.text, f]));

test('only the model\'s own lines, on and unedited, go to the summariser, in a <memory> block before the transcript', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const model = summariser();
  use(agent, model);
  const { id, lines } = await furnished(agent);
  const done = await compact(agent, id);
  assert.equal(done.status, 200, JSON.stringify(done.body));
  const [{ text, system }] = model.seen;
  const block = /^<memory>\n([\s\S]*?)\n<\/memory>\n\n<transcript>/.exec(text);
  assert.ok(block, `a <memory> block first: ${text.slice(0, 200)}`);
  assert.deepEqual(block[1].split('\n'), [`#smf${lines.tea.n} Prefers green tea`, `#smf${lines.deploy.n} Deploys to eu-west-9`]);
  assert.doesNotMatch(text, /Call me Sam|Old note|pnpm|British English/, 'not yours, off, edited, or long-term');
  assert.match(system, /fold each into the summary once/);
});

test('saved, the folded lines are off and marked, none removed; the rest are as they were', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  use(agent, summariser());
  const { id } = await furnished(agent);
  const before = Object.keys(short(agent, id)).length;
  const done = await compact(agent, id);
  assert.equal(done.status, 200);
  const after = short(agent, id);
  assert.equal(Object.keys(after).length, before, 'nothing removed');
  for (const text of ['Prefers green tea', 'Deploys to eu-west-9']) {
    assert.equal(after[text].on, false, `${text}: off`);
    assert.ok(after[text].folded >= done.body.compaction.at - 1_000, `${text}: marked when`);
  }
  assert.equal(after['Call me Sam'].on, true);
  assert.equal(after['Call me Sam'].folded, undefined);
  assert.equal(after['Uses pnpm'].on, true, 'saved by you: left on');
  assert.equal(after['Uses pnpm'].by, 'you');
  assert.equal(after['Old note'].folded, undefined, 'already off: not marked');
  assert.equal(agent.ctx.sessions.memoryLists(id).short[0].text, 'summary 1', '#smf1 is the summary');
});

test('a line changed while the summary was written is left on', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  let id = null;
  let lines = null;
  use(agent, summariser({ during: () => { agent.ctx.sessions.updateShort(id, lines.tea.id, { text: 'Prefers black tea now' }); } }));
  ({ id, lines } = await furnished(agent));
  await compact(agent, id);
  const after = short(agent, id);
  assert.equal(after['Prefers black tea now'].on, true, 'not what was folded');
  assert.equal(after['Deploys to eu-west-9'].on, false);
});

test('a compaction stopped partway still ticks off what its first part folded in', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const model = summariser({ window: 50_000, failOn: 2 });
  use(agent, model);
  const { id } = await furnished(agent, { turns: 30, chars: 20_000 });
  const done = await compact(agent, id);
  assert.ok(done.body.compaction, `parts kept: ${JSON.stringify(done.body).slice(0, 300)}`);
  assert.match(model.seen[0].text, /^<memory>/, 'with the first part');
  assert.doesNotMatch(model.seen[1].text, /<memory>/, 'and only the first');
  assert.equal(short(agent, id)['Prefers green tea'].on, false);
});

test('nothing saved, nothing folded', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  use(agent, summariser({ failOn: 1 }));
  const { id } = await furnished(agent);
  const done = await compact(agent, id);
  assert.notEqual(done.status, 200);
  assert.equal(short(agent, id)['Prefers green tea'].on, true);
});

test('your save makes a line yours, the model\'s edit and a tick do not; ticked on again it is no longer folded', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  use(agent, summariser());
  const { id, lines } = await furnished(agent);
  agent.ctx.sessions.updateShort(id, lines.deploy.id, { text: 'Deploys to eu-west-10' });
  assert.equal(short(agent, id)['Deploys to eu-west-10'].by, 'model', 'the model rewriting its own line');
  await patchLine(agent, id, lines.off.id, { on: true });
  assert.equal(short(agent, id)['Old note'].by, 'model', 'a tick is not a save');

  await compact(agent, id);
  assert.equal(short(agent, id)['Prefers green tea'].on, false);
  const back = await patchLine(agent, id, lines.tea.id, { on: true });
  assert.equal(back.status, 200);
  const tea = short(agent, id)['Prefers green tea'];
  assert.deepEqual([tea.on, tea.folded], [true, undefined], 'on, and folded no more: the next compaction takes it again');
});

const patchLong = (agent, fid, body) => agent.fetch(`/memory/long/${fid}`, { method: 'PATCH', headers: auth(agent), body: JSON.stringify(body) })
  .then(async (r) => ({ status: r.status, body: await r.json() }));

test('saved by you with the same words, a model line is yours, short-term and long-term, and is not folded (D579)', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const model = summariser();
  use(agent, model);
  const { id, lines } = await furnished(agent);
  const same = await patchLine(agent, id, lines.tea.id, { text: 'Prefers green tea' });
  assert.equal(same.status, 200, JSON.stringify(same.body));
  assert.equal(same.body.fragment.by, 'you');
  assert.equal(short(agent, id)['Prefers green tea'].by, 'you', 'the same words, saved: yours');

  const long = agent.ctx.sessions.longList().find((f) => f.text.startsWith('Long-term:'));
  assert.equal(long.by, 'model');
  agent.ctx.sessions.updateLong(long.id, { text: 'Long-term: writes in British English, always' });
  assert.equal(agent.ctx.sessions.longList().find((f) => f.id === long.id).by, 'model', 'the model\'s edit leaves it the model\'s');
  const saved = await patchLong(agent, long.id, { text: 'Long-term: writes in British English, always' });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(agent.ctx.sessions.longList().find((f) => f.id === long.id).by, 'you', 'the same words, saved: yours');
  assert.equal(agent.ctx.sessions.memoryLists(id).long.find((f) => f.id === long.id).by, 'you');

  await compact(agent, id);
  const block = /^<memory>\n([\s\S]*?)\n<\/memory>/.exec(model.seen[0].text);
  assert.deepEqual(block[1].split('\n'), [`#smf${lines.deploy.n} Deploys to eu-west-9`], 'only the line still the model\'s');
  assert.equal(short(agent, id)['Prefers green tea'].on, true, 'yours: left on');
});

test('a line marked edited before D579 reads as yours, and keeps no edited mark', async () => {
  const { readShort, readLong } = await import('../src/sessions/memory.js');
  const [line] = readShort({ shortFragments: [{ id: 'f-aaaaaaaaaaaa', n: 2, text: 'Uses pnpm', at: 1, by: 'model', on: true, edited: true }] });
  assert.equal(line.by, 'you');
  assert.equal(line.edited, undefined);
  const [, model] = readLong({ version: 2, long: [{ id: 'f-bbbbbbbbbbbb', n: 2, text: 'tea', at: 1, by: 'model' }] });
  assert.equal(model.by, 'model');
});

test('agy writing in its own conversation is given the same lines in its instruction', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const asked = [];
  const agy = {
    ...summariser(),
    name: 'sum',
    type: 'agy',
    // Asked first; refusing lets it fall back to the record, so nothing of agy's is closed.
    async summarise({ instruction }) { asked.push(instruction); return { error: 'agy_failed', detail: 'test' }; },
  };
  use(agent, agy);
  const { id } = await furnished(agent);
  const done = await compact(agent, id);
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(asked.length, 1);
  assert.match(asked[0], /<memory>\n#smf\d+ Prefers green tea\n#smf\d+ Deploys to eu-west-9\n<\/memory>$/);
  assert.match(agy.seen[0].text, /^<memory>/, 'and the record\'s summary after it');
});

test('the Memory tab says a line is in the summary, and who it is by (D579)', () => {
  const panelJs = new URL('../../extension/sidepanel/panel.js', import.meta.url);
  return import('node:fs').then(({ readFileSync }) => {
    const src = readFileSync(panelJs, 'utf8');
    assert.match(src, /f\.first \? null : \(f\.by === 'model' \? 'by model' : 'by user'\),/);
    assert.doesNotMatch(src, /edited by you/);
    assert.match(src, /Number\.isFinite\(f\.folded\) \? `in summary \$\{stamp\(f\.folded\)\}` : null,/);
  });
});

test('agy summarising from the record gets the block with its first part too', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const texts = [];
  const agy = {
    ...summariser(),
    // As agy's provider does (D558): the whole text of a part, in as several messages.
    async summariseText({ text }) { texts.push(text); return { summary: `agy summary ${texts.length}` }; },
  };
  use(agent, agy);
  const { id } = await furnished(agent);
  const done = await compact(agent, id);
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.match(texts[0], /^<memory>\n#smf\d+ Prefers green tea\n#smf\d+ Deploys to eu-west-9\n<\/memory>\n\n<transcript>/);
  assert.equal(short(agent, id)['Prefers green tea'].on, false);
});
