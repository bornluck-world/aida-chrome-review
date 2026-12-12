import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { startTestAgent } from './helpers.js';
import { createRegistry } from '../src/providers/index.js';
import { selectedModels, setSelectedModels, allSelections } from '../src/providers/selection.js';
import { modelsTab, setModelsTab, MODELS_TABS, setSubExpanded, subsExpanded } from '../src/panel-state.js';
import { saveSub, subEffort } from '../src/subs/store.js';
import { createAntigravityProvider } from '../src/providers/antigravity.js';

/**
 * Which models are offered in Chat, for the two sources that had no say in it.
 *
 * A subscription has had a tick list since it had more models than anyone
 * wanted; a local or API provider had none, so the Chat dropdown was every
 * model in every catalog. These are the ticks for those two, the tab strip that
 * now leads with Subs, and the effort control that left the Models view for the
 * composer that spends it.
 */

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const panelJs = readFileSync(join(root, 'extension/sidepanel/panel.js'), 'utf8');
const panelHtml = readFileSync(join(root, 'extension/sidepanel/index.html'), 'utf8');
const panelCss = readFileSync(join(root, 'extension/sidepanel/panel.css'), 'utf8');

/**
 * A throwaway `.aida` **and** a throwaway user home.
 *
 * The second half is not optional in any file that touches the subs store:
 * `readSub` re-syncs from the CLI credential files under `os.homedir()` on
 * every call, whatever `home` it was handed, so a test reading a subscription
 * back gets the developer's live refresh token and prints it in an assertion
 * diff. That has happened twice; this file is written with it already known.
 */
function withHome(fn) {
  const home = mkdtempSync(join(tmpdir(), 'aida-ticks-'));
  const userHome = mkdtempSync(join(tmpdir(), 'aida-ticks-user-'));
  const prior = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
  process.env.USERPROFILE = userHome;
  process.env.HOME = userHome;
  try {
    return fn(home);
  } finally {
    for (const [key, value] of Object.entries(prior)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(home, { recursive: true, force: true });
    rmSync(userHome, { recursive: true, force: true });
  }
}

const auth = (agent) => ({ authorization: `Bearer ${agent.token}` });

const json = (agent, body) => ({
  method: 'PUT',
  headers: { ...auth(agent), 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

/* ---------- the store ---------- */

test('a provider that has never been ticked offers nothing, and writes nothing', () => {
  withHome((home) => {
    // The opposite of a subscription, on purpose: a catalog lists what a vendor
    // sells, so seeding it would fill the picker with models this machine has
    // no key for. `[]` and absent therefore say the same thing, and nothing
    // here has to tell them apart.
    assert.deepEqual(selectedModels('luna', { home }), []);
    assert.deepEqual(allSelections({ home }), {});
    assert.equal(existsSync(join(home, 'models.json')), false);
  });
});

test('ticks are stored under .aida, per provider, deduplicated', () => {
  withHome((home) => {
    assert.deepEqual(setSelectedModels('luna', ['a', 'b', 'a'], { home }), ['a', 'b']);
    setSelectedModels('qwen', ['q'], { home });

    assert.deepEqual(selectedModels('luna', { home }), ['a', 'b']);
    assert.deepEqual(allSelections({ home }), { luna: ['a', 'b'], qwen: ['q'] });

    const raw = JSON.parse(readFileSync(join(home, 'models.json'), 'utf8'));
    assert.deepEqual(raw, { luna: { models: ['a', 'b'] }, qwen: { models: ['q'] } });
  });
});

test('un-ticking everything is a choice that survives, and one list does not disturb another', () => {
  withHome((home) => {
    setSelectedModels('luna', ['a'], { home });
    setSelectedModels('qwen', ['q'], { home });
    setSelectedModels('luna', [], { home });
    assert.deepEqual(selectedModels('luna', { home }), []);
    assert.deepEqual(selectedModels('qwen', { home }), ['q'], 'the other list is untouched');
  });
});

test('a models.json edited into nonsense reads as no ticks rather than throwing', () => {
  withHome((home) => {
    writeFileSync(join(home, 'models.json'), 'not json at all');
    assert.deepEqual(selectedModels('luna', { home }), []);
    // And a write over it still works — losing a tick is not worth a failure.
    assert.deepEqual(setSelectedModels('luna', ['a'], { home }), ['a']);
  });
});

/* ---------- the route ---------- */

async function agentWithProviders(t, providers) {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  agent.ctx.providers = createRegistry({ providers });
  return agent;
}

test('GET /providers reports what each local or API provider has ticked', async (t) => {
  process.env.AIDA_PROVIDER_SHOP_KEY = 'k';
  t.after(() => { delete process.env.AIDA_PROVIDER_SHOP_KEY; });
  const agent = await agentWithProviders(t, {
    shop: {
      type: 'openai-compat',
      baseUrl: 'http://127.0.0.1:1/v1',
      model: 'one',
      models: [{ id: 'one' }, { id: 'two' }],
    },
  });

  const before = await (await agent.fetch('/providers', { headers: auth(agent) })).json();
  assert.deepEqual(
    before.providers.find((p) => p.name === 'shop').selected,
    [],
    'nothing is offered until something is ticked',
  );

  const put = await agent.fetch('/providers/shop/models', json(agent, { models: ['two'] }));
  assert.equal(put.status, 200);
  assert.deepEqual((await put.json()).models, ['two']);

  const after = await (await agent.fetch('/providers', { headers: auth(agent) })).json();
  assert.deepEqual(after.providers.find((p) => p.name === 'shop').selected, ['two']);
  // Written where the panel says it is: `.aida`, not the config file, which is
  // meant to be committed and is untouched by a tick.
  assert.equal(existsSync(join(agent.ctx.config.home, 'models.json')), true);
  assert.equal(existsSync(agent.ctx.config.configFile), false);
});

test('a tick cannot name a model the provider does not offer', async (t) => {
  process.env.AIDA_PROVIDER_SHOP_KEY = 'k';
  t.after(() => { delete process.env.AIDA_PROVIDER_SHOP_KEY; });
  const agent = await agentWithProviders(t, {
    shop: { type: 'openai-compat', baseUrl: 'http://127.0.0.1:1/v1', model: 'one', models: [{ id: 'one' }] },
  });

  const res = await agent.fetch('/providers/shop/models', json(agent, { models: ['one', 'invented'] }));
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.error, 'unknown_model');
  assert.match(body.detail, /invented/);
  // And nothing was half-saved: a rejected list leaves the old one standing.
  assert.deepEqual(selectedModels('shop', { home: agent.ctx.config.home }), []);
});

test('D636: a tick for a model the list has since dropped is left out, not a reason to refuse the rest', async (t) => {
  process.env.AIDA_PROVIDER_SHOP_KEY = 'k';
  t.after(() => { delete process.env.AIDA_PROVIDER_SHOP_KEY; });
  const agent = await agentWithProviders(t, {
    shop: { type: 'openai-compat', baseUrl: 'http://127.0.0.1:1/v1', model: 'one', models: [{ id: 'one' }, { id: 'two' }] },
  });
  const home = { home: agent.ctx.config.home };
  // Ticked when the shortlist still had them.
  setSelectedModels('shop', ['retired-a', 'retired-b'], home);

  // The panel is not sent them.
  const listed = await (await agent.fetch('/providers', { headers: auth(agent) })).json();
  assert.deepEqual(listed.providers.find((p) => p.name === 'shop').selected, []);

  // A panel that still sends them is not refused: they are left out, the new tick saved.
  const res = await agent.fetch('/providers/shop/models', json(agent, { models: ['retired-a', 'retired-b', 'two'] }));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { name: 'shop', models: ['two'], dropped: ['retired-a', 'retired-b'] });
  assert.deepEqual(selectedModels('shop', home), ['two']);

  // A model it never offered, and nobody ticked, is still refused.
  const invented = await agent.fetch('/providers/shop/models', json(agent, { models: ['two', 'invented'] }));
  assert.equal(invented.status, 400);
  assert.equal((await invented.json()).error, 'unknown_model');
  assert.deepEqual(selectedModels('shop', home), ['two']);
});

test('D636: the panel keeps what the agent saved, and draws the boxes again when a save fails', () => {
  const at = panelJs.indexOf('async function flushProviderModels(');
  const body = panelJs.slice(at, panelJs.indexOf('\n}\n', at));
  assert.match(body, /if \(!res\.ok\) \{[\s\S]*?loadProviders\(\);\n\s*return;/);
  assert.match(body, /const kept = Array\.isArray\(res\.data\?\.models\) \? res\.data\.models : models;/);
  assert.match(body, /selected: kept/);
});

test('a provider that serves one model offers exactly that one', async (t) => {
  process.env.AIDA_PROVIDER_SHOP_KEY = 'k';
  t.after(() => { delete process.env.AIDA_PROVIDER_SHOP_KEY; });
  const agent = await agentWithProviders(t, {
    shop: { type: 'openai-compat', baseUrl: 'http://127.0.0.1:1/v1', model: 'only' },
  });

  const ok = await agent.fetch('/providers/shop/models', json(agent, { models: ['only'] }));
  assert.equal(ok.status, 200);
  const no = await agent.fetch('/providers/shop/models', json(agent, { models: ['other'] }));
  assert.equal(no.status, 400);
});

test('a tick list must be an array of strings, and an unknown provider is a 404', async (t) => {
  process.env.AIDA_PROVIDER_SHOP_KEY = 'k';
  t.after(() => { delete process.env.AIDA_PROVIDER_SHOP_KEY; });
  const agent = await agentWithProviders(t, {
    shop: { type: 'openai-compat', baseUrl: 'http://127.0.0.1:1/v1', model: 'one' },
  });

  const bad = await agent.fetch('/providers/shop/models', json(agent, { models: 'two' }));
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).error, 'invalid_request');

  const missing = await agent.fetch('/providers/nowhere/models', json(agent, { models: [] }));
  assert.equal(missing.status, 404);
});

test('a subscription is sent to its own route rather than given a second tick list', async (t) => {
  const agent = await agentWithProviders(t, { antigravity: { type: 'antigravity' } });

  const listed = await (await agent.fetch('/providers', { headers: auth(agent) })).json();
  const sub = listed.providers.find((p) => p.name === 'antigravity');
  assert.equal(
    sub.selected,
    undefined,
    'a subscription keeps its ticks beside its credential — one question, one answer',
  );

  const res = await agent.fetch('/providers/antigravity/models', json(agent, { models: [] }));
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, 'use_subs_route');
});

/* ---------- the tab strip ---------- */

test('the Models tabs are ordered Subs, API, Keys, Local, Web — in the markup and in the state (D531)', () => {
  assert.deepEqual(MODELS_TABS, ['subs', 'api', 'keys', 'local', 'web']);
  const order = [...panelHtml.matchAll(/id="models(Subs|Api|Local|Web|Keys)Btn"/g)].map((m) => m[1]);
  assert.deepEqual(order, ['Subs', 'Api', 'Keys', 'Local', 'Web']);
  // Whichever is marked active in the markup has to be the one the panel's own
  // variable starts on, or the strip and the body disagree before a click.
  assert.match(panelHtml, /class="models-tab active" id="modelsSubsBtn"/);
  assert.match(panelJs, /let modelsSource = 'subs';/);
  assert.match(panelHtml, /<div class="models-source" id="modelsSubsSource">/);
  assert.match(panelHtml, /<div class="models-source" id="modelsWebSource" hidden>/);
});

test('the last Models tab is remembered in .aida, and only a real tab is stored', () => {
  withHome((home) => {
    assert.equal(modelsTab({ home }), 'subs', 'until somebody clicks something');
    assert.equal(setModelsTab('local', { home }), 'local');
    assert.equal(modelsTab({ home }), 'local');
    assert.throws(() => setModelsTab('nonsense', { home }), /invalid models tab/);

    // It shares `panel.json` with the subscription folds and must not eat them.
    setSubExpanded('claude', true, { home });
    assert.equal(modelsTab({ home }), 'local');
    setModelsTab('api', { home });
    assert.deepEqual(subsExpanded({ home }), { claude: true });
    assert.equal(modelsTab({ home }), 'api');
  });
});

test('PUT /panel/models-tab stores a tab and refuses anything else', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  const first = await (await agent.fetch('/panel', { headers: auth(agent) })).json();
  assert.equal(first.modelsTab, 'subs');

  const put = await agent.fetch('/panel/models-tab', json(agent, { tab: 'web' }));
  assert.equal(put.status, 200);
  assert.equal((await put.json()).modelsTab, 'web');
  const again = await (await agent.fetch('/panel', { headers: auth(agent) })).json();
  assert.equal(again.modelsTab, 'web');

  const bad = await agent.fetch('/panel/models-tab', json(agent, { tab: 'chat' }));
  assert.equal(bad.status, 400);
});

test('the panel writes the tab it was moved to, and not the one it was told to restore', () => {
  // Restoring by calling the same function would write back what it just read,
  // turning every open of the view into a write. The flag is what says which.
  assert.match(panelJs, /function setModelsSource\(source, \{ remember = true \} = \{\}\)/);
  assert.match(panelJs, /if \(remember\) send\(MSG\.SET_MODELS_TAB, \{ tab: source \}\);/);
  assert.match(panelJs, /setModelsSource\(tab, \{ remember: false \}\)/);
});

/* ---------- effort left the Models view ---------- */

test('a stored rung the subscription cannot send is not reported as its setting', () => {
  withHome((home) => {
    saveSub('antigravity', { refreshToken: 'r', effort: 'medium' }, { home });
    // Written when this store had one shared default, and left behind when the
    // descriptor narrowed to a single rung. Unclamped it read "medium (not
    // offered)" on a subscription whose request body has no effort field.
    assert.equal(subEffort('antigravity', { home, fallback: 'none' }), 'medium', 'as stored');
    assert.equal(
      subEffort('antigravity', { home, fallback: 'none', efforts: ['none'] }),
      'none',
      'as reported, once the ladder is known',
    );
    // A rung that *is* on the ladder is still the answer — this clamps, it does
    // not overwrite.
    saveSub('codex', { refreshToken: 'r', effort: 'low' }, { home });
    assert.equal(
      subEffort('codex', { home, fallback: 'max', efforts: ['none', 'low', 'high'] }),
      'low',
    );
  });
});

test('Antigravity publishes only the rung it can send', () => {
  withHome((home) => {
    saveSub('antigravity', { refreshToken: 'r', effort: 'medium' }, { home });
    const provider = createAntigravityProvider({ config: { home } });
    assert.deepEqual(provider.options.efforts, ['none']);
    assert.equal(provider.options.effort, 'none');
  });
});

test('the Models view has no effort control — subscription card or provider row', () => {
  assert.equal(panelJs.includes('sub-effort'), false, 'the subscription card dropdown is gone');
  assert.equal(panelCss.includes('.sub-effort'), false, 'and so are its rules');
  assert.equal(panelJs.includes("wrap.textContent = 'effort';"), false, 'and the provider row one');
  // The thinking switch stays: it is the provider's template argument and has
  // nowhere else to be set.
  assert.match(panelJs, /if \(options\.thinkingToggle\) \{/);
  assert.match(
    panelJs,
    /if \(item\.options\?\.thinkingToggle\) block\.append\(optionsRow\(name, item\.options\)\);/,
  );
  // Chat still shows a stored rung the model does not offer rather than
  // silently replacing it — that half of the treatment was never the problem.
  assert.ok(panelJs.includes('(not offered)'));
});

test('the stored default survives the control being removed', async (t) => {
  // "Removed from the Models view" is not "removed". A conversation that never
  // chose a rung is still seeded from what the subscription stores, so the
  // route that writes it has to keep working.
  const agent = await startTestAgent();
  t.after(() => agent.close());
  saveSub('codex', { refreshToken: 'r' }, { home: agent.ctx.config.home });

  const res = await agent.fetch('/subs/codex/effort', json(agent, { effort: 'low' }));
  assert.equal(res.status, 200);
  assert.equal((await res.json()).effort, 'low');
  assert.equal(subEffort('codex', { home: agent.ctx.config.home, fallback: 'max' }), 'low');
});

/* ---------- the Chat picker reads the ticks ---------- */

test('the Chat picker offers a local or API model only once it is ticked', () => {
  // Source rather than a DOM drive: `chatChoices` is not exported, and the
  // filter is one line whose absence is the whole bug.
  assert.match(
    panelJs,
    /const ticked = Array\.isArray\(item\.selected\) \? new Set\(item\.selected\) : null;/,
  );
  assert.match(panelJs, /if \(ticked && !ticked\.has\(item\.model\)\) continue;/, 'the local branch');
  assert.match(panelJs, /if \(ticked && !ticked\.has\(id\)\) continue;/, 'and the hosted one');
});

test('a tick is saved once for a run of clicks, and kept per provider', () => {
  assert.match(panelJs, /const providerModelTimers = new Map\(\);/);
  assert.match(panelJs, /const pendingProviderModels = new Map\(\);/);
  // Keyed by provider: one pending slot would drop the first provider's list
  // when a second was touched inside the debounce window.
  assert.match(panelJs, /pendingProviderModels\.set\(provider, models\);/);
  assert.match(panelJs, /send\(MSG\.SET_PROVIDER_MODELS, \{ name: provider, models \}\)/);
  // The list is not repainted on save — that would throw away the boxes under
  // the cursor mid-run, which is exactly when this fires.
  assert.match(panelJs, /renderChatModels\(providerCache\);/);
});

test('the tick box is drawn on both shapes of provider row', () => {
  assert.match(
    panelJs,
    /row\.append\(modelTick\(name, id, ticked\), text, keyChip\(item, name\)\);/,
    'a hosted provider with a shortlist, one row per model',
  );
  assert.match(
    panelJs,
    /if \(item\.ok !== false && item\.model\) label\.append\(modelTick\(name, item\.model, ticked\)\);/,
    'and a local or single-model one',
  );
  assert.match(panelCss, /\.model-tick \{/);
});

test('a provider row is a label, so the model name is part of the tick target', () => {
  // A row whose only control is a checkbox, where only the checkbox can be
  // clicked, is a 13px target beside 200px of dead text. The subscription list
  // and the tab picker were already labels; these two were the odd ones out.
  const rows = [...panelJs.matchAll(/(\w+)\.className = 'popover-item';/g)].map((m) => m[1]);
  assert.equal(rows.length, 3, 'every popover row is accounted for');
  for (const name of rows) {
    // The `createElement` that made this variable, looking backwards from where
    // it is classed — the class is what makes it one of these rows.
    const made = new RegExp(
      `const ${name} = document\\.createElement\\('(\\w+)'\\);[\\s\\S]{0,400}?${name}\\.className = 'popover-item';`,
    );
    const found = panelJs.match(made);
    assert.ok(found, `${name} is created near where it is classed`);
    assert.equal(found[1], 'label', `${name} is a label, not a ${found[1]}`);
  }
  // A button inside a label activates it unless the *default action* is
  // stopped, so the key chip would toggle the tick on its way past —
  // `stopPropagation` alone does not cover it.
  assert.ok(
    panelJs.includes('event.preventDefault();\n    event.stopPropagation();\n    openKeyDialog(name, item);'),
    'the key chip stops the label activating',
  );
});

test('the extension carries the tick and the tab through its own message layer', () => {
  const messages = readFileSync(join(root, 'extension/lib/messages.js'), 'utf8');
  // The worker's handler table, shared with the web panel (D210).
  const background = readFileSync(join(root, 'extension/lib/worker-handlers.js'), 'utf8');
  const client = readFileSync(join(root, 'extension/lib/agent-client.js'), 'utf8');
  for (const name of ['SET_PROVIDER_MODELS', 'SET_MODELS_TAB', 'PANEL_STATE']) {
    assert.ok(messages.includes(`${name}:`), `${name} is declared`);
    assert.ok(background.includes(`MSG.${name}`), `${name} has a handler`);
  }
  assert.match(client, /\/providers\/\$\{encodeURIComponent\(name\)\}\/models`, \{\s*method: 'PUT'/);
  assert.match(client, /request\('\/panel\/models-tab', \{ method: 'PUT', body: \{ tab \} \}\)/);
});

/**
 * A provider that cannot run holds its place in the tick column with a box
 * that cannot be used — lifted from panel.js and run (D139).
 */
test('an unavailable provider shows a disabled, unchecked box that is out of the tab order', () => {
  const source = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  const at = source.indexOf('function unavailableTick(');
  assert.ok(at >= 0);
  const body = source.slice(at, source.indexOf('\n}\n', at) + 2);
  const document = {
    createElement: (tag) => ({
      tag, attrs: {}, setAttribute(k, v) { this.attrs[k] = v; },
    }),
  };
  const box = new Function('document', `${body}\nreturn unavailableTick();`)(document);
  assert.equal(box.tag, 'input');
  assert.equal(box.type, 'checkbox');
  assert.equal(box.disabled, true);
  assert.equal(box.checked, undefined, 'never ticked');
  assert.equal(box.tabIndex, -1, 'a place-holder, not a stop for the keyboard');
  assert.match(box.className, /\bmodel-tick\b/, 'the same column as a real tick');
  assert.ok(box.attrs['aria-label'], 'says why it is off');

  // And it is the broken branch that draws it, not the working one.
  assert.match(source, /else if \(item\.ok === false\) label\.append\(unavailableTick\(\)\);/);
});
