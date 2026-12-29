import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { startTestAgent } from './helpers.js';
import { NO_DRAWER, boardModel, drawers } from '../src/board-jobs.js';
import { readTray } from '../src/boards.js';
import { openaiPrices, prices } from '../src/chat/board-maps.js';
import { encodePng } from '../src/chat/cutout.js';
import { readDownloads } from '../src/downloads.js';
import { openaiPictureCost } from '../src/providers/key-prices.js';
import { createMaking, drawerKey } from '../../extension/drawboard/making.js';

/**
 * D653: Sunburst and Flare on the drawboard, beside Nano Banana 3: which can
 * do what, the model chosen in the head, and the board and keys read again.
 * Stand-ins answer; nothing is sent to OpenAI or Google.
 */

const BOARD = 'c-mwm902m5-6y1e';
const NB3 = 'gemini-nano-banana-3';
const SUN = 'gpt-image-2.6-sunburst';
const FLARE25 = 'gpt-image-2.5-flare';
const png = (w, h) => encodePng({ width: w, height: h, data: Buffer.alloc(w * h * 4, 200) });
/** As OpenAI counted an edit of one picture at 1K, medium (measured). */
const USAGE = { input_tokens: 1040, input_tokens_details: { image_tokens: 1008, text_tokens: 32 }, output_tokens: 687 };

const openaiKey = (models, generateImage = null) => ({ name: 'openai-one', label: 'Work', type: 'codex-key', pictureModels: () => models, generateImage });
const googleKey = (generateImage = null) => ({ name: 'google-one', label: 'Studio', type: 'gemini-key', pictureModels: () => ['gemini-3-pro-image', NB3], generateImage });
const ctxOf = (...keys) => ({ config: { home: '/nowhere' }, providers: { all: () => keys } });

test('which models are offered on a board, by what names, and for what', () => {
  const said = (type, model) => boardModel(type, model)?.name ?? null;
  assert.equal(said('gemini-key', NB3), 'Nano Banana 3');
  assert.equal(said('codex-key', SUN), 'Sunburst 2.6');
  assert.equal(said('codex-key', 'gpt-image-2.6-flare'), 'Flare 2.6');
  assert.equal(said('codex-key', 'gpt-image-2.5-sunburst-2026-09-08'), 'Sunburst 2.5 (2026-09-08)');
  for (const m of ['gpt-image-2', 'gpt-image-latest', 'gpt-image-1-mini']) assert.equal(said('codex-key', m), null, m);
  // Not by OpenRouter or a sign-in, nor Google's others.
  assert.equal(said('openrouter-key', `openai/${SUN}`), null);
  assert.equal(said('codex', SUN), null);
  assert.equal(said('gemini-key', 'gemini-3-pro-image'), null);

  // An SVG of a picture too since D668.
  assert.deepEqual(boardModel('codex-key', SUN).can, ['edit', 'make', 'svg', 'svg-picture']);
  assert.deepEqual(boardModel('codex-key', FLARE25).can, ['edit', 'make'], 'an SVG is 2.6’s alone');
  const list = drawers(ctxOf(openaiKey([SUN, FLARE25, 'gpt-image-2']), googleKey()));
  assert.deepEqual(list.map((d) => d.name), ['Nano Banana 3', 'Sunburst 2.6', 'Flare 2.5']);
  assert.deepEqual([list[0].prices['1K'], list[1].prices['2K']], [prices('1K'), openaiPrices('2K')]);
  const only = ctxOf(openaiKey([SUN, FLARE25]));
  for (const need of ['maps', 'split', 'read']) assert.deepEqual(drawers(only, need), [], need);
  assert.deepEqual(drawers(only, 'svg-picture').map((d) => d.model), [SUN], 'Flare 2.5 makes no SVG at all');
  assert.deepEqual(drawers(only, 'svg').map((d) => d.model), [SUN]);
});

test('what an OpenAI picture cost, by the tokens it counted', () => {
  assert.equal(openaiPictureCost(SUN, USAGE).toFixed(4), '0.0288');
  assert.equal(openaiPictureCost('gpt-image-1', USAGE), null, 'no price known');
  assert.equal(openaiPictureCost(SUN, null), null);
  assert.equal(openaiPictureCost(SUN, {}), null);
});

/** An agent with a board of one picture, its pixels saved, and these keys. */
async function boardWith(t, keys, { w = 160, h = 90 } = {}) {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  agent.ctx.providers = { all: () => keys, resolve: (n) => keys.find((k) => k.name === n) ?? null };
  const call = async (path, { method = 'GET', body, raw } = {}) => {
    const res = await agent.fetch(`/boards/${path}`, {
      method,
      headers: { authorization: `Bearer ${agent.token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(raw ? { 'content-type': 'image/png' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : raw,
    });
    const text = await res.text();
    try { return { status: res.status, body: JSON.parse(text) }; } catch { return { status: res.status, body: text }; }
  };
  await call(BOARD, { method: 'PUT', body: { width: w, height: h, layers: [{ id: 'l001', kind: 'image', name: 'Street', w, h }], opsSeen: 0 } });
  await call(`${BOARD}/layers/l001`, { method: 'PUT', raw: png(w, h) });
  const job = async (body) => {
    const res = await call(`${BOARD}/jobs`, { method: 'POST', body });
    if (res.status !== 202) return res;
    await agent.ctx.boardJobs.ended(BOARD, res.body.job.id);
    return { status: 202, body: (await call(`${BOARD}/jobs/${res.body.job.id}`)).body };
  };
  return { home: agent.ctx.config.home, call, job };
}

test('an edit and Create by Sunburst: its own shapes and quality, its cost kept, the rest as Nano Banana 3', async (t) => {
  const asked = [];
  const key = openaiKey([SUN], async (args) => { asked.push(args); return { data: png(160, 90), mediaType: 'image/png', model: SUN, usage: USAGE }; });
  const { home, call, job } = await boardWith(t, [key, googleKey(() => assert.fail('Google was asked'))]);
  const by = { provider: 'openai-one', model: SUN };
  const edited = (await job({ kind: 'edit', layer: 'l001', prompt: 'Paint it red', ...by })).body.job;
  assert.deepEqual([edited.state, edited.model, edited.cost], ['done', SUN, 0.0288]);
  const [a] = asked;
  assert.deepEqual([a.model, a.aspectRatio, a.resolution, a.quality, a.references.length, 'thinking' in a], [SUN, '16:9', '1K', 'medium', 1, false]);
  assert.deepEqual(readTray(BOARD, home).pictures.map((p) => [p.section, p.model, p.cost]), [['Edit this layer', SUN, 0.0288]]);

  await call(`${BOARD}/input/board`, { method: 'PUT', raw: png(40, 320) });
  await job({ kind: 'make', what: 'light', layer: null, opts: { time: 'night' }, ...by });
  assert.equal(asked.at(-1).aspectRatio, '9:16', '1:8 is not one of its shapes: padded to the nearest');
  const sticker = (await job({ kind: 'make', what: 'sticker', layer: null, prompt: 'a cat', ratio: '8:1', ...by })).body.job;
  assert.equal(sticker.state, 'done');
  assert.deepEqual([asked.at(-1).aspectRatio, asked.at(-1).transparent], ['21:9', true]);
});

test('an SVG by Flare from words alone: kept in Downloads, with no picture for Made', async (t) => {
  const asked = [];
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9"><circle r="4"/></svg>';
  const key = openaiKey(['gpt-image-2.6-flare'], async (args) => { asked.push(args); return { data: Buffer.from(svg), mediaType: 'image/svg+xml', model: 'gpt-image-2.6-flare', usage: { output_tokens: 1449, input_tokens: 88 } }; });
  const { home, call, job } = await boardWith(t, [key]);
  const made = (await job({ kind: 'svg', prompt: 'a moon', ratio: '1:1' })).body.job;
  assert.deepEqual([made.state, made.files.map((f) => f.mediaType)], ['done', ['image/svg+xml']]);
  assert.ok(made.cost > 0.04);
  assert.deepEqual([asked[0].outputFormat, asked[0].references, 'svg' in asked[0]], ['svg', [], false]);
  assert.equal((await call(`${BOARD}/jobs/${made.id}/files/picture.svg`)).body, svg);
  assert.deepEqual(readTray(BOARD, home).pictures, []);
  assert.deepEqual(Object.values(readDownloads(home)).map((d) => d.kind), ['svg']);
});

test('what they cannot do is refused before anything is spent, and goes to Nano Banana 3 where none is named', async (t) => {
  const none = () => assert.fail('asked');
  const alone = await boardWith(t, [openaiKey([SUN], none)]);
  await alone.call(`${BOARD}/input/board`, { method: 'PUT', raw: png(16, 9) });
  for (const body of [{ kind: 'maps', layer: 'l001', maps: ['depth'] }, { kind: 'split', layer: 'l001' }, { kind: 'read', layer: 'l001' }]) {
    const res = await alone.job(body);
    assert.deepEqual([res.status, res.body.detail], [409, NO_DRAWER], JSON.stringify(body));
  }
  const old = await boardWith(t, [openaiKey([FLARE25], none)]);
  assert.match((await old.job({ kind: 'svg', prompt: 'x' })).body.detail, /Flare 2\.6 on an OpenAI key/);

  const asked = [];
  const both = await boardWith(t, [openaiKey([SUN], none), googleKey(async (args) => { asked.push(args); return { text: '["RUE"]', data: png(160, 90), mediaType: 'image/png', cost: 0.05 }; })]);
  assert.match((await both.job({ kind: 'maps', layer: 'l001', maps: ['depth'], provider: 'openai-one', model: SUN })).body.detail, /^Sunburst 2\.6 cannot do this: choose Nano Banana 3/);
  assert.match((await both.job({ kind: 'edit', layer: 'l001', prompt: 'x', provider: 'openai-one', model: 'gpt-image-2.6-flare' })).body.detail, /no longer ticked/);
  assert.equal((await both.job({ kind: 'maps', layer: 'l001', maps: ['depth'] })).body.job.model, NB3);
  assert.equal(asked[0].thinking, 'medium');
});

test('the page: the model chosen does what it can, Nano Banana 3 the rest, each at its own price', async () => {
  const list = drawers(ctxOf(openaiKey([SUN]), googleKey()));
  const kept = new Map();
  let redrawn = 0;
  const make = (found) => createMaking({
    state: {}, el: () => ({}), api: { drawers: async () => { if (!found) throw new Error('not reached'); return { drawers: found, prices: {} }; } },
    saved: { get: (k, d) => kept.get(k) ?? d, set: (k, v) => kept.set(k, v) }, onChoice: () => { redrawn += 1; },
  });
  const m = make(list);
  await m.drawers();
  assert.equal(m.drawerFor('make').name, 'Nano Banana 3', 'as it was, until another is chosen');
  m.choose(drawerKey(list[1]));
  assert.equal(redrawn, 1);
  // At medium quality unless another is chosen (D656), so the price on the button is the price.
  assert.deepEqual(m.fromFor('make'), { provider: 'openai-one', model: SUN, quality: 'medium' });
  assert.deepEqual(['maps', 'split', 'read', 'svg-picture', 'svg'].map((n) => m.drawerFor(n).name), ['Nano Banana 3', 'Nano Banana 3', 'Nano Banana 3', 'Sunburst 2.6', 'Sunburst 2.6']);
  assert.deepEqual([m.priceOf('1K').edit, m.priceOf('1K', 'maps').map, m.priceOf('1K', 'read').read], [openaiPrices('1K').edit, prices('1K').map, 0.01]);
  assert.equal(m.busy(), false);

  // Another visit finds the choice; unticked since, the first left.
  const later = make(list);
  await later.drawers();
  assert.equal(later.drawerFor('edit').name, 'Sunburst 2.6');
  const gone = make(list.slice(0, 1));
  await gone.drawers();
  assert.equal(gone.drawerFor('edit').name, 'Nano Banana 3');
  const without = make([]);
  await without.drawers();
  assert.equal(without.drawerFor('make'), null);
  assert.match(without.noneFor('make'), /Sunburst or Flare on an OpenAI key/);
  assert.equal(without.noneFor('maps'), NO_DRAWER);
  const lost = make(null);
  await lost.drawers();
  assert.equal(lost.noneFor('make'), 'not reached');
});

test('the head: a list of models in the chip, and Refresh beside it, which saves first and leaves what is being made', () => {
  const read = (f) => readFileSync(new URL(`../../extension/drawboard/${f}`, import.meta.url), 'utf8');
  const html = read('index.html');
  assert.match(html, /id="drawsChip" hidden><i class="dot"><\/i><select id="drawsWith"[\s\S]{0,400}<button type="button" class="icon-btn" id="boardRefresh"/);
  assert.match(read('look.js'), /\n {2}refresh: '/);
  const board = read('board.js');
  const body = board.slice(board.indexOf('async function refresh()'), board.indexOf("$('boardRefresh').addEventListener"));
  const at = (s) => { assert.ok(body.includes(s), s); return body.indexOf(s); };
  assert.ok(at('await saveNow();') < at('await openBoard(state.id, { again: true });'), 'saved before it is read again');
  at('paramsCache.clear();');
  at('await making.drawers();');
  at('making.busy() || create.busy || shown.on || split.picking');
  assert.match(board, /if \(!again\) fit\(\);/);
});
