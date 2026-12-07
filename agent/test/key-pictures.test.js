import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * D597: a picture attached in a chat on an OpenAI or a Google key's model is
 * sent. The panel had it seeing only on a subscription, or where a model said
 * `images: true`, which only OpenRouter's catalogue says; so the picture was
 * dropped with "cannot read images". The agent's `canSee` already had both
 * keys seeing, and both adapters send one.
 */

const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
const showJs = readFileSync(new URL('../src/chat/show.js', import.meta.url), 'utf8');
const slice = (name) => {
  const at = panelJs.indexOf(`\nfunction ${name}(`);
  assert.ok(at >= 0, `${name} is in panel.js`);
  return panelJs.slice(at, panelJs.indexOf('\n}\n', at) + 3);
};
const constLine = (name) => panelJs.match(new RegExp(`^const ${name} = .*$`, 'm'))[0];

function lift(providers, provider, model, attached = []) {
  const code = [constLine('SUB_TYPES'), constLine('SEEING_KEY_TYPES'), slice('modelTakesImages'), slice('composeUserContent'),
    'return { modelTakesImages, composeUserContent };'].join('\n');
  return new Function('providerCache', 'selectedProvider', 'defaultProvider', 'selectedModel', 'attachedTabsContext', code)(
    providers, provider, provider, model, attached);
}

const PROVIDERS = [
  { name: 'openai-mine', type: 'codex-key', models: [{ id: 'gpt-5.4-mini' }, { id: 'gpt-3.5-turbo', images: false }] },
  { name: 'google-mine', type: 'gemini-key', models: [{ id: 'gemini-3.8-flash' }] },
  { name: 'openrouter-mine', type: 'openrouter-key', models: [{ id: 'a/sees', images: true }, { id: 'a/blind', images: false }, { id: 'a/unsaid' }] },
  { name: 'stand', type: 'openai-compat', models: [{ id: 'unsaid' }, { id: 'sees', images: true }] },
  { name: 'codex', type: 'codex', models: ['gpt-5.5'] },
  { name: 'llama', type: 'local', models: [{ id: 'm', images: true }] },
];
const sees = (provider, model) => lift(PROVIDERS, provider, model).modelTakesImages();

test('an OpenAI and a Google key\'s models read pictures unless one says it does not (D597)', () => {
  assert.equal(sees('openai-mine', 'gpt-5.4-mini'), true);
  assert.equal(sees('google-mine', 'gemini-3.8-flash'), true);
  assert.equal(sees('openai-mine', 'gpt-3.5-turbo'), false, 'images: false still wins');
});

test('everything else is as it was: OpenRouter and endpoints by their flag, subscriptions see, local never (D597)', () => {
  assert.deepEqual([sees('openrouter-mine', 'a/sees'), sees('openrouter-mine', 'a/blind'), sees('openrouter-mine', 'a/unsaid')], [true, false, false]);
  assert.deepEqual([sees('stand', 'unsaid'), sees('stand', 'sees')], [false, true]);
  assert.equal(sees('codex', 'gpt-5.5'), true);
  assert.equal(sees('llama', 'm'), false);
});

test('a key chat\'s message carries the attached picture before its words (D597)', () => {
  const picture = { image: true, mediaType: 'image/png', data: 'iVBOR' };
  const { composeUserContent } = lift(PROVIDERS, 'google-mine', 'gemini-3.8-flash', [picture]);
  assert.deepEqual(composeUserContent('What is written on it?'), [
    { type: 'image', mediaType: 'image/png', data: 'iVBOR' },
    { type: 'text', text: 'What is written on it?' },
  ]);
});

test('the panel\'s seeing keys are the agent\'s (D597)', () => {
  const agent = new Set(showJs.match(/const SEEING_TYPES = new Set\(\[([^\]]*)\]\)/)[1].match(/'[^']+'/g).map((x) => x.slice(1, -1)));
  const panel = new Set(constLine('SEEING_KEY_TYPES').match(/'[^']+'/g).map((x) => x.slice(1, -1)));
  for (const type of panel) assert.ok(agent.has(type), `${type} sees on the agent too`);
  for (const type of ['codex-key', 'gemini-key']) assert.ok(panel.has(type), type);
});
