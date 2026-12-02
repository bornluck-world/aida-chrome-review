import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * D520: an `agy` model in the pickers reads `subs · antigravity-agy · <model>`
 * — a subscription, Antigravity's, through `agy` — not `api · agy · <model>`.
 * Only what is shown changes: the provider is still `agy`, so its record and
 * the conversations bound to it are as they were.
 */
const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
const lift = (name) => {
  const from = panelJs.indexOf(`function ${name}(`);
  assert.ok(from > 0, `${name} is in panel.js`);
  return panelJs.slice(from, panelJs.indexOf('\n}\n', from) + 2);
};
const sets = [/^const SUB_TYPES = new Set\(\[.*\]\);$/m, /^const KEY_TYPES = new Set\(\[.*\]\);$/m].map((re) => panelJs.match(re)[0]).join('\n');

const AGY = {
  name: 'agy',
  type: 'agy',
  ok: true,
  connected: true,
  model: 'gemini-4-hydrogen-low',
  models: [{ id: 'gemini-4-hydrogen-low' }, { id: 'claude-sonnet-5-5-low' }],
  options: { efforts: ['none'] },
};

test('the Chat picker names an agy model subs · antigravity-agy · <model>, with the provider still agy', () => {
  const chatChoices = new Function(`${sets}\n${lift('subTypeOf')}\n${lift('subProviderName')}\n${lift('vendorModel')}\n${lift('chatChoices')}\nreturn chatChoices;`)();
  const choices = chatChoices([AGY]);
  assert.deepEqual(choices.map((c) => c.label), [
    'subs · antigravity-agy · gemini-4-hydrogen-low',
    'subs · antigravity-agy · claude-sonnet-5-5-low',
  ]);
  assert.deepEqual(choices.map((c) => c.provider), ['agy', 'agy'], 'the binding is unchanged');
});

test('agy counts as a subscription wherever the panel asks: pictures, the API list, effort, and a name read back', () => {
  const SUB_TYPES = new Function(`${sets}\nreturn SUB_TYPES;`)();
  assert.ok(SUB_TYPES.has('agy'));

  // Sees pictures unless a model says it does not (D516: takesImages).
  const modelTakesImages = new Function('providerCache', 'selectedProvider', 'defaultProvider', 'selectedModel', `${sets}\n${lift('modelTakesImages')}\nreturn modelTakesImages;`)([AGY], null, null, null);
  assert.equal(modelTakesImages('agy', 'gemini-4-hydrogen-low'), true);

  // Kept out of Models → API: it is a card on Subs.
  const apiKeep = panelJs.match(/keep: \(item\) => !isLocal\(item\) && !SUB_TYPES\.has\(item\.type\) && !KEY_TYPES\.has\(item\.type\)/);
  assert.ok(apiKeep, 'the API list leaves subscriptions out');

  // One rung, greyed, as the card stores it.
  const effortOptionsFor = new Function(`${sets}\n${lift('effortOptionsFor')}\nreturn effortOptionsFor;`)();
  assert.deepEqual(effortOptionsFor([AGY], 'agy', 'gemini-4-hydrogen-low'), { efforts: ['none'], effort: 'none', disabled: true });

  // A choice nothing offers any more, and a tooltip, name it the same way.
  const displayChoiceLabel = new Function('providerCache', `${sets}\n${lift('subTypeOf')}\n${lift('providerShown')}\n${lift('displayChoiceLabel')}\nreturn displayChoiceLabel;`)([]);
  assert.equal(displayChoiceLabel('agy::gemini-4-hydrogen-low'), 'antigravity-agy · gemini-4-hydrogen-low');
  assert.equal(displayChoiceLabel('codex::gpt-6.1-sol'), 'codex · gpt-6.1-sol', 'others as before');
});
