import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * A rate limit says the provider's own words (D486), so it shows whether it
 * is the account's quota or the model's capacity, and when it clears.
 */

const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');

function loadExplain() {
  const start = panelJs.indexOf('\nfunction explain(event) {');
  const end = panelJs.indexOf('\n}\n', start) + 3;
  assert.ok(start > 0 && end > start);
  // eslint-disable-next-line no-new-func
  return new Function('STALE_WORKER', `${panelJs.slice(start, end)}\nreturn explain;`)('stale');
}

test('a rate limit shows what the provider said, and the fixed line when it said nothing', () => {
  const explain = loadExplain();
  assert.equal(
    explain({ code: 'rate_limited', message: 'Antigravity: Resource has been exhausted (e.g. check quota).' }),
    'Rate limited by the provider — Antigravity: Resource has been exhausted (e.g. check quota).',
  );
  assert.equal(explain({ code: 'rate_limited' }), 'Rate limited by the provider — try again shortly.');
  assert.equal(explain({ code: 'rate_limited', message: 'Rate limited.' }), 'Rate limited by the provider — try again shortly.', 'a bare echo adds nothing');
  assert.equal(explain({ code: 'unauthorized' }), 'The provider rejected the API key.');
});
