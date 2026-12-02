import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * A failed turn offers Continue with another model (D364), lifted out of
 * panel.js (D139) and run against a small stand-in for the DOM: what the row
 * offers, what Continue switches, and what it sends.
 */

const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
const source = (name) => {
  const at = panelJs.search(new RegExp(`\\n(async )?function ${name}\\(`));
  assert.ok(at >= 0, `${name} is in panel.js`);
  return panelJs.slice(at, panelJs.indexOf('\n}\n', at) + 2);
};
const line = (pattern) => {
  const found = panelJs.match(pattern);
  assert.ok(found, `${pattern} is in panel.js`);
  return found[0];
};

function node(tag) {
  const n = {
    tag, className: '', textContent: '', title: '', type: '', value: '', children: [], attrs: {}, handlers: {}, removed: false,
    classList: {
      add(c) { n.className = [n.className, c].filter(Boolean).join(' '); },
      contains: (c) => n.className.split(' ').includes(c),
    },
    append(...kids) { n.children.push(...kids); },
    remove() { n.removed = true; },
    setAttribute(k, v) { n.attrs[k] = v; },
    addEventListener(type, fn) { n.handlers[type] = fn; },
    querySelector(sel) {
      // `.a` anywhere below, or `.who > span`.
      const [first, child] = sel.split(' > ');
      const walk = (x) => {
        for (const k of x.children ?? []) {
          const hit = first.startsWith('.') ? k.classList?.contains(first.slice(1)) : k.tag === first;
          if (hit) return child ? k.children.find((c) => c.tag === child) ?? null : k;
          const deeper = walk(k);
          if (deeper) return deeper;
        }
        return null;
      };
      return walk(n);
    },
  };
  return n;
}
function Option(text, value) {
  return Object.assign(node('option'), { textContent: text, value });
}
/** A select that, as a browser's does, keeps its value only when an option has it. */
function picker(values) {
  const n = node('select');
  let value = '';
  Object.defineProperty(n, 'value', { get: () => value, set: (v) => { value = values.includes(v) ? v : ''; } });
  return n;
}

const PROVIDERS = [
  { name: 'codex', model: 'gpt-x', models: ['gpt-x', 'gpt-y'] },
  { name: 'claude', model: 'opus', models: ['opus'] },
];

function lift({ messages, refuse = false, providers = PROVIDERS } = {}) {
  const steps = [];
  const choices = providers.flatMap((p) => p.models.map((m) => ({ provider: p.name, model: m, label: `${p.name} · ${m}` })));
  const chatModel = picker(choices.map((c) => `${c.provider}::${c.model}`));
  const scope = {
    steps,
    messages,
    session: { id: 'c-a', provider: 'codex', model: 'gpt-x' },
    providerCache: providers,
    chatChoices: () => choices,
    el: (id) => (id === 'chatModel' ? chatModel : null),
    // The rung on show is carried to the new model (D369).
    shownEffort: () => 'high',
    renderChatEffort: (_providers, { carry } = {}) => steps.push(['effort', carry]),
    // Apply, as it behaves: the binding becomes the picker's, unless refused.
    applyChatModel: async () => {
      steps.push(['apply', chatModel.value]);
      if (refuse) return;
      const [provider, model] = chatModel.value.split('::');
      Object.assign(scope.session, { provider, model });
    },
    turn: (role, text) => {
      const wrap = node('div');
      const who = node('div');
      who.className = 'who';
      who.append(node('span'));
      wrap.append(who);
      steps.push(['draw', role, text]);
      return { wrap };
    },
    newId: () => 'm-new',
    runTurn: () => steps.push(['run']),
    setBusy: (on) => steps.push(['busy', on]),
    syncChatBar: () => {},
    readerSent: () => {},
    notice: (text) => steps.push(['notice', text]),
  };
  const api = new Function('document', 'Option', 'scope', `
    let { messages, session, providerCache, chatChoices, el, shownEffort, renderChatEffort, applyChatModel, turn, newId, runTurn, setBusy, syncChatBar, readerSent, notice } = scope;
    let turnInFlight = false;
    let pendingAsk = null;
    const choiceKey = (c) => \`\${c.provider}::\${c.model}\`;
    ${source('chosenText')}
    ${source('hoverTitle')}
    ${source('retryButton')}
    ${line(/^const NOT_THE_MODEL = .*$/m)}
    ${line(/^const CONTINUE_TEXT = .*$/m)}
    ${source('offerRecovery')}
    ${source('continueWith')}
    ${source('markContinued')}
    return { offerRecovery, continueWith, get pendingAsk() { return pendingAsk; }, set busy(v) { turnInFlight = v; } };
  `)({ createElement: node }, Option, scope);
  return { api, steps, scope, chatModel };
}

const failedOn = { provider: 'codex', model: 'gpt-x' };
const rowOf = (wrap) => wrap.children.find((c) => c.className === 'turn-retry');

test('a failed turn offers Try again when nothing was written, and Continue with every model but the one that failed', () => {
  const { api } = lift({ messages: [{ role: 'user', content: 'q' }] });
  const wrap = node('div');
  api.offerRecovery(wrap, { code: 'rate_limited' }, failedOn);
  const row = rowOf(wrap);
  assert.equal(row.children[0].textContent, 'Try again');
  const group = row.children[1];
  assert.equal(group.className, 'turn-continue-group');
  const select = group.querySelector('.turn-continue-model');
  assert.deepEqual(select.children.map((o) => o.value), ['codex::gpt-y', 'claude::opus'], 'not codex · gpt-x, which failed');
  assert.equal(select.value, 'codex::gpt-y', 'the first other one');
  assert.equal(select.title, 'codex · gpt-y');
  assert.equal(group.querySelector('.turn-continue').textContent, 'Continue');
});

test('any failure from the model\'s side is offered Continue; the panel\'s or the agent\'s own are not', () => {
  for (const code of ['signin_expired', 'http_500', 'backend_error', 'empty_response', 'connection_failed']) {
    const { api } = lift({ messages: [{ role: 'user', content: 'q' }] });
    const wrap = node('div');
    api.offerRecovery(wrap, { code }, failedOn);
    assert.ok(rowOf(wrap).querySelector('.turn-continue'), code);
  }
  for (const code of ['not_paired', 'agent_unreachable', 'extension_stale']) {
    const { api } = lift({ messages: [{ role: 'user', content: 'q' }] });
    const wrap = node('div');
    api.offerRecovery(wrap, { code }, failedOn);
    assert.equal(rowOf(wrap).querySelector('.turn-continue'), null, code);
    assert.equal(rowOf(wrap).children[0].textContent, 'Try again', 'still there');
  }
});

test('after part of a reply: no Try again, only Continue; with nothing else to offer, no row at all', () => {
  const { api } = lift({ messages: [{ role: 'user', content: 'q' }, { role: 'assistant', content: 'half' }] });
  const wrap = node('div');
  api.offerRecovery(wrap, { code: 'rate_limited' }, failedOn);
  const row = rowOf(wrap);
  assert.equal(row.children.length, 1);
  assert.equal(row.children[0].className, 'turn-continue-group');

  const alone = lift({ messages: [{ role: 'assistant', content: 'half' }], providers: [{ name: 'codex', model: 'gpt-x', models: ['gpt-x'] }] });
  const bare = node('div');
  alone.api.offerRecovery(bare, { code: 'rate_limited' }, failedOn);
  assert.equal(rowOf(bare), undefined);
});

test('Continue with nothing written: switches the model as Apply does, then asks the same question again', async () => {
  const messages = [{ role: 'user', content: 'q' }];
  const { api, steps, scope } = lift({ messages });
  const wrap = node('div');
  await api.continueWith(wrap, 'claude::opus');
  assert.deepEqual(steps, [['effort', 'high'], ['apply', 'claude::opus'], ['run']]);
  assert.deepEqual([scope.session.provider, scope.session.model], ['claude', 'opus'], 'for good');
  assert.equal(wrap.removed, true);
  assert.equal(messages.length, 1, 'no second copy of the question');
});

test('Continue after part of a reply: a line saying to carry on, marked as Continue\'s, then the turn', async () => {
  const messages = [{ role: 'user', content: 'q' }, { role: 'assistant', content: 'half' }];
  const { api, steps } = lift({ messages });
  await api.continueWith(node('div'), 'claude::opus');
  const sent = messages.at(-1);
  assert.deepEqual([sent.role, sent.content, sent.continued, sent.id], ['user', 'Continue from where you stopped.', true, 'm-new']);
  assert.deepEqual(steps.slice(2), [['draw', 'user', 'Continue from where you stopped.'], ['busy', true], ['run']]);
  assert.equal(api.pendingAsk.text, '', 'nothing of the box is put back if it is refused');
});

test('Continue refused by Apply, or offered a model gone since, sends nothing', async () => {
  const refused = lift({ messages: [{ role: 'user', content: 'q' }], refuse: true });
  const wrap = node('div');
  await refused.api.continueWith(wrap, 'claude::opus');
  assert.deepEqual(refused.steps, [['effort', 'high'], ['apply', 'claude::opus']]);
  assert.equal(wrap.removed, false);

  const gone = lift({ messages: [{ role: 'user', content: 'q' }] });
  await gone.api.continueWith(node('div'), 'nobody::m');
  assert.deepEqual(gone.steps, [['notice', 'That model is no longer offered. Choose another.']]);

  const busy = lift({ messages: [{ role: 'user', content: 'q' }] });
  busy.api.busy = true;
  await busy.api.continueWith(node('div'), 'claude::opus');
  assert.deepEqual(busy.steps, [], 'never on top of a running turn');
});

test('a line Continue sent is drawn as Continue\'s, now and when the conversation is read again', () => {
  assert.match(source('drawTurns'), /if \(m\.role === 'user' && m\.continued === true\) markContinued\(t, \{ auto: m\.autoContinued === true \}\);/);
  assert.match(panelJs, /\.\.\.\(m\.continued === true \? \{ continued: true \} : \{\}\),\n {6}\.\.\.\(m\.autoContinued === true \? \{ autoContinued: true \} : \{\}\),\n {4}\}\);/);
});
