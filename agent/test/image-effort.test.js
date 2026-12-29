import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { startTestAgent } from './helpers.js';
import { drawers } from '../src/board-jobs.js';
import { cleanBoard } from '../src/boards.js';
import { OPENAI_QUALITY_SCALE, openaiPrices } from '../src/chat/board-maps.js';
import { generatorRows } from '../src/chat/board-tools.js';
import {
  GEMINI_EFFORTS, OPENAI_EFFORTS, OPENAI_QUALITIES, OPENAI_RICH_QUALITIES, imageEfforts, imageParamsTable, noEffortWhy, openaiQualities,
} from '../src/chat/image-params.js';
import { checkParams, effortArgs, imageEffortOf, imageTool, makeImage } from '../src/chat/images.js';
import { writeKey } from '../src/providers/api-keys.js';
import { createCodexProvider } from '../src/providers/codex.js';
import { setSelectedModels } from '../src/providers/selection.js';
import { createMaking } from '../../extension/drawboard/making.js';

/**
 * D656: the effort a picture is made at, and Sunburst's and Flare's xhigh and
 * max. Nano Banana 3 through a Google key thinks at minimal, medium or high
 * (`thinkingLevel`); gpt-image-2.6 Sunburst and Flare through an OpenAI key
 * plan at low, medium or high (`complexity`), which 2.5 refuses (measured
 * 2026-12-29). Set in a chat's Settings → Image, on the drawboard and on each
 * generator; never by the chatting model. Nothing here reaches a vendor.
 */

const NB3 = 'gemini-nano-banana-3';
const SUN = 'gpt-image-2.6-sunburst';
const FLARE25 = 'gpt-image-2.5-flare';
const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from('png')]);
const REAL_FETCH = globalThis.fetch;
const SK = 'sk-';
const SECRET = `${SK}proj-testkey-${'0'.repeat(24)}abcd`;

function drawing(type, model) {
  const asked = [];
  return {
    asked, name: `${type}-x`, label: 'X', type, supportsTools: true,
    pictureModels: () => [model], picturesPerRequest: () => 4,
    async generateImage(args) { asked.push(args); return { data: PNG, mediaType: 'image/png', model }; },
  };
}

function home(t) {
  const dir = mkdtempSync(join(tmpdir(), 'aida-effort-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('which picture models take an effort, and which qualities, by key', () => {
  assert.deepEqual(imageEfforts('gemini-key', NB3), { values: GEMINI_EFFORTS, sent: 'thinkingLevel' });
  assert.deepEqual(GEMINI_EFFORTS, ['minimal', 'medium', 'high'], 'low is refused by Google');
  assert.deepEqual(imageEfforts('codex-key', SUN), { values: OPENAI_EFFORTS, sent: 'complexity' });
  assert.deepEqual(imageEfforts('codex-key', 'gpt-image-2.6-flare').values, ['low', 'medium', 'high']);
  for (const [type, model] of [['codex-key', FLARE25], ['codex-key', 'gpt-image-2.5-sunburst-2026-09-08'], ['codex-key', 'gpt-image-2'], ['codex', SUN],
    ['gemini-key', 'gemini-3-pro-image'], ['antigravity', NB3], ['openrouter-key', `openai/${SUN}`]]) {
    assert.equal(imageEfforts(type, model), null, `${type} ${model}`);
  }
  assert.match(noEffortWhy('codex-key', FLARE25), /OpenAI refuses an effort \(complexity\) on gpt-image-2\.5-flare/);
  assert.match(noEffortWhy('codex', 'gpt-image-2'), /Only Nano Banana 3/);

  assert.deepEqual(openaiQualities(SUN, 'key'), ['low', 'medium', 'high', 'xhigh', 'max', 'auto']);
  assert.deepEqual(openaiQualities(FLARE25, 'key'), OPENAI_RICH_QUALITIES, 'xhigh on 2.5 Flare was drawn');
  assert.deepEqual(openaiQualities('gpt-image-2', 'key'), OPENAI_QUALITIES);
  assert.deepEqual(openaiQualities(SUN, 'sign-in'), OPENAI_QUALITIES, 'a sign-in: untried');
});

test('the chatting model is offered xhigh and max on Sunburst and Flare, and no effort at all', () => {
  const props = (p) => imageTool(p).input_schema.properties;
  assert.deepEqual(props(drawing('codex-key', SUN)).quality.enum, OPENAI_RICH_QUALITIES);
  assert.deepEqual(props(drawing('codex-key', 'gpt-image-2')).quality.enum, OPENAI_QUALITIES);
  assert.deepEqual(props(drawing('codex', 'gpt-image-2')).quality.enum, OPENAI_QUALITIES);
  for (const p of [drawing('codex-key', SUN), drawing('gemini-key', NB3)]) assert.equal(props(p).effort, undefined, 'the user\'s, not the model\'s');
  assert.equal(checkParams(drawing('codex-key', SUN), { quality: 'max' }).quality, 'max');
  assert.match(checkParams(drawing('codex-key', 'gpt-image-2'), { quality: 'max' }).refused, /quality is one of low, medium, high, auto/);
});

test('a picture made at the chat\'s effort: thinking on Nano Banana 3, complexity on 2.6, nothing on Default or a model with none', async (t) => {
  const dir = home(t);
  const nb3 = drawing('gemini-key', NB3);
  const made = await makeImage({ provider: nb3, model: NB3, input: { prompt: 'an apple' }, home: dir, effort: 'high' });
  assert.equal(nb3.asked[0].thinking, 'high');
  assert.equal(made.payload.effort, 'high');
  assert.match(made.note, /^Made a picture · gemini-nano-banana-3 · high effort · /);
  await makeImage({ provider: nb3, model: NB3, input: { prompt: 'an apple' }, home: dir, effort: null });
  assert.equal('thinking' in nb3.asked[1], false, 'Default: Google\'s own');

  const sun = drawing('codex-key', SUN);
  await makeImage({ provider: sun, model: SUN, input: { prompt: 'a boat', quality: 'xhigh' }, home: dir, effort: 'low' });
  assert.deepEqual([sun.asked[0].complexity, sun.asked[0].quality, 'thinking' in sun.asked[0]], ['low', 'xhigh', false]);

  const old = drawing('codex-key', FLARE25);
  const plain = await makeImage({ provider: old, model: FLARE25, input: { prompt: 'a boat' }, home: dir, effort: 'high' });
  assert.equal('complexity' in old.asked[0], false, '2.5 refuses it: left out, as Default');
  assert.equal(plain.payload.effort, undefined);
  assert.deepEqual(effortArgs(nb3, NB3, 'low'), {}, 'a level it does not take');
  assert.deepEqual(effortArgs(sun, null, 'medium'), { complexity: 'medium' }, 'the key\'s first ticked');
});

test('through an OpenAI key: complexity sent, and an SVG\'s author asked at the same effort', async (t) => {
  const dir = home(t);
  const seen = [];
  let answer = { data: [{ b64_json: PNG.toString('base64') }], output_format: 'png' };
  globalThis.fetch = async (url, init = {}) => {
    if (!String(url).startsWith('https://api.openai.com/')) return REAL_FETCH(url, init);
    seen.push(JSON.parse(init.body));
    return Response.json(answer);
  };
  t.after(() => { globalThis.fetch = REAL_FETCH; });
  writeKey({ id: 'openai-x', label: 'X', vendor: 'openai', key: SECRET, addedAt: 1, checkedAt: 1, status: 'ok', models: [{ id: SUN, created: 1 }] }, { home: dir });
  const provider = createCodexProvider({ name: 'openai-x', config: { home: dir, platform: true } });
  await provider.generateImage({ prompt: 'a boat', model: SUN, quality: 'max', complexity: 'high' });
  assert.deepEqual([seen[0].complexity, seen[0].quality], ['high', 'max']);
  answer = { data: [{ b64_json: Buffer.from('<svg/>').toString('base64') }], output_format: 'svg' };
  await provider.generateImage({ prompt: 'a boat', model: SUN, outputFormat: 'svg', complexity: 'low' });
  assert.deepEqual(seen[1].svg, { model: 'gpt-5.6-luna', reasoning: { effort: 'low' } });
  assert.equal(seen[1].complexity, 'low');
  await provider.generateImage({ prompt: 'a boat', model: SUN, outputFormat: 'svg' });
  assert.deepEqual([seen[2].svg, 'complexity' in seen[2]], [{ model: 'gpt-5.6-luna' }, false], 'none asked, none sent');
});

test('Settings → Image\'s Effort: kept on the conversation, checked, its levels said, started over with another image model', async (t) => {
  const previous = process.env.AIDA_HOME;
  const dir = mkdtempSync(join(tmpdir(), 'aida-effort-agent-'));
  process.env.AIDA_HOME = dir;
  const models = [{ id: 'gemini-3.8-flash', methods: ['generateContent'] }, { id: NB3, methods: ['generateContent'] }, { id: 'gemini-3.1-flash-image', methods: ['generateContent'] }];
  writeKey({ id: 'google-studio', label: 'Studio', vendor: 'google', key: ['AQ', 'Ab', 'x'.repeat(30)].join('.'), status: 'ok', models }, { home: dir });
  setSelectedModels('google-studio', ['gemini-3.8-flash', NB3, 'gemini-3.1-flash-image'], { home: dir });
  const agent = await startTestAgent({ home: dir });
  t.after(async () => {
    await agent.close();
    if (previous === undefined) delete process.env.AIDA_HOME;
    else process.env.AIDA_HOME = previous;
    rmSync(dir, { recursive: true, force: true });
  });
  const call = async (method, path, body) => {
    const res = await agent.fetch(path, {
      method, headers: { 'content-type': 'application/json', authorization: `Bearer ${agent.token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  const { body: session } = await call('POST', '/sessions', {});
  assert.equal(session.imageEffort, null);
  await call('PATCH', `/sessions/${session.id}`, { provider: 'google-studio', model: 'gemini-3.8-flash', imageModel: { provider: 'google-studio', model: NB3 } });
  let media = (await call('GET', `/sessions/${session.id}/media`)).body;
  assert.deepEqual(media.imageEffort, { values: GEMINI_EFFORTS, sent: 'thinkingLevel', chosen: null, default: 'Google’s own' });
  assert.equal(media.imageParams.params.find((r) => r.name === 'effort').gemini.values.join(), 'minimal,medium,high');

  for (const bad of [{ imageEffort: 7 }, { imageEffort: 'HIGH' }, { imageEffort: '' }]) {
    assert.equal((await call('PATCH', `/sessions/${session.id}`, bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal((await call('PATCH', `/sessions/${session.id}`, { imageEffort: 'high' })).status, 200);
  assert.equal((await call('GET', `/sessions/${session.id}`)).body.imageEffort, 'high');
  media = (await call('GET', `/sessions/${session.id}/media`)).body;
  assert.equal(media.imageEffort.chosen, 'high');

  await call('PATCH', `/sessions/${session.id}`, { imageModel: { provider: 'google-studio', model: 'gemini-3.1-flash-image' } });
  assert.equal((await call('GET', `/sessions/${session.id}`)).body.imageEffort, null, 'another image model starts it over');
  media = (await call('GET', `/sessions/${session.id}/media`)).body;
  assert.deepEqual(media.imageEffort.values, []);
  assert.match(media.imageEffort.why, /Only Nano Banana 3/);
  await call('PATCH', `/sessions/${session.id}`, { imageModel: { provider: 'google-studio', model: NB3 }, imageEffort: 'minimal' });
  assert.equal((await call('GET', `/sessions/${session.id}`)).body.imageEffort, 'minimal', 'sent with it, kept');
  assert.deepEqual(imageEffortOf({ offered: false }, { imageEffort: 'high' }), { values: [], chosen: 'high', why: 'No image model draws in this chat.' });
});

test('the chat\'s call and a generator\'s pass their efforts beside the tool\'s input', () => {
  const read = (f) => readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8');
  assert.match(read('chat/house-tools.js'), /effort: current\?\.imageEffort \?\? null,/);
  assert.match(read('chat/board.js'), /const \{ output, effort = null, \.\.\.params \} = s\.params \?\? \{\};[\s\S]{0,4000}board: sessionId, svg, effort,/);
  const board = cleanBoard({ width: 100, height: 100, layers: [], sections: [{ id: 'g1', name: 'A', model: { provider: 'google-x', model: NB3 }, params: { effort: 'high', quality: 'x'.repeat(41) } }] });
  assert.deepEqual(board.sections[0].params, { effort: 'high' }, 'kept with its other parameters');
});

test('a generator offers an effort and its model\'s qualities', () => {
  const keys = [drawing('gemini-key', NB3), drawing('codex-key', SUN), drawing('codex-key', FLARE25)];
  const ctx = { providers: { resolve: (n) => keys.find((k) => k.name === n && k.pictureModels()[0] === k.model) ?? null } };
  const rows = (p, model) => {
    ctx.providers.resolve = () => p;
    return Object.fromEntries(generatorRows(ctx, p.name, model).rows.map((r) => [r.name, r]));
  };
  const nb3 = rows(keys[0], NB3);
  assert.deepEqual([nb3.effort.values, nb3.effort.default], [GEMINI_EFFORTS, 'Google’s own']);
  const sun = rows(keys[1], SUN);
  assert.deepEqual([sun.effort.values, sun.quality.values], [OPENAI_EFFORTS, OPENAI_RICH_QUALITIES]);
  const old = rows(keys[2], FLARE25);
  assert.deepEqual([old.effort, old.quality.values.includes('max')], [undefined, true]);
  const table = imageParamsTable();
  assert.match(table.find((r) => r.name === 'quality').openai.note, /xhigh and max/);
});

test('the board: each model\'s effort and quality, checked, and sent with its job', async (t) => {
  const google = drawing('gemini-key', NB3);
  const sun = drawing('codex-key', SUN);
  const list = drawers({ config: { home: '/nowhere' }, providers: { all: () => [google, sun, drawing('codex-key', FLARE25)] } });
  const [nb3, s26, f25] = list;
  assert.deepEqual([nb3.efforts, nb3.effort, nb3.qualities], [GEMINI_EFFORTS, 'medium', undefined]);
  assert.deepEqual([s26.efforts, s26.effort, s26.qualities, s26.quality], [OPENAI_EFFORTS, null, ['low', 'medium', 'high', 'xhigh', 'max'], 'medium']);
  assert.deepEqual([f25.efforts, f25.qualityScale], [[], OPENAI_QUALITY_SCALE]);

  const agent = await startTestAgent();
  t.after(() => agent.close());
  const keys = [google, sun];
  agent.ctx.providers = { all: () => keys, resolve: (n) => keys.find((k) => k.name === n) ?? null };
  const job = async (body) => {
    const res = await agent.fetch('/boards/c-mwm902m5-6y1e/jobs', { method: 'POST', headers: { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const out = await res.json();
    if (res.status === 202) await agent.ctx.boardJobs.ended('c-mwm902m5-6y1e', out.job.id);
    return { status: res.status, body: out };
  };
  const words = { kind: 'make', what: 'sticker', layer: null, prompt: 'a cat' };
  assert.equal((await job({ ...words, provider: sun.name, model: SUN, effort: 'minimal' })).status, 400);
  assert.match((await job({ ...words, provider: sun.name, model: SUN, quality: 'auto' })).body.detail, /quality is one of low, medium, high, xhigh, max on Sunburst 2\.6/);
  assert.match((await job({ ...words, provider: google.name, model: NB3, quality: 'high' })).body.detail, /Nano Banana 3 takes no quality/);
  const made = await job({ ...words, provider: sun.name, model: SUN, effort: 'high', quality: 'max' });
  assert.deepEqual([made.body.job.effort, made.body.job.quality], ['high', 'max']);
  assert.deepEqual([sun.asked[0].complexity, sun.asked[0].quality], ['high', 'max']);
  await job({ ...words, provider: sun.name, model: SUN });
  assert.deepEqual(['complexity' in sun.asked[1], sun.asked[1].quality], [false, 'medium'], 'as before: medium, its own effort');
  await job({ ...words, provider: google.name, model: NB3, effort: 'high' });
  await job({ ...words, provider: google.name, model: NB3 });
  assert.deepEqual(google.asked.map((a) => a.thinking), ['high', 'medium']);
});

/** Just enough of an element for making.js's lists. */
function el(tag, props = {}, children = []) {
  const listeners = {};
  const node = {
    tag, ...props, value: props.value ?? '', children: [...children],
    append(...kids) { this.children.push(...kids); if (this.tag === 'select' && !this.value && kids[0]) this.value = kids[0].value; },
    replaceChildren(...kids) { this.children = kids; },
    addEventListener(type, f) { (listeners[type] ??= []).push(f); },
    fire(type) { for (const f of listeners[type] ?? []) f(); },
  };
  return node;
}
const selects = (parts) => parts.map((p) => (p.tag === 'label' ? p.children[1] : p));

test('the page: each model\'s effort and quality kept in this browser, its price at that quality, a dialog\'s for this once', async () => {
  const list = drawers({ config: { home: '/nowhere' }, providers: { all: () => [drawing('gemini-key', NB3), drawing('codex-key', SUN)] } });
  const kept = new Map();
  let redrawn = 0;
  const m = createMaking({
    state: {}, el, api: { drawers: async () => ({ drawers: list, prices: { '1K': {}, '2K': {} } }) },
    saved: { get: (k, d) => (kept.has(k) ? kept.get(k) : d), set: (k, v) => kept.set(k, v) }, onChoice: () => { redrawn += 1; },
  });
  await m.drawers();
  const [nb3, s26] = list;
  assert.deepEqual(m.tuned(nb3), { effort: 'medium', quality: null }, 'Nano Banana 3 at medium, as the board was');
  assert.deepEqual(m.fromFor('maps'), { provider: nb3.provider, model: NB3, effort: 'medium' });
  m.tune(nb3, 'effort', 'high');
  assert.deepEqual([m.fromFor('maps').effort, redrawn], ['high', 1]);

  m.choose(`${s26.provider}::${SUN}`);
  assert.deepEqual(m.tuned(s26), { effort: null, quality: 'medium' });
  assert.equal(m.priceOf('1K').edit, openaiPrices('1K').edit);
  m.tune(s26, 'quality', 'max');
  m.tune(s26, 'effort', 'low');
  assert.deepEqual(m.fromFor('make'), { provider: s26.provider, model: SUN, effort: 'low', quality: 'max' });
  assert.equal(m.priceOf('1K').edit, Math.round(openaiPrices('1K').edit * OPENAI_QUALITY_SCALE.max * 1000) / 1000);
  m.tune(s26, 'effort', null);
  assert.equal(m.tuned(s26).effort, null, 'Default kept as Default');
  kept.set(`quality.${s26.provider}::${SUN}`, 'ultra');
  assert.equal(m.tuned(s26).quality, 'medium', 'one it does not take: its own');

  // The head's lists: Default first where the model has its own.
  const [effort, quality] = m.tuneParts(s26, m.tuned(s26), () => {}, { words: false });
  assert.deepEqual(effort.children.map((o) => o.value), ['', 'low', 'medium', 'high']);
  assert.deepEqual(quality.children.map((o) => o.value), ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.deepEqual(m.tuneParts(nb3, m.tuned(nb3), () => {})[0].children[1].children.map((o) => o.value), ['minimal', 'medium', 'high']);

  // A dialog: its lists start from what is kept, and are for this once.
  let changed = 0;
  const by = m.drawnBy(() => { changed += 1; }, 'edit');
  const [, , effortBox, qualityBox] = selects(by.parts[0].children);
  assert.equal(qualityBox.value, 'medium');
  qualityBox.value = 'xhigh';
  qualityBox.fire('change');
  effortBox.value = 'high';
  effortBox.fire('change');
  assert.equal(changed, 2);
  assert.deepEqual([by.from.quality, by.from.effort], ['xhigh', 'high']);
  assert.equal(by.price.edit, Math.round(openaiPrices('1K').edit * OPENAI_QUALITY_SCALE.xhigh * 1000) / 1000);
  assert.equal(m.tuned(s26).quality, 'medium', 'not kept');
});
