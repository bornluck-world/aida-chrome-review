import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createSessionStore } from '../src/sessions/store.js';

const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');

/**
 * A conversation is bound to a model ([D188](../../SUMMARIZE.md#d188)).
 *
 * The panel half is lifted and executed rather than matched as source, per
 * [D139](../../SUMMARIZE.md#d139) — the rules here are about what happens when a
 * binding names something that is no longer on offer, and only running them
 * shows that.
 */
function slice(name) {
  const at = panelJs.indexOf(`function ${name}(`);
  assert.ok(at > 0, `${name} is not in panel.js under that name`);
  const from = panelJs.startsWith('async ', at - 6) ? at - 6 : at;
  return panelJs.slice(from, panelJs.indexOf('\n}\n', at) + 2);
}

/** A one-line `const` taken verbatim, so the test does not restate it. */
function constLine(name) {
  const line = panelJs.match(new RegExp(`^const ${name} = .*$`, 'm'))?.[0];
  assert.ok(line, `${name} is not a one-line const in panel.js`);
  return line;
}

/**
 * The picker's own rules, over a provider list the test supplies.
 *
 * `SUB_TYPES` and `choiceKey` are scraped rather than written out here: a copy
 * of either would keep passing after the panel changed its mind.
 */
function liftPicker({ providerCache, selectedProvider = null, selectedModel = null, el = () => null }) {
  return new Function(
    'providerCache', 'selectedProvider', 'selectedModel', 'el',
    [
      constLine('SUB_TYPES'),
      constLine('choiceKey'),
      slice('vendorModel'),
      slice('chatChoices'),
      slice('boundChoiceKey'),
      slice('boundIsAvailable'),
      slice('displayChoiceLabel'),
      slice('sendRefusal'),
      slice('whyCannotSend'),
      slice('pinModelPrompt'),
      slice('focusChatEntry'),
      'return { sendRefusal, whyCannotSend, pinModelPrompt, focusChatEntry,'
        + ' boundChoiceKey, boundIsAvailable, chatChoices };',
    ].join('\n'),
  )(providerCache, selectedProvider, selectedModel, el);
}

/** An element that records what was put on it, since there is no DOM here. */
function fakeHost() {
  const attrs = new Map();
  return {
    attrs,
    setAttribute: (k, v) => attrs.set(k, v),
    removeAttribute: (k) => attrs.delete(k),
  };
}

const CATALOGUE = [
  { name: 'antigravity', type: 'antigravity', ok: true, connected: true, models: [{ id: 'gemini-3.8-flash-high' }, { id: 'claude-sonnet-4-6' }] },
  { name: 'lfm', type: 'local', ok: true, model: 'lfm2.5-230m' },
];

test('an unbound conversation refuses to send, and says what to do', () => {
  const p = liftPicker({ providerCache: CATALOGUE });

  assert.equal(p.boundChoiceKey(), null, 'nothing is bound');
  // No fallback to the default provider, and none to whatever is first. That
  // fallback is right for a panel-wide setting and wrong for a conversation:
  // the whole point is that nothing answers on a guess.
  assert.equal(p.whyCannotSend(), 'Pick a model first.');
});

test('a bound conversation sends, and a half-binding does not', () => {
  assert.equal(
    liftPicker({ providerCache: CATALOGUE, selectedProvider: 'antigravity', selectedModel: 'gemini-3.8-flash-high' }).whyCannotSend(),
    null,
  );
  // A provider with no model names no model. It used to be enough on its own,
  // because the model came from the provider — which is exactly what stopped
  // being true.
  assert.equal(liftPicker({ providerCache: CATALOGUE, selectedProvider: 'antigravity' }).whyCannotSend(), 'Pick a model first.');
});

test('a binding that outlives what it names is held, named, and blocked', () => {
  // The model was un-ticked on the Subs tab, or the subscription signed out.
  const shrunk = [
    { ...CATALOGUE[0], models: [{ id: 'gemini-3.8-flash-high' }] },
    CATALOGUE[1],
  ];
  const p = liftPicker({ providerCache: shrunk, selectedProvider: 'antigravity', selectedModel: 'claude-sonnet-4-6' });

  // Held: the conversation goes on naming its choice. Losing the binding here
  // would lose the record of a decision, and silently answering as another
  // model is the failure this whole change is against.
  assert.equal(p.boundChoiceKey(), 'antigravity::claude-sonnet-4-6');
  assert.equal(p.boundIsAvailable(shrunk), false);
  assert.match(p.whyCannotSend(), /^This conversation is bound to antigravity · claude-sonnet-4-6, which is not available/);

  // A signed-out subscription offers nothing at all, and that is the same case.
  const out = [{ ...CATALOGUE[0], connected: false }, CATALOGUE[1]];
  assert.match(liftPicker({ providerCache: out, selectedProvider: 'antigravity', selectedModel: 'gemini-3.8-flash-high' }).whyCannotSend(), /not available/);
});

/* ---------- the record the binding lives in ---------- */

function withStore(fn) {
  const home = mkdtempSync(join(tmpdir(), 'aida-binding-'));
  try {
    return fn(createSessionStore({ home }), home);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

test('a conversation stores its own model, and two of them differ', () => {
  withStore((store) => {
    const a = store.create({ title: 'a' });
    const b = store.create({ title: 'b' });

    // A fresh conversation is unbound. Null, not a default — the panel's rule
    // for a new one is "seed from the last choice", and it does that by writing
    // a real binding rather than by leaving this to be guessed at read time.
    assert.equal(a.provider, null);
    assert.equal(a.model, null);
    assert.equal(a.effort, null);

    store.update(a.id, { provider: 'antigravity', model: 'gemini-3.8-flash-high', effort: 'none' });
    store.update(b.id, { provider: 'claude', model: 'claude-opus-5', effort: 'high' });

    assert.equal(store.get(a.id).model, 'gemini-3.8-flash-high');
    assert.equal(store.get(b.id).model, 'claude-opus-5');
    assert.equal(store.get(b.id).effort, 'high');
    // Which is the thing one shared setting could not express at all.
    assert.notEqual(store.get(a.id).model, store.get(b.id).model);
  });
});

test('a binding survives a restart, and null is how it is undone', () => {
  withStore((store, home) => {
    const { id } = store.create({ title: 'kept' });
    store.update(id, { provider: 'antigravity', model: 'gemini-3.8-flash-high', effort: 'medium' });

    // Read from disk by a second store, which is what an agent restart is.
    const reopened = createSessionStore({ home }).get(id);
    assert.equal(reopened.provider, 'antigravity');
    assert.equal(reopened.model, 'gemini-3.8-flash-high');
    assert.equal(reopened.effort, 'medium');

    // `null` is a value, not an absence: it is how a conversation goes back to
    // unbound. Written whenever present, so it cannot be mistaken for "leave
    // this alone" the way a truthiness check would.
    store.update(id, { provider: null, model: null, effort: null });
    assert.equal(store.get(id).model, null);

    // And a patch that mentions neither leaves the binding standing.
    store.update(id, { model: 'claude-opus-5' });
    store.update(id, { title: 'renamed' });
    assert.equal(store.get(id).model, 'claude-opus-5');
  });
});

/* ---------- the refusal, said where it can be acted on ---------- */

test('the refusal is one condition in two sizes, and joins back to its sentence', () => {
  const unbound = liftPicker({ providerCache: CATALOGUE });
  assert.deepEqual(unbound.sendRefusal(), { prompt: 'Pick a model first', detail: '' });
  // The sentence the Send tooltip and a refused Enter have always used is the
  // two halves joined, not a third copy of the rule.
  assert.equal(unbound.whyCannotSend(), 'Pick a model first.');

  const shrunk = [{ ...CATALOGUE[0], models: [{ id: 'gemini-3.8-flash-high' }] }, CATALOGUE[1]];
  const lapsed = liftPicker({
    providerCache: shrunk,
    selectedProvider: 'antigravity',
    selectedModel: 'claude-sonnet-4-6',
  });
  const refusal = lapsed.sendRefusal();
  // A first run has nothing to explain; a lapsed binding does, and what it has
  // to say is which model this conversation is still asking for.
  assert.equal(refusal.prompt, 'Pick another to continue');
  assert.match(refusal.detail, /bound to antigravity · claude-sonnet-4-6, which is not available\.$/);
  assert.equal(lapsed.whyCannotSend(), `${refusal.detail} ${refusal.prompt}.`);

  assert.equal(
    liftPicker({ providerCache: CATALOGUE, selectedProvider: 'antigravity', selectedModel: 'gemini-3.8-flash-high' })
      .sendRefusal(),
    null,
    'a conversation that can send is refusing nothing',
  );
});

test('the instruction is pinned to the model row until a model is picked', () => {
  const p = liftPicker({ providerCache: CATALOGUE });
  const host = fakeHost();

  p.pinModelPrompt(host, p.sendRefusal());
  assert.equal(host.attrs.get('aria-label'), 'Pick a model first');
  // Pinned, not summoned: hover and focus both leave, and the condition does
  // not. `data-balloon-visible` is the only attribute that keeps it up.
  assert.ok(host.attrs.has('data-balloon-visible'), 'the balloon is locked open');
  // Below the row and centred on it. `up` would sit over the session name and
  // picker — the one control worth reaching while this conversation cannot send,
  // since another one might. Centring is safe at this width: the bubble is one
  // nowrap line of about 140px in a 345px panel, so it clears both edges of a
  // panel whose `overflow-x` is pinned hidden.
  assert.equal(host.attrs.get('data-balloon-pos'), 'down');

  // Applying a model is the one thing that takes it down, and it takes down
  // every attribute: a stray `data-balloon-visible` left behind would pin an
  // empty bubble, which balloon.css draws as a small blank box.
  p.pinModelPrompt(host, null);
  assert.equal(host.attrs.size, 0, 'nothing is left on the row');
});

test('autofocus goes to the picker while the picker is what is in the way', () => {
  const focused = [];
  const el = (id) => ({ focus: () => focused.push(id) });

  liftPicker({ providerCache: CATALOGUE, el }).focusChatEntry();
  assert.deepEqual(focused, ['chatModel'], 'an unbound conversation puts you on the model');

  focused.length = 0;
  liftPicker({
    providerCache: CATALOGUE,
    selectedProvider: 'antigravity',
    selectedModel: 'gemini-3.8-flash-high',
    el,
  }).focusChatEntry();
  // Nothing is in the way, so the caret goes where the typing happens. Landing
  // in a composer whose Enter is refused is an invitation to write a message
  // that will not go.
  assert.deepEqual(focused, ['input'], 'a bound conversation puts you in the composer');
});
