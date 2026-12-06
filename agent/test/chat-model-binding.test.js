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
function liftPicker({
  providerCache, selectedProvider = null, selectedModel = null, el = () => null,
  // The two the refusal reads about a compaction (D236): one running here,
  // and one running against this conversation on another device. `compacting`
  // is this panel's, against `sessionId` unless `compactingFor` names another
  // conversation (D256).
  compacting = null, locked = false, sessionId = 's-open', compactingFor = sessionId,
  // Whether the conversation and the provider list have arrived (D482).
  opened = true, providersRead = true,
}) {
  const compactingHere = new Map(compacting ? [[compactingFor, compacting]] : []);
  return new Function(
    'providerCache', 'selectedProvider', 'selectedModel', 'el', 'compactingHere', 'session', 'conversationLocked', 'providersRead',
    [
      constLine('ownCompaction'),
      constLine('SUB_TYPES'),
      constLine('KEY_TYPES'),
      constLine('choiceKey'),
      slice('subTypeOf'),
      slice('subProviderName'),
      slice('vendorModel'),
      slice('chatChoices'),
      slice('boundChoiceKey'),
      slice('boundIsAvailable'),
      slice('unofferedNote'),
      slice('switchedOffWords'),
      slice('compactModelRefusal'),
      slice('displayChoiceLabel'),
      slice('providerShown'),
      // No queue here, so never the queue's compaction to fit (D591).
      'const queueFitting = () => null;',
      slice('sendRefusal'),
      slice('whyCannotSend'),
      slice('pinModelPrompt'),
      slice('focusChatEntry'),
      'return { sendRefusal, whyCannotSend, pinModelPrompt, focusChatEntry,'
        + ' boundChoiceKey, boundIsAvailable, chatChoices, unofferedNote, compactModelRefusal };',
    ].join('\n'),
  )(providerCache, selectedProvider, selectedModel, el, compactingHere, opened ? { id: sessionId } : null, () => locked, providersRead);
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

/** Awaited, because the store writes in the background now (`sessions/writer.js`). */
async function withStore(fn) {
  const home = mkdtempSync(join(tmpdir(), 'aida-binding-'));
  const store = createSessionStore({ home });
  try {
    return await fn(store, home);
  } finally {
    await store.flushAll().catch(() => {});
    rmSync(home, { recursive: true, force: true });
  }
}

test('a disabled account is not offered, and a conversation already on it does not send (D496, D550)', () => {
  const two = { name: 'claude-2', type: 'claude', handle: '#m2', ok: true, connected: true, enabled: false, models: [{ id: 'claude-opus-5-5' }] };
  const one = { name: 'claude', type: 'claude', handle: '#m1', ok: true, connected: true, enabled: true, models: [{ id: 'claude-opus-5-5' }] };
  const providers = [one, two, CATALOGUE[1]];
  const p = liftPicker({ providerCache: providers, selectedProvider: 'claude-2', selectedModel: 'claude-opus-5-5' });

  const offered = p.chatChoices(providers).map((c) => `${c.provider}::${c.model}`);
  assert.deepEqual(offered, ['claude::claude-opus-5-5', 'lfm::lfm2.5-230m'], 'not in any picker');
  // The other account's label still carries its handle: two are signed in.
  assert.match(p.chatChoices(providers)[0].label, /claude #m1/);
  assert.deepEqual(p.chatChoices(providers, { disabled: true }).map((c) => c.provider), ['claude', 'claude-2', 'lfm']);

  // Switched off, it answers nothing (D550): the bound conversation is refused, and says why.
  assert.equal(p.boundIsAvailable(providers), false);
  assert.match(p.whyCannotSend(), /bound to .*, which is on an account switched off on its card\. Pick another to continue\./);
  // And a picker showing it says which of the two it is.
  assert.equal(p.unofferedNote('claude-2::claude-opus-5-5', providers), ' — disabled');
  assert.equal(p.unofferedNote('claude-2::claude-haiku-5-5', providers), ' — unavailable', 'a model it does not have is gone');
  assert.equal(p.unofferedNote('codex::gpt-6-luna', providers), ' — unavailable');

  // Enabled again, or never switched (no flag at all): offered.
  const back = [one, { ...two, enabled: true }];
  assert.ok(p.chatChoices(back).some((c) => c.provider === 'claude-2'));
  const unflagged = [{ ...two, enabled: undefined }];
  assert.ok(p.chatChoices(unflagged).some((c) => c.provider === 'claude-2'));
});

test('every picker that shows a binding not on offer asks unofferedNote which it is (D496)', () => {
  const note = slice('unofferedNote');
  const rest = panelJs.replace(note, '');
  // Chat, an agent row and its line, a task, a Manage row, Compact's refusal
  // (D549): none writes the word itself, or a disabled account's chat would
  // read as gone.
  assert.doesNotMatch(rest, /— unavailable/);
  assert.equal((rest.match(/unofferedNote\(/g) ?? []).length, 7, "and Send's refusal (D550)");
});

test('Compact refuses a model on a switched-off account, as Send does (D549, D550)', () => {
  const two = { name: 'claude-2', type: 'claude', handle: '#m2', ok: true, connected: true, enabled: false, models: [{ id: 'claude-opus-5-5' }] };
  const one = { name: 'claude', type: 'claude', handle: '#m1', ok: true, connected: true, enabled: true, models: [{ id: 'claude-opus-5-5' }] };
  const providers = [one, two];
  const off = liftPicker({ providerCache: providers, selectedProvider: 'claude-2', selectedModel: 'claude-opus-5-5' });
  assert.match(off.whyCannotSend(), /switched off on its card/, 'nor does it send (D550)');
  assert.match(off.compactModelRefusal(), /switched off on its card, so it writes no summary/);

  // A model that is gone: no summary either, said as gone.
  const gone = liftPicker({ providerCache: providers, selectedProvider: 'codex', selectedModel: 'gpt-6-luna' });
  assert.match(gone.compactModelRefusal(), /is not available, so it writes no summary/);

  // On offer, or nothing bound (Compact has nothing to say then): no refusal.
  assert.equal(liftPicker({ providerCache: providers, selectedProvider: 'claude', selectedModel: 'claude-opus-5-5' }).compactModelRefusal(), null);
  assert.equal(liftPicker({ providerCache: [one, { ...two, enabled: true }], selectedProvider: 'claude-2', selectedModel: 'claude-opus-5-5' }).compactModelRefusal(), null);
  assert.equal(liftPicker({ providerCache: providers }).compactModelRefusal(), null);
});

test("Compact's button is off with the refusal as its hover, and a press or the auto-compact line asks it first (D549)", () => {
  const bar = slice('syncChatBar');
  assert.match(bar, /const refused = mine \|\| locked \|\| !providersRead \? null : compactModelRefusal\(\);/);
  assert.match(bar, /turnInFlight \|\| empty \|\| Boolean\(refused\)/);
  assert.match(bar, /compact\.title = locked \? '[^']+' : \(refused \?\? ''\);/);
  const run = slice('compactChat');
  const asked = run.indexOf('compactModelRefusal()');
  assert.ok(asked > 0 && asked < run.indexOf('askCompaction('), 'asked before the agent is');
  assert.match(run, /if \(!auto && !fit\) notice\(refused\);/, 'said only when pressed');
});

test('a conversation stores its own model, and two of them differ', async () => {
  await withStore(async (store) => {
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

test('a binding survives a restart, and null is how it is undone', async () => {
  await withStore(async (store, home) => {
    const { id } = store.create({ title: 'kept' });
    store.update(id, { provider: 'antigravity', model: 'gemini-3.8-flash-high', effort: 'medium' });

    // Read from disk by a second store, which is what an agent restart is —
    // so the queued write has to have landed first.
    await store.flushAll();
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

test('while the conversation or the providers are on their way, Send says Loading and pins nothing (D482)', () => {
  for (const p of [liftPicker({ providerCache: [], opened: false }), liftPicker({ providerCache: [], providersRead: false, selectedProvider: 'antigravity', selectedModel: 'x' })]) {
    assert.deepEqual(p.sendRefusal(), { prompt: 'Loading…', detail: '', loading: true }, 'not "Pick a model" nor "not available"');
    assert.equal(p.whyCannotSend(), 'Loading…');
    const host = fakeHost();
    p.pinModelPrompt(host, p.sendRefusal());
    assert.equal(host.attrs.has('data-balloon-visible'), false, 'loading is not an instruction');
  }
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
  assert.equal(host.attrs.get('data-balloon-pos'), 'up', 'above the row, not over the tabs (D486)');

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

/** `stampWho`, over plain objects — it only ever sets `textContent`/`title`. */
function liftStamp() {
  return new Function('providerCache', `${slice('stampWho')}
${slice('providerShown')}
return stampWho;`)([]);
}
const cell = () => ({ textContent: 'stale' });
const row = () => ({ who: cell(), provider: cell(), model: cell(), effort: cell() });

test('a line says who answered it, not only what model', () => {
  const stampWho = liftStamp();

  const t = row();
  stampWho(t, { provider: 'codex', model: 'gpt-6-astra', effort: 'high' });
  assert.equal(t.provider.textContent, 'codex');
  assert.equal(t.model.textContent, 'gpt-6-astra');
  assert.equal(t.effort.textContent, 'high');
  // The row is 345px and the model id is the long part, so the visible line
  // ellipsises. The unabbreviated reading is on hover.
  assert.equal(t.who.title, 'codex · gpt-6-astra · high effort');

  // `none` is what the effort control reports for a model with nothing to set.
  // Shown, it would put a reasoning budget against a model that has none.
  const plain = row();
  stampWho(plain, { provider: 'antigravity', model: 'gemini-3.8-flash-high', effort: 'none' });
  assert.equal(plain.effort.textContent, '');
  assert.equal(plain.who.title, 'antigravity · gemini-3.8-flash-high');

  // A line written before any of this was recorded still reads as itself.
  const old = row();
  stampWho(old, { model: 'claude-opus-5' });
  assert.equal(old.provider.textContent, '');
  assert.equal(old.effort.textContent, '');
  assert.equal(old.who.title, 'claude-opus-5');

  // Every field is set on every stamp, never only the ones that arrived: a
  // turn is stamped again at each round boundary, and leaving a rung behind
  // would caption a later round with an earlier round's setting.
  const reused = row();
  stampWho(reused, { provider: 'codex', model: 'gpt-6-astra', effort: 'high' });
  stampWho(reused, { provider: 'claude', model: 'claude-opus-5' });
  assert.equal(reused.effort.textContent, '');
  assert.equal(reused.provider.textContent, 'claude');

  // A note is a line where a turn is a row, and has none of these to set.
  assert.doesNotThrow(() => stampWho({ model: cell() }, { provider: 'codex', model: 'x' }));
  assert.doesNotThrow(() => stampWho(null, { model: 'x' }));
});

test('who answered survives the trip to disk and back', async () => {
  // Rebuilding each message field by field on the way in is what dropped
  // `rounds`: written to disk, returned by the route, and lost between the two
  // — every step correct on its own. Named here so the same hole is not dug
  // twice.
  const home = mkdtempSync(join(tmpdir(), 'aida-who-'));
  try {
    const store = createSessionStore({ home });
    const s = store.create();
    store.update(s.id, {
      messages: [
        { id: 'm-1', role: 'user', content: 'go' },
        { id: 'm-2', role: 'assistant', content: 'done', model: 'gpt-6-astra', provider: 'codex', effort: 'high' },
      ],
    });

    await store.flushAll();
    const reopened = createSessionStore({ home }).get(s.id);
    const reply = reopened.messages.at(-1);
    assert.equal(reply.model, 'gpt-6-astra');
    assert.equal(reply.provider, 'codex');
    assert.equal(reply.effort, 'high');

    // And the panel names all three when it reads a session back in. A field
    // the store keeps and this list forgets is gone by the time anyone looks.
    const load = panelJs.slice(panelJs.indexOf('  for (const m of inTimeOrder(session.messages ?? [])) {'));
    for (const field of ['model', 'provider', 'effort']) {
      assert.ok(
        load.includes(`...(m.${field} ? { ${field}: m.${field} } : {})`),
        `${field} must be carried over when a conversation is reopened`,
      );
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('a compaction does not refuse Send: it queues, and says whose it is (D236, D528)', () => {
  const bound = { providerCache: CATALOGUE, selectedProvider: 'antigravity', selectedModel: 'gemini-3.8-flash-high' };

  // Another device is compacting this conversation. A turn started now would
  // answer lines about to stop existing, so Send queues the message instead,
  // and it goes when the compaction is done (D528).
  const elsewhere = liftPicker({ ...bound, locked: true });
  assert.equal(elsewhere.whyCannotSend(), null, 'nothing refused');
  assert.equal(elsewhere.sendRefusal().queues, true);
  assert.equal(elsewhere.sendRefusal().detail, 'Being compacted on another device — what you send now is queued and goes when it is done.');
  // This device is doing it, which is the case with a Stop button.
  const here = liftPicker({ ...bound, compacting: 'c-1' });
  assert.equal(here.whyCannotSend(), null);
  assert.equal(here.sendRefusal().detail, 'Being compacted here — what you send now is queued and goes when it is done.');
  // This device compacting *another* conversation holds nothing here (D256).
  assert.equal(liftPicker({ ...bound, compacting: 'c-1', compactingFor: 's-elsewhere' }).sendRefusal(), null);
  // And an unlocked conversation is unaffected.
  assert.equal(liftPicker(bound).whyCannotSend(), null);
  assert.equal(liftPicker({ providerCache: CATALOGUE }).whyCannotSend(), 'Pick a model first.');
});
