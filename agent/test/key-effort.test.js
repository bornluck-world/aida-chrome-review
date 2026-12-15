import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { writeKey } from '../src/providers/api-keys.js';
import { createCodexProvider, fitRung, effortRefusal, pageEfforts, PAGE_EFFORTS, PLATFORM_EFFORTS, PLATFORM_DEFAULT_EFFORT } from '../src/providers/codex.js';
import { EFFORTS, DEFAULT_EFFORT } from '../src/subs/codex/constants.js';
import { setSelectedModels } from '../src/providers/selection.js';

/**
 * D599: an OpenAI key's rungs are the platform's. It took the Codex
 * subscription's, whose default `max` the platform refuses on every model
 * (measured: HTTP 400 `unsupported_value`, param `reasoning.effort`,
 * "Supported values are: 'none', 'low', 'medium', 'high', and 'xhigh'."),
 * so a new key's chat failed until its Effort was lowered by hand.
 */

const SK = 'sk-';
const SECRET = `${SK}proj-testkey-${'0'.repeat(24)}abcd`;
const REAL_FETCH = globalThis.fetch;
const MODELS = [{ id: 'gpt-5.4-mini', created: 100 }, { id: 'gpt-4.1-mini', created: 90 }];

function home(t) {
  const dir = mkdtempSync(join(tmpdir(), 'aida-keyeffort-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function keyed(dir) {
  writeKey({ id: 'openai-personal', label: 'Personal', vendor: 'openai', key: SECRET, addedAt: 1, checkedAt: 1, status: 'ok', models: MODELS }, { home: dir });
  setSelectedModels('openai-personal', ['gpt-5.4-mini', 'gpt-4.1-mini'], { home: dir });
  return createCodexProvider({ name: 'openai-personal', config: { home: dir, platform: true } });
}

const REPLY = [
  { type: 'response.output_text.delta', delta: 'ready' },
  { type: 'response.completed', response: { usage: { input_tokens: 10, output_tokens: 2 } } },
];
const sse = (events) => new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(''), { status: 200, headers: { 'content-type': 'text/event-stream' } });
const refused = (message, param = 'reasoning.effort') => Response.json({ error: { code: 'unsupported_value', message, param, type: 'invalid_request_error' } }, { status: 400 });
const LISTED = "Unsupported value: 'xhigh' is not supported with the 'gpt-5.4-mini' model. Supported values are: 'low', 'medium', and 'high'.";

/** OpenAI's Responses endpoint: `answer(body, n)` per request; every body is kept. */
function stub(t, answer) {
  const bodies = [];
  globalThis.fetch = async (url, init = {}) => {
    if (!String(url).startsWith('https://api.openai.com/')) return REAL_FETCH(url, init);
    const body = JSON.parse(init.body ?? '{}');
    bodies.push(body);
    return answer(body, bodies.length);
  };
  t.after(() => { globalThis.fetch = REAL_FETCH; });
  return bodies;
}
const drain = async (gen) => { const out = []; for await (const e of gen) out.push(e); return out; };
const ask = (provider, effort, model = 'gpt-5.4-mini') => drain(provider.stream({ messages: [{ role: 'user', content: 'hi' }], model, ...(effort ? { effort } : {}) }));

test('an OpenAI key offers the platform\'s rungs, no max, and defaults to medium; the subscription keeps its own (D599)', (t) => {
  const provider = keyed(home(t));
  assert.deepEqual(PLATFORM_EFFORTS, ['none', 'low', 'medium', 'high', 'xhigh']);
  assert.equal(PLATFORM_DEFAULT_EFFORT, 'medium');
  assert.deepEqual(provider.options.efforts, PLATFORM_EFFORTS);
  assert.deepEqual(provider.options.byModel['gpt-5.4-mini'], { efforts: PLATFORM_EFFORTS, effort: 'medium' });
  assert.ok(EFFORTS.includes('max') && DEFAULT_EFFORT === 'max', 'the Codex subscription is as it was');
});

test('a turn on max goes at xhigh with no refusal first, and says so (D599)', async (t) => {
  const bodies = stub(t, () => sse(REPLY));
  const events = await ask(keyed(home(t)), 'max');
  assert.equal(bodies.length, 1, 'one request');
  assert.equal(bodies[0].reasoning.effort, 'xhigh');
  assert.deepEqual(events.find((e) => e.type === 'effort_lowered'), { type: 'effort_lowered', model: 'gpt-5.4-mini', from: 'max', to: 'xhigh', offered: PLATFORM_EFFORTS });
  assert.equal(events.filter((e) => e.type === 'text').map((e) => e.text).join(''), 'ready');
  // A rung it takes says nothing.
  const quiet = await ask(keyed(home(t)), 'low');
  assert.equal(quiet.some((e) => e.type === 'effort_lowered'), false);
});

test('a rung the model refuses: asked once more at the nearest it lists, remembered, and offered no more (D599)', async (t) => {
  const bodies = stub(t, (body, n) => (n === 1 ? refused(LISTED) : sse(REPLY)));
  const provider = keyed(home(t));
  const events = await ask(provider, 'xhigh');
  assert.deepEqual(bodies.map((b) => b.reasoning?.effort), ['xhigh', 'high']);
  assert.deepEqual(events.find((e) => e.type === 'effort_lowered'), { type: 'effort_lowered', model: 'gpt-5.4-mini', from: 'xhigh', to: 'high', offered: ['low', 'medium', 'high'] });
  assert.equal(events.at(-1).type, 'done');
  assert.equal(events.some((e) => e.type === 'retrying' || e.type === 'error'), false, 'not the generic retry, and no error');
  assert.deepEqual(provider.options.byModel['gpt-5.4-mini'].efforts, ['low', 'medium', 'high']);
  assert.deepEqual(provider.options.byModel['gpt-4.1-mini'].efforts, PLATFORM_EFFORTS, 'that model only');
  // Next time: straight to high, no refusal.
  await ask(provider, 'xhigh');
  assert.deepEqual(bodies.slice(2).map((b) => b.reasoning?.effort), ['high']);
});

test('a model that takes no reasoning is asked again without it (D599)', async (t) => {
  const bodies = stub(t, (body, n) => (n === 1 ? refused("Unsupported parameter: 'reasoning.effort' is not supported with this model.") : sse(REPLY)));
  const provider = keyed(home(t));
  const events = await ask(provider, 'medium', 'gpt-4.1-mini');
  assert.equal(bodies.length, 2);
  assert.equal('reasoning' in bodies[1], false);
  assert.equal(events.find((e) => e.type === 'effort_lowered').to, 'none');
  assert.deepEqual(provider.options.byModel['gpt-4.1-mini'].efforts, ['none']);
});

test('a refusal that lists nothing is an error naming the model and the rung; only one ask again (D599)', async (t) => {
  const odd = stub(t, () => refused('Unsupported value for reasoning effort.'));
  const events = await ask(keyed(home(t)), 'high');
  assert.equal(odd.length, 1, 'not asked again');
  assert.equal(events.at(-1).code, 'effort_refused');
  assert.match(events.at(-1).message, /gpt-5\.4-mini does not take effort high\. Unsupported value for reasoning effort\. Choose another Effort\./);
  // Refused again after the one ask again: the refusal stands as an error.
  const twice = stub(t, () => refused(LISTED));
  const again = await ask(keyed(home(t)), 'xhigh');
  assert.equal(twice.length, 2);
  assert.equal(again.at(-1).type, 'error');
});

test('fitRung and effortRefusal (D599)', () => {
  assert.equal(fitRung('max', PLATFORM_EFFORTS), 'xhigh');
  assert.equal(fitRung('high', ['low', 'medium']), 'medium');
  assert.equal(fitRung('low', ['medium', 'high']), 'medium', 'none below: the least');
  assert.equal(fitRung('medium', ['low', 'medium']), 'medium');
  assert.equal(effortRefusal(JSON.stringify({ error: { param: 'model', message: "Supported values are: 'a'." } })), null, 'another parameter');
  assert.equal(effortRefusal('not json'), null);
  assert.deepEqual(effortRefusal(JSON.stringify({ error: { param: 'reasoning.effort', message: LISTED } })).offered, ['low', 'medium', 'high']);
});

test('the panel says it in a line above the reply, kept on the record and drawn again (D599)', () => {
  const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  const at = panelJs.indexOf('\nfunction effortLoweredWords(');
  const words = new Function(`${panelJs.slice(at, panelJs.indexOf('\n}\n', at) + 3)}\nreturn effortLoweredWords;`)();
  assert.equal(words({ from: 'max', to: 'xhigh', top: 'xhigh' }, 'gpt-5.4-mini'), 'gpt-5.4-mini takes up to xhigh, not max: sent at xhigh.');
  assert.equal(words({ from: 'xhigh', to: 'high', top: 'high' }, 'gpt-5.4-mini'), 'gpt-5.4-mini takes up to high, not xhigh: sent at high.');
  assert.equal(words({ from: 'medium', to: 'low', top: 'high' }, 'o-mini'), 'o-mini does not take medium (it takes up to high): sent at low.');
  assert.equal(words({ from: 'medium', to: 'none', top: 'none' }, 'gpt-4.1-mini'), 'gpt-4.1-mini takes no reasoning effort, not medium: sent without one.');
  // Live, saved with the turn, read from a snapshot, kept by a save, drawn on a redraw.
  assert.match(panelJs, /case 'effort_lowered': \{\n\s+turnEffort = event\.to === 'none' \? null : \(event\.to \?\? turnEffort\);/);
  assert.match(panelJs, /\.\.\.\(turnEffortLowered \? \{ effortLowered: turnEffortLowered \} : \{\}\),/);
  assert.match(panelJs, /if \(snap\.effortLowered\?\.from\) turnEffortLowered = snap\.effortLowered;/);
  assert.match(panelJs, /\.\.\.\(m\.effortLowered\?\.from \? \{ effortLowered: m\.effortLowered \} : \{\}\),/);
  assert.match(panelJs, /if \(m\.role === 'assistant' && m\.effortLowered\?\.from\) markEffortLowered\(t, m\.effortLowered, m\.model\);/);
});

test('the agent keeps it on the turn and the reply, at the rung sent, and a save checks it (D599)', () => {
  const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
  const chat = read('../src/routes/chat.js');
  assert.match(chat, /if \(event\.type === 'effort_lowered'\) \{\n\s+turn\.effort = event\.to === 'none' \? null : event\.to;\n\s+turn\.effortLowered = effortLoweredOf\(event\);/);
  assert.match(read('../src/chat/turns.js'), /\.\.\.\(turn\.effortLowered \? \{ effortLowered: turn\.effortLowered \} : \{\}\),/);
  assert.match(read('../src/chat/scribe.js'), /\.\.\.\(turn\.effortLowered \? \{ effortLowered: turn\.effortLowered \} : \{\}\),/);
  assert.match(read('../src/routes/sessions.js'), /message effortLowered must be \{ from, to, top \} rungs on an assistant line/);
});

test('a save keeps the line on a reply and refuses one that is not rungs (D599)', async (t) => {
  const { startTestAgent } = await import('./helpers.js');
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const s = agent.ctx.sessions.create({ title: 'x' });
  const headers = { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' };
  const save = (messages) => agent.fetch(`/sessions/${s.id}`, { method: 'PATCH', headers, body: JSON.stringify({ messages }) });
  const reply = (effortLowered) => [{ id: 'm-u', role: 'user', content: 'hi' }, { id: 'm-a', role: 'assistant', content: 'ready', effortLowered }];
  assert.equal((await save(reply({ from: 'max', to: 'xhigh', top: 'xhigh' }))).status, 200);
  assert.deepEqual(agent.ctx.sessions.get(s.id).messages[1].effortLowered, { from: 'max', to: 'xhigh', top: 'xhigh' });
  const bad = await save(reply({ from: 'max', to: '<b>', top: 'xhigh' }));
  assert.equal(bad.status, 400);
  assert.match((await bad.json()).detail, /effortLowered must be/);
});

/** A key listing the models whose pages say their rungs (D643), and one that is not among them. */
function keyedPages(dir) {
  const ids = ['gpt-6.3-astra', 'gpt-6.1-terra', 'gpt-6.2-sol', 'gpt-6.2-astra-2026-11-20', 'gpt-5.4-mini', 'gpt-4o'];
  writeKey({ id: 'openai-personal', label: 'Personal', vendor: 'openai', key: SECRET, addedAt: 1, checkedAt: 1, status: 'ok', models: ids.map((id, i) => ({ id, created: 100 - i })) }, { home: dir });
  setSelectedModels('openai-personal', ids, { home: dir });
  return createCodexProvider({ name: 'openai-personal', config: { home: dir, platform: true } });
}

test('each model offers the rungs its page lists: max on GPT-6.3 Astra and the rest, none only where listed (D643)', (t) => {
  const TO_MAX = ['low', 'medium', 'high', 'xhigh', 'max'];
  for (const id of ['gpt-6.3-astra', 'gpt-6-astra', 'gpt-6.1-sol']) assert.deepEqual(pageEfforts(id), TO_MAX, id);
  for (const id of ['gpt-6.1-terra', 'gpt-6-sol', 'gpt-6-luna', 'gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna']) assert.deepEqual(pageEfforts(id), ['none', ...TO_MAX], id);
  for (const id of ['gpt-6.2-astra', 'gpt-6.2-sol']) assert.deepEqual(pageEfforts(id), ['low', 'medium', 'high', 'xhigh'], `${id}: none refused, no max listed`);
  assert.deepEqual(pageEfforts('gpt-6.2-astra-2026-11-20'), ['low', 'medium', 'high', 'xhigh'], 'a snapshot as its model');
  assert.equal(pageEfforts('gpt-5.4-mini'), null);
  assert.equal(Object.keys(PAGE_EFFORTS).length, 11);

  const by = keyedPages(home(t)).options.byModel;
  assert.deepEqual(by['gpt-6.3-astra'], { efforts: TO_MAX, effort: 'medium' });
  assert.deepEqual(by['gpt-6.1-terra'].efforts, ['none', ...TO_MAX]);
  assert.deepEqual(by['gpt-6.2-sol'].efforts, ['low', 'medium', 'high', 'xhigh']);
  assert.deepEqual(by['gpt-5.4-mini'].efforts, PLATFORM_EFFORTS, 'a model with no page row keeps the platform\'s');
});

test('max is sent as max where the page lists it, with no line; elsewhere at xhigh, as before (D643)', async (t) => {
  const bodies = stub(t, () => sse(REPLY));
  const provider = keyedPages(home(t));
  const events = await ask(provider, 'max', 'gpt-6.3-astra');
  assert.equal(bodies[0].reasoning.effort, 'max');
  assert.equal(events.some((e) => e.type === 'effort_lowered'), false);
  await ask(provider, 'max', 'gpt-6.2-astra-2026-11-20');
  assert.equal(bodies[1].reasoning.effort, 'xhigh');
  await ask(provider, 'max', 'gpt-5.4-mini');
  assert.equal(bodies[2].reasoning.effort, 'xhigh');
});

test('none is said where the page lists it, raised to low where it is refused, left out on any other model (D643)', async (t) => {
  const bodies = stub(t, () => sse(REPLY));
  const provider = keyedPages(home(t));
  await ask(provider, 'none', 'gpt-6.1-terra');
  assert.deepEqual(bodies[0].reasoning, { effort: 'none' }, 'not left to the model\'s default, medium');
  await ask(provider, 'none', 'gpt-6.3-astra');
  assert.equal(bodies[1].reasoning.effort, 'low', 'its page lists no none');
  await ask(provider, 'none', 'gpt-6.2-sol');
  assert.equal(bodies[2].reasoning.effort, 'low', 'its page says none is rejected');
  await ask(provider, 'none', 'gpt-4o');
  assert.equal(bodies[3].reasoning, undefined, 'a model with no page row: left out, as before');
});
