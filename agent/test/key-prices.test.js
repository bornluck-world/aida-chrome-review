import test from 'node:test';
import assert from 'node:assert/strict';

import {
  modelPrice, priceSource, PRICE_TABLES, PRICE_PAGES, PRICES_READ, LONG_ABOVE,
} from '../src/providers/key-prices.js';
import { publicKey } from '../src/providers/api-keys.js';

/**
 * What a key's models cost (D384): the vendors' pricing pages, transcribed,
 * looked up by the id a key lists, on a day.
 */

const at = (day) => ({ now: Date.parse(`${day}T12:00:00Z`) });
const ids = (s) => s.split(' ');

test('a model is priced by the id its page prints, with its cache prices', () => {
  assert.deepEqual(modelPrice('openai', 'gpt-5.5', at('2026-11-12')), {
    in: 5, cached: 0.5, out: 30,
    long: { above: 272_000, in: 10, cached: 1, out: 45 },
    fast: { in: 12.5, cached: 1.25, out: 75 },
  });
  const sol = modelPrice('openai', 'gpt-6.1-sol', at('2026-11-12'));
  assert.deepEqual([sol.in, sol.cached, sol.out, sol.write30, sol.write12h], [2, 0.1, 10, 2.5, 5]);
  assert.deepEqual(sol.fast.long, { above: 272_000, in: 8, cached: 0.4, out: 30, write30: 10, write12h: 20 });
  const flash = modelPrice('google', 'gemini-3.8-flash', at('2026-11-12'));
  assert.deepEqual([flash.in, flash.cached, flash.out, flash.storage, flash.free], [0.75, 0.075, 3.75, 0.5, true]);
  const pro = modelPrice('google', 'gemini-3.1-pro-preview', at('2026-11-12'));
  assert.deepEqual(pro.long, { above: 200_000, in: 4, cached: 0.4, out: 18 });
  assert.equal(pro.free, false);
});

test('a dated OpenAI snapshot is priced as the model it pins, and nothing is priced by a name that only looks close', () => {
  const snap = modelPrice('openai', 'gpt-5.4-mini-2026-03-17', at('2026-11-12'));
  assert.equal(snap.snapshotOf, 'gpt-5.4-mini');
  assert.equal(snap.in, 0.75);
  assert.equal(modelPrice('openai', 'gpt-5.4-2026-03-05', at('2026-11-12')).in, 2.5, 'not gpt-5.4-mini');
  for (const id of ids('gpt-5.4-minix gpt-5.4-mini-preview gpt-realtime-2 text-embedding-3-small gpt-5.4-mini-2026-03')) {
    assert.equal(modelPrice('openai', id, at('2026-11-12')), null, id);
  }
  // Google ids are taken only as printed: a -preview twin of a priced id is not it.
  for (const id of ids('gemini-3.7-flash gemini-3.5-flash gemini-3.1-flash-image-preview gemini-3.1-flash-lite-preview gemini-flash-latest gemma-4-31b-it')) {
    assert.equal(modelPrice('google', id, at('2026-11-12')), null, id);
  }
  // A snapshot is an OpenAI habit; a dated Google id is not stripped.
  assert.equal(modelPrice('google', 'gemini-3.8-flash-2026-01-01', at('2026-11-12')), null);
  assert.equal(modelPrice('anthropic', 'gpt-5.5'), null);
  assert.equal(modelPrice('openai', undefined), null);
  assert.equal(modelPrice('openai', 'constructor'), null, 'a table key is never an inherited one');
});

test('an announced price takes over on its day, and the next one ahead is said', () => {
  const before = modelPrice('google', 'gemini-3.8-flash', at('2026-12-31'));
  assert.deepEqual([before.in, before.cached, before.out, before.fast.in], [0.75, 0.075, 3.75, 1.35]);
  assert.equal(before.next.from, '2027-01-01');
  assert.deepEqual([before.next.in, before.next.cached, before.next.out], [1.5, 0.15, 7.5]);
  const after = modelPrice('google', 'gemini-3.8-flash', at('2027-01-01'));
  assert.deepEqual([after.in, after.cached, after.out, after.fast.in], [1.5, 0.15, 7.5, 2.7]);
  assert.equal(after.next, undefined);
  const flash = modelPrice('google', 'gemini-3.6-flash', at('2027-01-01'));
  assert.deepEqual([flash.in, flash.storage, flash.fast.out], [1.5, 1, 13.5]);
  // The table itself is never changed by a lookup.
  assert.equal(PRICE_TABLES.google['gemini-3.8-flash'].in, 0.75);
});

test('Gemini 4 as the page lists it on 2 Dec 2026: Carbon and Argon at the new price, Neon and Hydrogen added (D532)', () => {
  const row = (id) => {
    const p = modelPrice('google', id, at('2026-12-02'));
    // The cache writes ahead (D659) are their own test.
    return [p.in, p.cached, p.out, p.fast.in, p.fast.cached, p.fast.out, p.free, p.note, p.next?.from ?? null];
  };
  assert.deepEqual(row('gemini-4-carbon'), [4, 0.2, 20, 7.2, 0.36, 36, false, 'Implicit caching only.', '2027-01-12']);
  assert.deepEqual(row('gemini-4-argon'), [4, 0.2, 20, 7.2, 0.36, 36, false, 'Implicit caching only.', '2027-01-12']);
  assert.deepEqual(row('gemini-4-neon'), [3, 0.15, 15, 5.4, 0.27, 27, false, 'Implicit caching only.', '2027-01-12']);
  assert.deepEqual(row('gemini-4-hydrogen'), [1.5, 0.075, 7.5, 2.7, 0.135, 13.5, true, 'Implicit caching only.', '2027-01-12']);
  assert.equal(modelPrice('google', 'gemini-4-hydrogen-xhigh', at('2026-12-02')), null, 'only the id the page prints');
});

test('both pages as they list it on 15 Dec 2026: GPT-6.3 Astra added, the shut-down models off, Argon billed as Carbon, 2.5 Flash-Lite off (D642)', () => {
  assert.deepEqual(PRICES_READ, { openai: '2026-12-15', google: '2026-12-15' }, 'each page with the day it was read');
  const astra = modelPrice('openai', 'gpt-6.3-astra', at('2026-12-15'));
  assert.deepEqual([astra.in, astra.cached, astra.out, astra.write30, astra.write12h], [8, 0.4, 40, 10, 20]);
  assert.deepEqual(astra.long, { above: 272_000, in: 16, cached: 0.8, out: 60, write30: 20, write12h: 40 });
  assert.deepEqual([astra.fast.in, astra.fast.cached, astra.fast.out, astra.fast.long.out], [16, 0.8, 80, 120]);
  for (const id of ids('gpt-5 gpt-5-mini gpt-5-nano gpt-5-pro o3 o3-pro gpt-5-2025-08-07')) {
    assert.equal(modelPrice('openai', id, at('2026-12-15')), null, `${id} shut down on 11 Dec and is off the page`);
  }
  const before = modelPrice('google', 'gemini-4-argon', at('2026-12-14'));
  assert.deepEqual([before.in, before.out, before.billedAs ?? null], [4, 20, null], 'its own price the day before');
  const argon = modelPrice('google', 'gemini-4-argon', at('2026-12-15'));
  assert.equal(argon.billedAs, 'gemini-4-carbon');
  assert.deepEqual([argon.in, argon.cached, argon.out, argon.fast.out], [4, 0.2, 20, 36]);
  assert.equal(modelPrice('google', 'gemini-2.5-flash-lite', at('2026-12-15')), null, 'off the page');
});

test('a rerouted id is priced as the model it runs on from that day, and says so', () => {
  const before = modelPrice('google', 'gemini-2.5-pro', at('2026-11-30'));
  assert.equal(before.in, 1.25);
  assert.deepEqual(before.reroute, { from: '2026-12-01', to: 'gemini-3.8-flash' });
  assert.equal(before.billedAs, undefined);
  const after = modelPrice('google', 'gemini-2.5-pro', at('2026-12-01'));
  assert.equal(after.billedAs, 'gemini-3.8-flash');
  assert.deepEqual([after.in, after.out], [0.75, 3.75]);
  assert.equal(after.next.from, '2027-01-01', 'and the price rise of the model it runs on');
  assert.equal(modelPrice('google', 'gemini-2.5-flash', at('2026-12-02')).billedAs, 'gemini-3.5-flash-lite');
});

test('pictures carry a price per picture, or an image-output rate', () => {
  const banana = modelPrice('google', 'gemini-3.1-flash-image', at('2026-11-12'));
  assert.deepEqual(banana.perImage, { '0.5K': 0.045, '1K': 0.067, '2K': 0.101, '4K': 0.151 });
  assert.equal(banana.picture, true);
  const image = modelPrice('openai', 'gpt-image-2', at('2026-11-12'));
  assert.deepEqual([image.in, image.cached, image.imageIn, image.imageCached, image.out], [5, 1.25, 8, 2, 30]);
  assert.match(image.note, /Responses API/);
});

test('every row is a sane rate: cache cheaper than input, Fast and long prompts dearer, change dates in the future of the read', () => {
  for (const [vendor, table] of Object.entries(PRICE_TABLES)) {
    for (const [id, row] of Object.entries(table)) {
      const where = `${vendor} ${id}`;
      assert.ok(Number.isFinite(row.in) && row.in > 0, `${where} has an input price`);
      if (row.cached != null) assert.ok(row.cached < row.in, `${where} cache below input`);
      if (row.out != null) assert.ok(row.out >= row.in, `${where} output at least input`);
      if (row.write30 != null) assert.ok(row.write12h > row.write30 && row.write30 > row.in, `${where} cache writes`);
      for (const tier of [row.fast, row.long].filter(Boolean)) {
        assert.ok(tier.in > row.in, `${where} Fast or long input above standard`);
        if (tier.out != null) assert.ok(tier.out > row.out, `${where} Fast or long output above standard`);
      }
      for (const change of row.changes ?? []) {
        assert.match(change.from, /^\d{4}-\d{2}-\d{2}$/);
        assert.ok(change.from > PRICES_READ[vendor], `${where} change still ahead when read`);
      }
      if (row.reroute) assert.ok(table[row.reroute.to], `${where} reroutes to a priced model`);
    }
  }
  assert.deepEqual(Object.keys(LONG_ABOVE).sort(), Object.keys(PRICE_PAGES).sort());
  assert.deepEqual(Object.keys(PRICES_READ).sort(), Object.keys(PRICE_PAGES).sort());
  assert.deepEqual(priceSource('google'), { page: PRICE_PAGES.google, read: PRICES_READ.google });
  assert.equal(priceSource('nobody'), null);
});

test('a key\'s models carry their price, and the key says where prices came from', () => {
  const shown = publicKey({
    id: 'openai-x', label: 'X', vendor: 'openai', key: ['sk', 'proj', 'abcdefghijklmnop'].join('-'),
    models: [{ id: 'gpt-5.5' }, { id: 'gpt-realtime-2' }],
  }, at('2026-11-12'));
  assert.equal(shown.models[0].price.cached, 0.5);
  assert.equal('price' in shown.models[1], false, 'a model its page does not list has no price');
  assert.deepEqual(shown.prices, { page: PRICE_PAGES.openai, read: PRICES_READ.openai });
  const google = publicKey({ id: 'google-x', label: 'G', vendor: 'google', key: 'k', models: [{ id: 'gemini-4-argon' }] }, at('2026-12-01'));
  assert.equal(google.models[0].price.in, 4, 'priced on the day it is shown');
  assert.equal(google.prices.page, PRICE_PAGES.google);
});

test('OpenAI as the page lists it on 2 Dec 2026: GPT-6.2 added, GPT-5.6 Sol after its promotion, the deprecated dated, the old picture models off (D534)', () => {
  const astra = modelPrice('openai', 'gpt-6.2-astra', at('2026-12-02'));
  assert.deepEqual([astra.in, astra.cached, astra.out, astra.write30, astra.write12h], [8, 0.4, 40, 10, 20]);
  assert.deepEqual(astra.long, { above: 272_000, in: 16, cached: 0.8, out: 60, write30: 20, write12h: 40 });
  assert.deepEqual(astra.fast.long, { above: 272_000, in: 32, cached: 1.6, out: 120, write30: 40, write12h: 80 });
  assert.deepEqual([astra.fast.in, astra.fast.cached, astra.fast.out], [16, 0.8, 80]);
  const sol = modelPrice('openai', 'gpt-6.2-sol', at('2026-12-02'));
  assert.deepEqual([sol.in, sol.cached, sol.out, sol.long.in, sol.fast.out, sol.fast.long.out], [2, 0.1, 10, 4, 20, 30]);
  const old = modelPrice('openai', 'gpt-5.6-sol', at('2026-12-02'));
  assert.deepEqual([old.in, old.cached, old.out, old.write30, old.write12h], [5, 0.5, 30, 6.25, 12.5]);
  assert.deepEqual([old.long.in, old.long.cached, old.long.out, old.fast.in, old.fast.out, old.fast.long.out], [10, 1, 45, 10, 60, 90]);
  assert.equal(old.note, undefined, 'no promotion said any more');
  const shuts = (id) => modelPrice('openai', id, at('2026-12-02')).note;
  // GPT-5, its Pro, Mini and Nano, o3 and o3 Pro: shut down on 11 Dec, off the table since D642.
  for (const id of ids('gpt-4.1 gpt-4.1-mini gpt-4o gpt-4o-mini')) assert.equal(shuts(id), 'Deprecated: shuts down January 14, 2027.', id);
  for (const id of ids('gpt-5.1 gpt-5.3-codex gpt-5.4-nano')) assert.equal(shuts(id), 'Deprecated: shuts down April 1, 2027.', id);
  assert.equal(shuts('gpt-4o-2024-08-06'), 'Deprecated: shuts down January 14, 2027.', 'a snapshot says it too');
  for (const id of ids('gpt-5.4 gpt-5.5 gpt-6.1-sol gpt-5.2')) assert.equal(shuts(id), undefined, id);
  for (const id of ids('gpt-image-1.5 chatgpt-image-latest gpt-image-1-mini')) assert.equal(modelPrice('openai', id, at('2026-12-02')), null, id);
  assert.equal(modelPrice('openai', 'gpt-image-2', at('2026-12-02')).out, 30);
});

test('D659: from 12 Jan 2027 Gemini 4\'s cache writes cost 1.25x input, which Google counts nowhere, so a turn says it leaves them out', async () => {
  const { turnCost } = await import('../src/chat/cost.js');
  for (const [id, input, fastIn] of [['gemini-4-carbon', 4, 7.2], ['gemini-4-neon', 3, 5.4], ['gemini-4-hydrogen', 1.5, 2.7]]) {
    const before = modelPrice('google', id, at('2027-01-11'));
    assert.deepEqual([before.write, before.next.from, before.next.write, before.next.in], [undefined, '2027-01-12', input * 1.25, input], id);
    const after = modelPrice('google', id, at('2027-01-12'));
    assert.deepEqual([after.in, after.write, after.fast.write, after.next ?? null], [input, input * 1.25, fastIn * 1.25, null], id);
    assert.match(after.note, /Cache writes cost 1\.25× input from 12 Jan 2027/);
  }
  const spend = { calls: [{ in: 10_000, read: 8_000, out: 500 }] };
  const now = turnCost(spend, { vendor: 'google', model: 'gemini-4-carbon', now: at('2027-01-11').now });
  assert.deepEqual([now.usd, now.writesLeftOut ?? false], [0.0196, false]);
  const later = turnCost(spend, { vendor: 'google', model: 'gemini-4-carbon', now: at('2027-01-12').now });
  assert.deepEqual([later.usd, later.writesLeftOut], [0.0196, true], 'the same, said to be at least that');
  assert.equal(turnCost(spend, { vendor: 'google', model: 'gemini-3.8-flash', now: at('2027-01-12').now }).writesLeftOut, undefined);
});

test('D665: the Healthcare configurations a key lists, at the page\'s prices', () => {
  const at29 = at('2026-12-29');
  const row = (id) => {
    const p = modelPrice('openai', id, at29);
    return [p.in, p.cached, p.out, p.write30 ?? null, p.write12h ?? null, p.long.in, p.long.out, p.fast.in, p.fast.out, p.fast.write30 ?? null];
  };
  assert.deepEqual(row('gpt-6.3-astra-healthcare'), [8, 0.4, 40, 10, 20, 16, 60, 16, 80, null]);
  assert.deepEqual(row('gpt-6.2-astra-healthcare'), [8, 0.4, 40, 10, 20, 16, 60, 16, 80, null]);
  assert.deepEqual(row('gpt-6.2-sol-healthcare'), [2, 0.1, 10, 2.5, 5, 4, 15, 4, 20, null]);
  assert.deepEqual(row('gpt-6.1-sol-healthcare'), [2, 0.1, 10, null, null, 4, 15, 4, 20, null], 'no write on the page');
  assert.deepEqual(row('gpt-6.1-terra-healthcare'), [1, 0.05, 5, 1.25, 2.5, 2, 7.5, 2, 10, null]);
  assert.deepEqual(row('gpt-6-astra-healthcare'), [10, 1, 50, null, null, 20, 75, 20, 100, null], 'no write on the page');
  assert.deepEqual(row('gpt-6-luna-healthcare'), [0.1, 0.01, 0.5, 0.125, 0.25, 0.2, 0.75, 0.2, 1, null]);
  assert.equal(modelPrice('openai', 'gpt-6-luna-healthcare', at29).long.above, 272_000);
  for (const id of ['gpt-6.3-astra-law', 'gpt-6.2-cyber', 'gpt-6-rosalind']) assert.equal(modelPrice('openai', id, at29), null, `${id}: no key lists it yet`);
});
