import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * The panel's half of subagents: the Agents tab, the card a call leaves in the
 * turn that asked, and the label on a question another conversation sent.
 * Lifted and run (D139) against a small stand-in for the DOM.
 */

const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
const panelHtml = readFileSync(new URL('../../extension/sidepanel/index.html', import.meta.url), 'utf8');
const source = (name) => {
  const at = panelJs.indexOf(`function ${name}(`);
  assert.ok(at >= 0, `${name} is in panel.js`);
  const from = panelJs.slice(at - 6, at) === 'async ' ? at - 6 : at;
  return panelJs.slice(from, panelJs.indexOf('\n}\n', at) + 2);
};
const line = (pattern) => panelJs.match(pattern)[0];

function node(tag) {
  const n = {
    tag, className: '', textContent: '', title: '', type: '', value: '', disabled: false, open: false,
    dataset: {}, children: [], attrs: {}, handlers: {},
    classList: {
      add(c) { n.className = [n.className, c].filter(Boolean).join(' '); },
      remove(c) { n.className = n.className.split(' ').filter((x) => x && x !== c).join(' '); },
      contains(c) { return n.className.split(' ').includes(c); },
      toggle(c, on) { if (on) n.classList.add(c); else n.classList.remove(c); },
    },
    append(...kids) { n.children.push(...kids); },
    prepend(...kids) { n.children.unshift(...kids); },
    replaceChildren(...kids) { n.children = [...kids]; },
    remove() {},
    setAttribute(k, v) { n.attrs[k] = v; },
    getAttribute(k) { return Object.hasOwn(n.attrs, k) ? n.attrs[k] : null; },
    removeAttribute(k) { delete n.attrs[k]; },
    addEventListener(type, fn) { n.handlers[type] = fn; },
    querySelector(selector) {
      const [first, child] = selector.split(' > ');
      const match = (x, sel) => (sel.startsWith('.') ? x.classList?.contains(sel.slice(1)) : x.tag === sel);
      const walk = (x) => {
        for (const kid of x.children ?? []) {
          if (match(kid, first)) {
            if (!child) return kid;
            const inner = kid.children.find((k) => match(k, child));
            if (inner) return inner;
          }
          const deeper = walk(kid);
          if (deeper) return deeper;
        }
        return null;
      };
      return walk(n);
    },
  };
  return n;
}
const document = { createElement: node };
function Option(text, value) {
  const o = node('option');
  o.textContent = text;
  o.value = value;
  return o;
}

/* ---------- the Agents tab ---------- */

const modelOf = (row) => row.children[2].children[0];

function liftAgents({ agents, list, choices = [], send = async () => ({ ok: true, data: {} }), session: own = {}, maxAgents = null, providers = [], clock = {} }) {
  const ids = {
    agentList: node('div'),
    agentCount: node('span'),
    agentAdd: node('button'),
    agentParentList: node('div'),
    agentParentCount: node('span'),
  };
  const steps = [];
  const saved = [];
  const sent = [];
  const notices = [];
  const scope = {
    ...clock,
    maxAgents,
    session: { id: 'c-a', agents, ...own },
    sessionList: list,
    providerCache: providers,
    chatChoices: () => choices,
    // Its own cases are in sub-enabled.test.js (D496).
    unofferedNote: () => ' — unavailable',
    MSG: { CHAT_DRAFT_INSTRUCTION: 'draft', SESSION_PATCH: 'patch' },
    send: async (type, body) => {
      sent.push({ type, body });
      return send(type, body);
    },
    notice: (text) => notices.push(text),
    explainReply: (res) => res.detail ?? res.error,
    overviewOpen: () => false,
    refreshSentBody: () => {},
    steps,
  };
  const renderAgents = new Function('document', 'Option', 'el', 'editAgents', 'scope', `
    let { session, sessionList, providerCache, chatChoices, unofferedNote, MSG, send, notice, explainReply, overviewOpen, refreshSentBody } = scope;
    // The preview asked again after a tick (D469).
    const afterTick = () => {};
    ${line(/^let maxAgents = .*$/m)}
    if (scope.maxAgents) maxAgents = scope.maxAgents;
    const openSession = async (id) => { scope.steps.push(['open', id]); session = { id }; };
    const setChatSection = (name) => scope.steps.push(['section', name]);
    ${line(/^const choiceKey = .*$/m)}
    ${line(/^const SUB_TYPES = .*$/m)}
    ${source('effortOptionsFor')}
    ${source('agentTuning')}
    ${line(/^const draftingInstruction = .*$/m)}
    ${line(/^const instructionOpen = .*$/m)}
    ${source('subTypeOf')}
    ${source('displayChoiceLabel')}
    ${source('providerShown')}
    ${source('modelTitle')}
    ${source('chosenText')}
    ${source('hoverTitle')}
    ${source('agentChoices')}
    ${source('agentModelSelect')}
    ${source('agentLine')}
    ${source('ownInstruction')}
    ${source('rebuildButton')}
    ${source('openAgentsOf')}
    ${source('openButton')}
    ${source('agentParents')}
    ${source('renderAgentParents')}
    ${source('moveButton')}
    ${source('instructionView')}
    ${source('autoTicks')}
    ${source('renderAutoTicks')}
    // Held ticks laid over the applied ones (D471).
    ${source('ticked')}
    // None unapplied (D625), and its buttons: their own cases below.
    const agentDrafts = new Map();
    ${source('savedAgents')}
    ${source('agentRows')}
    const renderAgentApply = () => {};
    ${source('renderHeldNotes')}
    ${source('withoutHeld')}
    // The count line and its countdown (D458), on a clock the test holds.
    const activeView = 'chat';
    const chatSection = 'agents';
    const setInterval = scope.setInterval ?? (() => 1);
    const clearInterval = scope.clearInterval ?? (() => {});
    const Date = scope.Date ?? globalThis.Date;
    let agentCountTimer = null;
    ${line(/^const compactDue = .*$/m)}
    ${source('compactDueOf')}
    ${source('countdownClock')}
    ${source('agentCountText')}
    ${source('tickAgentCount')}
    ${source('renderAgents')}
    return renderAgents;
  `)(document, Option, (id) => ids[id] ?? null, (next) => saved.push(next), scope);
  renderAgents();
  return { ids, saved, sent, notices, steps, list, render: renderAgents, get rows() { return ids.agentList.children; } };
}

const list = [
  { id: 'c-a', title: 'Planning' },
  { id: 'c-b', title: 'Price Scout', provider: 'child', model: 'c-1' },
  { id: 'c-c', title: 'Coder', provider: 'codex', model: 'gpt-x' },
  { id: 'c-d', title: 'Notes' },
];
const choices = [
  { provider: 'child', model: 'c-1', label: 'child · c-1' },
  { provider: 'other', model: 'o-9', label: 'other · o-9' },
];

test('the tabs run Conversation, Agents, Instruction, Tools, Skill, Memory, Scheduler, Overview, Settings', () => {
  const order = ['Conversation', 'Agents', 'Instruction', 'Tools', 'Skill', 'Memory', 'Scheduler', 'Overview', 'Settings'];
  const at = order.map((name) => panelHtml.indexOf(`id="chatTab${name}"`));
  assert.ok(at.every((i) => i > 0), 'every tab is there');
  assert.deepEqual([...at].sort((x, y) => x - y), at, 'in that order in the bar');
  // The sections sit in the same order, and so does the list that switches them.
  const panels = order.map((name) => panelHtml.indexOf(`id="chat${name}Panel"`));
  assert.deepEqual([...panels].sort((x, y) => x - y), panels, 'the sections follow the tabs');
  const listed = order.map((name) => panelJs.indexOf(`'chatTab${name}'`));
  assert.deepEqual([...listed].sort((x, y) => x - y), listed, 'CHAT_SECTIONS follows the tabs');
});

test('each row is its #aN, a conversation and a model, then ↻ and ×', () => {
  const { rows } = liftAgents({ agents: [{ id: 'c-b' }, { id: 'c-c', provider: 'other', model: 'o-9' }], list, choices });
  assert.equal(rows.length, 2);
  // The name the model calls it by, which is the row's place in the list.
  assert.deepEqual(rows.map((row) => row.children[0].querySelector('.agent-name').textContent), ['#a1', '#a2']);
  assert.equal(rows[0].children[0].className, 'agent-handle');
  assert.equal(rows[0].children[0].children[0].className, 'agent-on', 'its on/off tick, in the same cell');
  for (const row of rows) {
    assert.equal(row.children[1].className, 'agent-conversation');
    // The model's cell holds the model and, beside it, any rung or cache length.
    assert.equal(row.children[2].className, 'agent-model-pick');
    assert.equal(modelOf(row).className, 'agent-model');
    // The fourth cell holds both buttons, so the grid keeps four columns; a
    // fifth child, when there is one, is the flag under the row.
    const actions = row.children[3];
    assert.equal(actions.className, 'agent-actions');
    assert.deepEqual(actions.children.map((b) => b.className.replace(' is-wanted', '')),
      ['linky agent-move is-up', 'linky agent-move is-down', 'linky agent-open', 'linky agent-rebuild', 'linky agent-remove'],
      '↑ ↓ →, then ↻ beside ×, before it');
  }
});

test('a row lists every other conversation, less this one and those another row has', () => {
  const { rows } = liftAgents({ agents: [{ id: 'c-b' }, { id: 'c-c' }], list, choices });
  const offered = (row) => row.children[1].children.map((o) => o.value);
  assert.deepEqual(offered(rows[0]), ['c-b', 'c-d'], 'not Planning (this one), not Coder (the other row)');
  assert.equal(rows[0].children[1].value, 'c-b');
  assert.deepEqual(offered(rows[1]), ['c-c', 'c-d']);
});

test('the model list starts with the conversation\'s own, then the chat picker\'s', () => {
  const { rows } = liftAgents({ agents: [{ id: 'c-b' }, { id: 'c-c', provider: 'other', model: 'o-9' }], list, choices });
  const own = modelOf(rows[0]);
  // No model name beside it: it would go stale when the child's model changes.
  assert.equal(own.children[0].textContent, 'Its own model');
  assert.equal(own.children[0].value, '');
  assert.deepEqual(own.children.slice(1).map((o) => o.value), ['child::c-1', 'other::o-9']);
  assert.equal(own.value, '', 'no model chosen: its own');
  assert.equal(modelOf(rows[1]).value, 'other::o-9');
});

test('a model no longer offered stays shown as unavailable', () => {
  const { rows } = liftAgents({ agents: [{ id: 'c-b', provider: 'gone', model: 'g-1' }], list, choices });
  const options = modelOf(rows[0]).children;
  assert.equal(options[1].textContent, 'gone · g-1 — unavailable');
  assert.equal(modelOf(rows[0]).value, 'gone::g-1');
});

test('changing a row saves the whole list: another conversation starts on its own model', () => {
  const agents = [{ id: 'c-b', provider: 'other', model: 'o-9' }, { id: 'c-c' }];
  const { rows, saved } = liftAgents({ agents, list, choices });

  const pick = rows[0].children[1];
  pick.value = 'c-d';
  pick.handlers.change();
  assert.deepEqual(saved.at(-1), [{ id: 'c-d', provider: null, model: null }, { id: 'c-c' }]);

  const model = modelOf(rows[1]);
  model.value = 'child::c-1';
  model.handlers.change();
  assert.deepEqual(saved.at(-1)[1], { id: 'c-c', provider: 'child', model: 'c-1' });
  model.value = '';
  model.handlers.change();
  assert.deepEqual(saved.at(-1)[1], { id: 'c-c', provider: null, model: null });

  rows[0].children[3].children.at(-1).handlers.click();
  assert.deepEqual(saved.at(-1), [{ id: 'c-c' }]);
});

const tuned = [
  { name: 'codex', type: 'codex', model: 'gpt-x', options: { efforts: ['low', 'medium', 'max'], effort: 'medium' } },
  { name: 'claude', type: 'claude', model: 'opus', options: { efforts: ['low', 'high'], effort: 'high', cacheTtls: ['5m', '1h'] } },
  { name: 'antigravity', type: 'antigravity', model: 'g', options: { efforts: ['none'] } },
];
const tunedChoices = [
  { provider: 'codex', model: 'gpt-x', label: 'codex · gpt-x' },
  { provider: 'claude', model: 'opus', label: 'claude · opus' },
  { provider: 'antigravity', model: 'g', label: 'antigravity · g' },
];
const besideModel = (row) => row.children[2].children.slice(1);

test("beside a row's model: Codex's rung, Claude's rung and cache length, nothing for its own model", () => {
  const { rows } = liftAgents({
    agents: [
      { id: 'c-b' },
      { id: 'c-c', provider: 'codex', model: 'gpt-x', effort: 'max' },
      { id: 'c-d', provider: 'claude', model: 'opus', cacheTtl: '5m' },
    ],
    list,
    choices: tunedChoices,
    providers: tuned,
  });
  assert.deepEqual(besideModel(rows[0]), [], "its own model: the conversation's own settings apply");

  const [codexEffort, ...codexRest] = besideModel(rows[1]);
  assert.equal(codexEffort.className, 'agent-effort');
  assert.deepEqual(codexEffort.children.map((o) => o.value), ['low', 'medium', 'max']);
  assert.equal(codexEffort.value, 'max', "the row's rung");
  assert.deepEqual(codexRest, [], 'Codex has no cache length to choose');

  const [claudeEffort, claudeCache] = besideModel(rows[2]);
  assert.equal(claudeEffort.value, 'high', "no rung on the row: the subscription's default");
  assert.equal(claudeCache.className, 'agent-cache');
  assert.deepEqual(claudeCache.children.map((o) => [o.textContent, o.value]), [['1h', ''], ['5m', '5m']]);
  assert.equal(claudeCache.value, '5m');
});

test('a model with no rungs and no cache choice has nothing beside it', () => {
  const { rows } = liftAgents({ agents: [{ id: 'c-b', provider: 'antigravity', model: 'g' }], list, choices: tunedChoices, providers: tuned });
  assert.deepEqual(besideModel(rows[0]), []);
});

test('changing the rung or cache saves it on the row; another model starts both over', () => {
  const agents = [{ id: 'c-b', provider: 'claude', model: 'opus', effort: 'low' }];
  const { rows, saved } = liftAgents({ agents, list, choices: tunedChoices, providers: tuned });
  const [effort, cache] = besideModel(rows[0]);

  effort.value = 'high';
  effort.handlers.change();
  assert.deepEqual(saved.at(-1), [{ id: 'c-b', provider: 'claude', model: 'opus', effort: 'high' }]);

  cache.value = '5m';
  cache.handlers.change();
  assert.deepEqual(saved.at(-1), [{ id: 'c-b', provider: 'claude', model: 'opus', effort: 'low', cacheTtl: '5m' }]);

  const model = modelOf(rows[0]);
  model.value = 'codex::gpt-x';
  model.handlers.change();
  assert.deepEqual(saved.at(-1), [{ id: 'c-b', provider: 'codex', model: 'gpt-x' }]);
});

test('saveAgents sends a rung and a five-minute cache only with a model the row chose (the hour is the default, D604)', async () => {
  const sent = [];
  const fn = new Function('scope', `
    let session = { id: 'c-a' };
    let sessionList = [];
    const { send, notice, explainReply, renderAgents, overviewOpen, refreshSentBody, MSG } = scope;
    const afterTick = () => {};
    const agentDrafts = new Map();
    ${source('withoutHeld')}
    ${source('agentShape')}
    ${source('saveAgents')}
    return saveAgents;
  `)({
    send: async (type, body) => { sent.push(body); return { ok: true }; },
    notice() {}, explainReply() {}, renderAgents() {}, overviewOpen: () => false, refreshSentBody() {},
    MSG: { SESSION_PATCH: 'patch' },
  });
  await fn([
    { id: 'c-b', provider: 'claude', model: 'opus', effort: 'high', cacheTtl: '5m' },
    { id: 'c-c', provider: 'codex', model: 'gpt-x', cacheTtl: null },
    { id: 'c-d', effort: 'max', cacheTtl: '5m' },
  ]);
  assert.deepEqual(sent[0].agents, [
    { id: 'c-b', provider: 'claude', model: 'opus', effort: 'high', cacheTtl: '5m' },
    { id: 'c-c', provider: 'codex', model: 'gpt-x' },
    { id: 'c-d', provider: null, model: null },
  ]);
});

test('Add is off at eight, and when no conversation is left to add', () => {
  const many = Array.from({ length: 9 }, (_, i) => ({ id: `c-${i}`, title: `T${i}` }));
  const eight = liftAgents({ agents: many.slice(1, 9).map((s) => ({ id: s.id })), list: [{ id: 'c-a', title: 'Planning' }, ...many], choices });
  assert.equal(eight.ids.agentAdd.disabled, true);
  assert.equal(eight.ids.agentCount.textContent, '8 of 8');

  const none = liftAgents({ agents: [{ id: 'c-b' }, { id: 'c-c' }, { id: 'c-d' }], list, choices });
  assert.equal(none.ids.agentAdd.disabled, true, 'every other conversation is already attached');

  const some = liftAgents({ agents: [], list, choices });
  assert.equal(some.ids.agentAdd.disabled, false);
  assert.equal(some.ids.agentCount.textContent, 'None yet');
});

/**
 * The tab's changes and its Apply and Discard (D625), over a stand-in agent.
 * `hold` is a cache run under way: a save is held until Overview's Apply (D471).
 */
function liftApply({ agents = null, hold = false, reply = null } = {}) {
  const ids = { agentApply: node('button'), agentDiscard: node('button'), agentApplyText: node('span') };
  const scope = { session: { id: 'c-a', agents }, sessionList: list, sent: [], steps: [], notices: [], drawn: 0, hold, reply };
  const api = new Function('scope', 'el', `
    let session = scope.session;
    let sessionList = scope.sessionList;
    const MSG = { SESSION_PATCH: 'patch' };
    const notice = (t) => scope.notices.push(t);
    const explainReply = (res) => res.detail ?? res.error;
    const heldRun = () => (scope.hold ? { key: 'k' } : null);
    const send = async (type, body) => {
      scope.sent.push(body.agents);
      scope.during?.(api);
      if (scope.reply) return scope.reply;
      return { ok: true, data: scope.hold ? { agents: session.agents ?? null, pending: { agents: body.agents } } : { agents: body.agents } };
    };
    const renderAgents = () => { scope.drawn += 1; renderAgentApply(); };
    const afterTick = () => {};
    const applyWaiting = async () => { scope.steps.push('apply'); const { pending, ...rest } = session; session = { ...rest, ...pending }; };
    const discardWaiting = async () => { scope.steps.push('discard'); const { pending, ...rest } = session; session = rest; };
    const agentDrafts = new Map();
    let applyingAgents = false;
    ${['ticked', 'withoutHeld', 'agentChoices', 'savedAgents', 'agentRows', 'editAgents', 'renderAgentApply', 'applyAgents', 'discardAgents', 'agentShape', 'saveAgents', 'addAgentRow'].map(source).join('\n')}
    const api = { editAgents, agentRows, applyAgents, discardAgents, addAgentRow, get session() { return session; }, set session(v) { session = v; } };
    return api;
  `)(scope, (id) => ids[id] ?? null);
  return { api, ids, scope, rows: () => api.agentRows().map((r) => r.id) };
}

test('a change on the Agents tab shows at once and is saved only by Apply; Discard drops it (D625)', async () => {
  const t = liftApply({ agents: [{ id: 'c-b', provider: null, model: null }] });
  t.api.editAgents([{ id: 'c-b', provider: 'codex', model: 'gpt-x', effort: 'low' }]);
  t.api.addAgentRow();
  assert.deepEqual(t.rows(), ['c-b', 'c-c'], 'the tab has it');
  assert.equal(t.scope.drawn, 2, 'drawn with no answer waited for');
  assert.deepEqual(t.scope.sent, [], 'nothing saved');
  assert.equal(t.api.session.agents.length, 1, 'what a turn is sent with is unchanged');
  assert.deepEqual([t.ids.agentApply.disabled, t.ids.agentDiscard.disabled, t.ids.agentApply.textContent, t.ids.agentApplyText.textContent],
    [false, false, 'Apply', 'Not applied yet']);

  await t.api.discardAgents();
  assert.deepEqual([t.rows(), t.scope.sent, t.scope.steps], [['c-b'], [], []]);
  assert.deepEqual([t.ids.agentApply.disabled, t.ids.agentDiscard.disabled, t.ids.agentApplyText.textContent], [true, true, '']);

  t.api.editAgents([{ id: 'c-b', provider: 'codex', model: 'gpt-x' }]);
  t.api.addAgentRow();
  await t.api.applyAgents();
  assert.deepEqual(t.scope.sent, [[{ id: 'c-b', provider: 'codex', model: 'gpt-x' }, { id: 'c-c', provider: null, model: null }]], 'in one save');
  assert.deepEqual(t.scope.steps, [], 'no cache run: nothing more to put into effect');
  assert.deepEqual([t.rows(), t.ids.agentApply.disabled, t.ids.agentApply.textContent], [['c-b', 'c-c'], true, 'Apply']);

  // Changed back by hand: nothing to apply.
  t.api.editAgents([{ id: 'c-c' }]);
  t.api.editAgents(t.api.session.agents);
  assert.equal(t.ids.agentApply.disabled, true);
});

test('while a cache run holds changes, Apply puts them into effect as Overview\'s does, and Discard cancels what is held (D625)', async () => {
  const t = liftApply({ hold: true });
  t.api.addAgentRow();
  assert.equal(t.ids.agentApply.textContent, 'Apply · resets the cache');
  await t.api.applyAgents();
  assert.deepEqual(t.scope.steps, ['apply']);
  assert.deepEqual([t.api.session.agents.map((a) => a.id), t.api.session.pending], [['c-b'], undefined]);

  // Held by a tick or the model, with nothing changed here.
  t.api.session = { ...t.api.session, pending: { agents: [{ id: 'c-d' }] } };
  t.api.editAgents(t.api.agentRows());
  assert.deepEqual([t.ids.agentApply.disabled, t.ids.agentApplyText.textContent], [false, 'Held until Apply']);
  await t.api.discardAgents();
  assert.deepEqual([t.scope.steps, t.rows()], [['apply', 'discard'], ['c-b']]);
});

test('a refused Apply keeps the changes; one made while it saves is kept too; an agent the model adds or takes off meanwhile is not undone (D625)', async () => {
  const refused = liftApply({ reply: { ok: false, error: 'x', detail: 'no' } });
  refused.api.addAgentRow();
  await refused.api.applyAgents();
  assert.deepEqual([refused.rows(), refused.scope.notices, refused.ids.agentApply.disabled], [['c-b'], ['Could not save the agents: no'], false]);

  const during = liftApply({});
  during.api.addAgentRow();
  during.scope.during = (api) => { during.scope.during = null; api.addAgentRow(); };
  await during.api.applyAgents();
  assert.deepEqual([during.scope.sent[0].map((a) => a.id), during.rows(), during.ids.agentApply.disabled], [['c-b'], ['c-b', 'c-c'], false]);

  const other = liftApply({ agents: [{ id: 'c-b' }, { id: 'c-c' }] });
  other.api.editAgents([{ id: 'c-b', off: true }, { id: 'c-c' }]);
  other.api.session = { ...other.api.session, agents: [{ id: 'c-b' }, { id: 'c-d' }] };
  assert.deepEqual(other.api.agentRows(), [{ id: 'c-b', off: true }, { id: 'c-d' }]);
  await other.api.applyAgents();
  assert.deepEqual([other.scope.sent[0].map((a) => a.id), other.ids.agentApply.disabled], [['c-b', 'c-d'], true]);

  // Each conversation's changes are its own.
  const two = liftApply({});
  two.api.addAgentRow();
  two.api.session = { id: 'c-b', agents: null };
  assert.deepEqual(two.rows(), []);
  two.api.session = { id: 'c-a', agents: null };
  assert.deepEqual(two.rows(), ['c-b']);
});

test('Add adds a new conversation each press while the changes are held until Apply (D548)', async () => {
  // A cache run holds the tab's changes (D471): the applied rows stay empty
  // and the agent answers with them under `pending`. Add read the applied
  // rows, so each press added the first conversation again.
  const t = liftApply({ hold: true });
  t.api.session = { ...t.api.session, pending: { agents: [{ id: 'c-b' }] } };
  t.api.addAgentRow();
  t.api.addAgentRow();
  assert.deepEqual(t.rows(), ['c-b', 'c-c', 'c-d']);
  assert.equal(t.api.session.agents, null, 'still not applied: held until Apply');
  assert.match(panelJs, /el\('agentAdd'\)\?\.addEventListener\('click', \(\) => addAgentRow\(\)\);/);
  // Apply and Discard sit over the list.
  assert.match(panelHtml, /id="agentDiscard" disabled[\s\S]{0,200}>Discard<\/button>\s*<button[^>]*id="agentApply" disabled[\s\S]{0,300}>Apply<\/button>\s*<\/div>\s*<div class="section-list" id="agentList">/);
});

test('the count line\'s clock counts the rows the tab shows, held ones included (D548)', () => {
  const body = source('tickAgentCount');
  assert.doesNotMatch(body, /session\?\.agents/);
  assert.match(body, /agentRows\(\)/);
  assert.match(source('savedAgents'), /ticked\(\)/);
});

test('the ceiling is the agent\'s config.json, not a number in the panel', () => {
  // `agents.maxAttached` reaches the panel through /health; it was a fixed 8,
  // so raising the setting changed nothing on screen.
  const two = liftAgents({ agents: [{ id: 'c-b' }, { id: 'c-c' }], list, choices, maxAgents: 2 });
  assert.equal(two.ids.agentCount.textContent, '2 of 2');
  assert.equal(two.ids.agentAdd.disabled, true, 'stops at the configured 2, with Notes still free');
  assert.equal(two.ids.agentAdd.title, 'At most 2 agents');
  assert.doesNotMatch(panelJs, /const MAX_AGENTS = /);
  assert.match(panelJs, /const ceiling = agent\.agents\?\.maxAttached;/);
});

/* ---------- the card in the turn that asked ---------- */

function liftCard() {
  const opened = [];
  const fns = new Function('document', 'el', 'openSession', `
    ${line(/^const AGENT_COMMAND = .*$/m)}
    function setToolStatus(card, text, kind = '') {
      let n = card.querySelector('.tool-status');
      if (!n) { n = document.createElement('div'); n.className = 'tool-status'; card.append(n); }
      n.textContent = text; n.dataset.kind = kind;
    }
    function refreshToolSummary() {}
    ${source('toolOutputEl')}
    ${source('setAgentModel')}
    ${source('agentCard')}
    ${source('setAgentReply')}
    ${source('setAgentLine')}
    ${source('agentEnded')}
    return { agentCard, setAgentReply, setAgentLine, setAgentModel, agentEnded };
  `)(document, () => null, (id) => opened.push(id));
  return { ...fns, opened };
}

const agent = { name: 'price-scout', sessionId: 'c-b', title: 'Price Scout', provider: 'child', model: 'c-1' };

test('a call draws who was asked, with which model, the task, and a way to the conversation', () => {
  const { agentCard, opened } = liftCard();
  const card = agentCard({ jobId: 'a-1', command: 'ask_agent price-scout: cheapest laptop?', agent });
  assert.equal(card.className, 'tool agent-call');
  assert.equal(card.open, true, 'open while it is working');
  assert.equal(card.querySelector('.tool-head').textContent, 'Asked price-scout');
  assert.equal(card.querySelector('.agent-model-name').textContent, ' · c-1 via child');
  assert.equal(card.querySelector('.tool-cmd').textContent, 'cheapest laptop?');
  const open = card.querySelector('.agent-open');
  assert.equal(open.textContent, 'Open “Price Scout”');
  open.handlers.click({ preventDefault() {} });
  assert.deepEqual(opened, ['c-b']);
});

test('a finished call shows the answer and how it ended, folded', () => {
  const { agentCard } = liftCard();
  const card = agentCard({ command: 'ask_agent price-scout: go', agent, status: 'Agent: busy', tone: 'bad', output: 'it was busy' });
  assert.equal(card.open, false);
  const reply = card.querySelector('.tool-out');
  assert.ok(reply.classList.contains('agent-reply'));
  assert.equal(reply.children[0].textContent, 'it was busy');
  assert.equal(reply.children[0].className, 'agent-reply-text');
  assert.equal(card.querySelector('.tool-status').textContent, 'Agent: busy');
});

test('a progress line moves while it works, and a record reads its ending in words', () => {
  const { agentCard, setAgentLine, agentEnded } = liftCard();
  const card = agentCard({ command: 'ask_agent price-scout: go', agent });
  setAgentLine(card, 'Writing · 1,200 characters');
  assert.equal(card.querySelector('.agent-line').textContent, 'Writing · 1,200 characters');
  assert.deepEqual(agentEnded({ state: 'finished', exitCode: 0, status: 'done' }), { status: 'Agent: done', tone: 'ok' });
  assert.deepEqual(agentEnded({ state: 'finished', exitCode: 1, status: 'busy' }), { status: 'Agent: busy', tone: 'bad' });
  assert.deepEqual(agentEnded({ state: 'running' }), { status: '', tone: '' });
});

test('the panel keeps who answered when it writes a call down', () => {
  // Every run the panel saves goes through `condenseRun`; one that dropped
  // `agent` overwrote the agent's record and was redrawn as "Ran command".
  const condenseRun = new Function(`
    ${source('condense')}
    ${source('condenseRun')}
    return condenseRun;
  `)();
  const kept = condenseRun({ id: 't-1', jobId: 'a-1', command: 'ask_agent b: go', output: '42', status: 'Agent: done', tone: 'ok', agent });
  assert.deepEqual(kept.agent, agent);

  // And the reply whole (D281), as a command's output now is too (D343).
  const long = 'x'.repeat(60_000);
  const call = condenseRun({ jobId: 'a-2', command: 'ask_agent b: go', output: long, status: 'Agent: done', agent });
  assert.equal(call.output, long);
  assert.equal(call.clipped, undefined);
  const command = condenseRun({ jobId: 'j-1', command: 'cat big.log', output: long, status: 'Exit 0' });
  assert.equal(command.output, long, 'a command is not cut either');
});

test('the reply box opens at its end without being scrolled there', () => {
  const css = readFileSync(new URL('../../extension/sidepanel/panel.css', import.meta.url), 'utf8');
  assert.match(css, /\.tool-out\.agent-reply \{ display: flex; flex-direction: column-reverse; \}/);
  assert.doesNotMatch(source('setAgentReply'), /scrollTop/);
});

test('a record with an agent on it is drawn as a call, not as a command', () => {
  const replay = source('replayToolCard');
  assert.ok(replay.indexOf('if (run.agent) return agentCard(run);') > 0);
  assert.ok(replay.indexOf('if (run.agent) return agentCard(run);') < replay.indexOf("head.textContent = 'Ran command';"));
});

/* ---------- the question another conversation sent ---------- */

test('a question from another conversation names it, and goes there', () => {
  const opened = [];
  const askedBy = new Function('document', 'openSession', `${source('askedBy')}\nreturn askedBy;`)(document, (id) => opened.push(id));
  const wrap = node('div');
  const who = node('div');
  who.className = 'who';
  const label = node('span');
  label.textContent = 'You';
  who.append(label);
  wrap.append(who);

  askedBy({ wrap }, { sessionId: 'c-a', title: 'Planning' });
  assert.ok(wrap.classList.contains('asked-by'));
  assert.equal(label.textContent, 'Asked by ');
  const link = label.children[0];
  assert.equal(link.textContent, 'Planning');
  link.handlers.click();
  assert.deepEqual(opened, ['c-a']);
  assert.match(source('drawTurns'), /if \(m\.role === 'user' && m\.from\?\.sessionId\) askedBy\(t, m\.from\);/);
});

test('a reopened conversation keeps who asked, and a sync sees it change', () => {
  // The loader rebuilds each line field by field, and a field it does not name
  // is dropped on the way in: the store kept `from` and the label never showed.
  // Found live; this pins the line the loader needs.
  const open = source('openSessionNow');
  assert.match(open, /\.\.\.\(m\.from\?\.sessionId \? \{ from: m\.from \} : \{\}\)/);
  const lineKey = new Function(`${source('lineKey')}\nreturn lineKey;`)();
  const line = { id: 'm-1', role: 'user', content: 'go' };
  assert.notEqual(lineKey(line), lineKey({ ...line, from: { sessionId: 'c-a', title: 'Planning' } }));
});

test('a call announced before its model is known shows the model once the other conversation starts', () => {
  const { agentCard, setAgentModel } = liftCard();
  const card = agentCard({ command: 'ask_agent price-scout: go', agent: { name: 'price-scout', sessionId: 'c-b' } });
  assert.equal(card.querySelector('.agent-model-name').textContent, '');
  setAgentModel(card, agent);
  assert.equal(card.querySelector('.agent-model-name').textContent, ' · c-1 via child');
  assert.match(panelJs, /if \(event\.phase === 'started'\) \{\n\s*setAgentModel\(asked, event\.agent\);/);
});

test('the Agents head is the Models head, with Add on the right', () => {
  // Same shape as Models -> API: a title and caption on the left, the one
  // action on the right. Add used to sit under the list, where it moved down
  // every time an agent was added.
  const panel = panelHtml.slice(panelHtml.indexOf('id="chatAgentsPanel"'));
  const section = panel.slice(0, panel.indexOf('</section>'));
  const head = section.slice(section.indexOf('class="models-head'));
  const text = head.indexOf('<strong>Agents');
  const add = head.indexOf('id="agentAdd"');
  assert.ok(text !== -1 && add !== -1, 'title and Add are both in the head');
  assert.ok(text < add, 'Add comes after the title block, so margin-right:auto pushes it right');
  assert.ok(head.indexOf('models-caption') < add);
  assert.match(head.slice(add - 60, add), /class="icon-button"/, 'the head buttons Models uses');
  assert.ok(section.indexOf('id="agentList"') > add, 'the list is under the head, not beside it');
  assert.doesNotMatch(section, /agent-add-row/, 'no second Add under the list');
});

/* ---------- a conversation with no instruction of its own ---------- */

const withInstructions = [
  { id: 'c-a', title: 'Planning' },
  { id: 'c-b', title: 'Price Scout', provider: 'child', model: 'c-1', instruction: 'Find the cheapest price for a product.' },
  { id: 'c-d', title: 'Notes', provider: 'local', model: 'lfm' },
];
const rebuildOf = (row) => row.children[3].children.find((b) => b.classList.contains('agent-rebuild'));

test('a conversation with no instruction of its own is flagged, and ↻ is what the flag points at', () => {
  // The parent's model tells agents apart by title and the first line of each
  // one's instruction; without one of its own that line is the default's, the
  // same for every such agent.
  const { rows } = liftAgents({ agents: [{ id: 'c-b' }, { id: 'c-d' }], list: withInstructions.map((x) => ({ ...x })), choices });
  const [written, bare] = rows;

  assert.ok(!written.classList.contains('is-bare'));
  assert.equal(written.children.length, 6, 'no flag on a row with an instruction');
  assert.equal(written.children[4].className, 'agent-line', 'its line first');
  assert.equal(written.children[5].className, 'agent-instruction', 'its instruction instead');
  assert.ok(!rebuildOf(written).classList.contains('is-wanted'));

  assert.ok(bare.classList.contains('is-bare'));
  const flag = bare.children[5];
  assert.equal(flag.className, 'agent-flag');
  assert.match(flag.textContent, /No instruction of its own/);
  assert.match(flag.textContent, /only by its title/);
  assert.equal(bare.children[4].className, 'agent-line', 'the line, before the flag');
  assert.equal(bare.children.length, 6, 'the flag, and no instruction to show');
  assert.ok(rebuildOf(bare).classList.contains('is-wanted'));
  assert.equal(rebuildOf(bare).textContent, '↻');
});

test('↻ drafts an instruction, saves it to that conversation, and the flag goes', async () => {
  const lifted = liftAgents({
    agents: [{ id: 'c-d' }],
    list: withInstructions.map((x) => ({ ...x })),
    choices,
    send: async (type) => (type === 'draft'
      ? { ok: true, data: { instruction: 'Keep the user\'s notes and find them again.\nQuote them exactly.' } }
      : { ok: true, data: {} }),
  });
  await rebuildOf(lifted.rows[0]).handlers.click();

  assert.deepEqual(lifted.sent.map((s) => s.type), ['draft', 'patch'], 'drafted by the agent, saved like any edit');
  assert.deepEqual(lifted.sent[0].body, { sessionId: 'c-d', provider: 'local', model: 'lfm' }, 'with the conversation\'s own model');
  assert.deepEqual(lifted.sent[1].body, { id: 'c-d', instruction: 'Keep the user\'s notes and find them again.\nQuote them exactly.' },
    'saved to the attached conversation, not to this one');
  assert.match(lifted.notices.at(-1), /“Notes” now has an instruction: Keep the user's notes and find them again\.$/,
    'the notice quotes the first line, which is what the parent will read');
  assert.ok(!lifted.rows[0].classList.contains('is-bare'), 'redrawn without the flag');
});

test('replacing an instruction somebody wrote takes a second press', async () => {
  const lifted = liftAgents({
    agents: [{ id: 'c-b' }],
    list: withInstructions.map((x) => ({ ...x })),
    choices,
    send: async (type) => (type === 'draft' ? { ok: true, data: { instruction: 'New one.' } } : { ok: true, data: {} }),
  });
  const button = rebuildOf(lifted.rows[0]);
  await button.handlers.click();
  assert.equal(lifted.sent.length, 0, 'the first press only arms it');
  assert.equal(button.textContent, 'Replace?');
  assert.ok(button.classList.contains('is-armed'));

  button.handlers.blur();
  assert.equal(button.textContent, '↻', 'moving away disarms it');

  await button.handlers.click();
  await button.handlers.click();
  assert.deepEqual(lifted.sent.map((s) => s.type), ['draft', 'patch']);
});

test('a draft that fails saves nothing and says why', async () => {
  const lifted = liftAgents({
    agents: [{ id: 'c-d' }],
    list: withInstructions.map((x) => ({ ...x })),
    choices,
    send: async () => ({ ok: false, error: 'nothing_to_describe', detail: 'This conversation has nothing in it yet.' }),
  });
  await rebuildOf(lifted.rows[0]).handlers.click();
  assert.deepEqual(lifted.sent.map((s) => s.type), ['draft'], 'no save after a failed draft');
  assert.match(lifted.notices.at(-1), /Could not write an instruction for “Notes”: This conversation has nothing in it yet\./);
  assert.ok(lifted.rows[0].classList.contains('is-bare'), 'still flagged');
});

test('the draft is written by this agent\'s model, and a provider never travels without its own model', async () => {
  const run = async (agents, list, own = {}) => {
    const lifted = liftAgents({ agents, list, choices, session: own, send: async () => ({ ok: false, error: 'x' }) });
    await rebuildOf(lifted.rows[0]).handlers.click();
    return lifted.sent[0].body;
  };
  const bare = [{ id: 'c-a', title: 'Planning' }, { id: 'c-z', title: 'Zed' }];
  assert.deepEqual(await run([{ id: 'c-z', provider: 'other', model: 'o-9' }], bare),
    { sessionId: 'c-z', provider: 'other', model: 'o-9' }, 'the model chosen on the attachment first');
  assert.deepEqual(await run([{ id: 'c-z' }], [bare[0], { ...bare[1], provider: 'local', model: 'lfm' }]),
    { sessionId: 'c-z', provider: 'local', model: 'lfm' }, 'then the conversation\'s own');
  assert.deepEqual(await run([{ id: 'c-z' }], bare, { provider: 'codex', model: 'gpt-x' }),
    { sessionId: 'c-z', provider: 'codex', model: 'gpt-x' }, 'then this conversation\'s');
  assert.deepEqual(await run([{ id: 'c-z' }], bare),
    { sessionId: 'c-z', provider: null, model: null }, 'and with none set, the agent\'s default');
});

test('the draft reaches the agent through every hop', () => {
  const messages = readFileSync(new URL('../../extension/lib/messages.js', import.meta.url), 'utf8');
  const handlers = readFileSync(new URL('../../extension/lib/worker-handlers.js', import.meta.url), 'utf8');
  const client = readFileSync(new URL('../../extension/lib/agent-client.js', import.meta.url), 'utf8');
  const background = readFileSync(new URL('../../extension/background.js', import.meta.url), 'utf8');
  assert.match(messages, /CHAT_DRAFT_INSTRUCTION: 'aida\/chatDraftInstruction'/);
  assert.match(handlers, /\[MSG\.CHAT_DRAFT_INSTRUCTION\]: \(body\) => agent\.draftInstruction\(body\)/);
  assert.match(client, /request\('\/chat\/draft-instruction', \{ method: 'POST', body: \{ sessionId, provider, model \} \}\)/);
  // One model call can outlast the worker's 30s idle timer, as a dialog can.
  assert.match(background, /\[MSG\.CHAT_DRAFT_INSTRUCTION\]: \(body\) => whileWaiting\(\(\) => agent\.draftInstruction\(body\)\)/);
});

/* ---------- order and instruction ---------- */

test('↑ and ↓ swap a row with its neighbour and save the list, so #aN follows; the ends are off', () => {
  const three = [{ id: 'c-b' }, { id: 'c-c', provider: 'other', model: 'o-9' }, { id: 'c-d' }];
  const lifted = liftAgents({ agents: three, list, choices });
  const move = (row, dir) => row.children[3].children.find((b) => b.classList.contains(dir));
  const [first, middle, last] = lifted.rows;
  assert.equal(move(first, 'is-up').disabled, true, 'the first cannot go up');
  assert.equal(move(last, 'is-down').disabled, true, 'the last cannot go down');
  assert.equal(move(middle, 'is-up').disabled, false);
  assert.equal(move(middle, 'is-down').disabled, false);
  assert.equal(move(middle, 'is-up').textContent, '↑');
  assert.equal(move(middle, 'is-down').textContent, '↓');

  move(middle, 'is-up').handlers.click();
  assert.deepEqual(lifted.saved.at(-1).map((r) => r.id), ['c-c', 'c-b', 'c-d']);
  assert.deepEqual(lifted.saved.at(-1)[0], { id: 'c-c', provider: 'other', model: 'o-9' }, 'its model goes with it');
  move(middle, 'is-down').handlers.click();
  assert.deepEqual(lifted.saved.at(-1).map((r) => r.id), ['c-b', 'c-d', 'c-c']);
  move(first, 'is-up').handlers.click();
  assert.equal(lifted.saved.length, 2, 'a move off the end saves nothing');
});

test("a row shows its conversation's instruction, three lines until clicked, and stays open across a redraw", () => {
  const long = 'Find the cheapest price.\nCheck three shops.\nQuote the link.\nSay when it was checked.';
  const lifted = liftAgents({
    agents: [{ id: 'c-b' }],
    list: [{ id: 'c-a', title: 'Planning' }, { id: 'c-b', title: 'Price Scout', instruction: `  ${long}\n` }],
    choices,
  });
  const view = () => lifted.rows[0].children.find((c) => c.classList.contains('agent-instruction'));
  assert.equal(view().textContent, long, 'the whole of it, trimmed; CSS clamps it to three lines');
  assert.equal(view().tag, 'button', 'reachable by keyboard');
  assert.equal(view().classList.contains('is-open'), false);
  assert.equal(view().attrs['aria-expanded'], 'false');
  view().handlers.click();
  assert.equal(view().classList.contains('is-open'), true, 'redrawn open');
  assert.equal(view().attrs['aria-expanded'], 'true');
  lifted.render();
  assert.equal(view().classList.contains('is-open'), true, 'and kept open by the next redraw');
  view().handlers.click();
  assert.equal(view().classList.contains('is-open'), false);

  const css = readFileSync(new URL('../../extension/sidepanel/panel.css', import.meta.url), 'utf8');
  assert.match(css, /\.agent-instruction \{[^}]*-webkit-line-clamp: 3;/);
  assert.match(css, /\.agent-instruction\.is-open \{[^}]*-webkit-line-clamp: unset;/);
});

/* ---------- going to a conversation, and who has this one ---------- */

test('→ on a row goes to that conversation, on its Agents tab', async () => {
  const lifted = liftAgents({ agents: [{ id: 'c-b' }, { id: 'c-gone' }], list, choices });
  const open = (row) => row.children[3].children.find((b) => b.classList.contains('agent-open'));
  assert.equal(open(lifted.rows[0]).textContent, '→');
  assert.equal(open(lifted.rows[0]).title, 'Go to “Price Scout”, on its Agents tab');
  assert.equal(open(lifted.rows[1]), undefined, 'a conversation that is gone has nowhere to go');
  await open(lifted.rows[0]).handlers.click();
  assert.deepEqual(lifted.steps, [['open', 'c-b'], ['section', 'agents']]);
});

test('Used as an agent by: every conversation that has this one, its #aN there and the model it asks with, each one a way there', async () => {
  const lifted = liftAgents({
    agents: [],
    list: [
      { id: 'c-a', title: 'Planning', agents: [{ id: 'c-x' }] },
      { id: 'c-b', title: 'Price Scout', agents: [{ id: 'c-d' }, { id: 'c-a', provider: 'other', model: 'o-9' }] },
      { id: 'c-c', title: 'Coder', agents: [{ id: 'c-a' }] },
      { id: 'c-d', title: 'Notes', agents: null },
    ],
    choices,
  });
  const rows = lifted.ids.agentParentList.children;
  assert.deepEqual(rows.map((r) => r.dataset.parent), ['c-b', 'c-c'], 'not itself, not one that has others only');
  assert.deepEqual(rows.map((r) => r.children.map((c) => c.textContent)), [
    ['#a2', 'Price Scout', 'other · o-9', '→'],
    ['#a1', 'Coder', 'its own model', '→'],
  ]);
  assert.equal(lifted.ids.agentParentCount.textContent, '2');
  await rows[1].children[1].handlers.click();
  assert.deepEqual(lifted.steps, [['open', 'c-c'], ['section', 'agents']], 'the title goes there');
  await rows[0].children[3].handlers.click();
  assert.deepEqual(lifted.steps.slice(2), [['open', 'c-b'], ['section', 'agents']], 'and so does →');

  const alone = liftAgents({ agents: [], list, choices });
  assert.equal(alone.ids.agentParentList.children.length, 0);
  assert.equal(alone.ids.agentParentList.textContent, 'No conversation has this one as an agent.');
  assert.equal(alone.ids.agentParentCount.textContent, 'None');
  assert.match(panelHtml, /id="agentList"><\/div>\s*<!--[^>]*-->\s*<div class="agents-parents">[\s\S]*?id="agentParentList"/, 'under the agents');
});

test('any conversation attaching or dropping agents re-reads the list while Agents is showing, and so does opening the tab', () => {
  assert.match(panelJs, /if \(event\?\.type === 'activity'\) \{[\s\S]{0,400}?if \(event\.change === 'agents' && activeView === 'chat' && chatSection === 'agents'\) refreshAgentLinks\(\);/);
  assert.match(panelJs, /if \(name === 'agents'\) \{\s*renderAgents\(\);\s*refreshAgentLinks\(\);\s*\}/);
});

/*
 * Measured live: attach a child in the parent, follow → to the child, and its
 * "Used as an agent by" said None — the panel's list still had the parent's
 * agents from before the save.
 */
function liftSave({ list, own, reply = { ok: true, data: {} }, sessions = null }) {
  const ids = { agentList: node('div') };
  const scope = { session: own, sessionList: list, chatSection: 'agents', drawn: 0, picker: 0 };
  const api = new Function('scope', 'el', `
    let { session, sessionList, chatSection } = scope;
    const MSG = { SESSION_PATCH: 'patch', SESSIONS: 'sessions' };
    const send = async (type) => (type === 'sessions' ? ${JSON.stringify(sessions ? { ok: true, data: { sessions } } : { ok: false })} : ${JSON.stringify(reply)});
    const notice = () => {};
    const explainReply = () => '';
    const overviewOpen = () => false;
    const refreshSentBody = () => {};
    const afterTick = () => {};
    const renderAgents = () => { scope.drawn += 1; };
    const renderSessionPicker = () => { scope.picker += 1; };
    const agentDrafts = new Map();
    ${source('withoutHeld')}
    ${source('agentShape')}
    ${source('saveAgents')}
    ${source('refreshAgentLinks')}
    return { saveAgents, refreshAgentLinks, get list() { return sessionList; } };
  `)(scope, (id) => ids[id] ?? null);
  return { api, scope };
}

test('saving agents updates the list\'s copy, so the child\'s "Used as an agent by" sees it at once', async () => {
  const list = [{ id: 'c-a', title: 'Parent', agents: null }, { id: 'c-b', title: 'Child' }];
  const { api } = liftSave({ list, own: { id: 'c-a', agents: null } });
  await api.saveAgents([{ id: 'c-b' }]);
  assert.deepEqual(list[0].agents, [{ id: 'c-b', provider: null, model: null }]);
  await api.saveAgents([]);
  assert.equal(list[0].agents, null, 'and dropping it too');

  const refused = liftSave({ list: [{ id: 'c-a', agents: null }], own: { id: 'c-a', agents: null }, reply: { ok: false, error: 'x' } });
  await refused.api.saveAgents([{ id: 'c-b' }]);
  assert.equal(refused.api.list[0].agents, null, 'not when the save was refused');
});

test('opening Agents re-reads the list without opening anything; a failed read keeps the copy', async () => {
  const fresh = [{ id: 'c-a', title: 'Parent', agents: [{ id: 'c-b' }] }, { id: 'c-b', title: 'Child' }];
  const read = liftSave({ list: [{ id: 'c-a' }, { id: 'c-b' }], own: { id: 'c-b' }, sessions: fresh });
  await read.api.refreshAgentLinks();
  assert.deepEqual(read.api.list.map((s) => s.agents ?? null), [[{ id: 'c-b' }], null]);
  assert.equal(read.scope.drawn, 1);
  assert.equal(read.scope.picker, 1);

  const failed = liftSave({ list: [{ id: 'c-a' }], own: { id: 'c-b' } });
  await failed.api.refreshAgentLinks();
  assert.deepEqual(failed.api.list, [{ id: 'c-a' }]);
  assert.equal(failed.scope.drawn, 0);
});

test('hovering a row shows its conversation and model in full, as they are now', () => {
  const rows = [{ id: 'c-b' }, { id: 'c-c', provider: 'other', model: 'o-9' }, { id: 'c-d' }, { id: 'c-z' }, { id: 'c-a2', provider: 'gone', model: 'g-1' }];
  // Copies: this test renames one and rebinds another.
  const names = [...list.map((x) => ({ ...x })), { id: 'c-a2', title: '' }];
  const lifted = liftAgents({ agents: rows, list: names, choices });
  const pick = (i) => lifted.rows[i].children[1];

  assert.equal(pick(0).title, 'Price Scout');
  assert.equal(pick(3).title, 'A conversation that is gone');
  assert.equal(pick(4).title, 'Untitled');
  // Renamed elsewhere, with no redraw: the next hover has it.
  names[1].title = 'Price Scout, Europe';
  pick(0).handlers.pointerenter();
  assert.equal(pick(0).title, 'Price Scout, Europe');

  // Its own model, named on hover; a chosen one, as the option reads.
  assert.equal(modelOf(lifted.rows[0]).title, 'Its own model: child · c-1');
  assert.equal(modelOf(lifted.rows[1]).title, 'other · o-9');
  assert.equal(modelOf(lifted.rows[2]).title, 'Its own model: none chosen yet');
  assert.equal(modelOf(lifted.rows[4]).title, 'gone · g-1 — unavailable');
  // The child binds another model, on another device: the next hover follows.
  Object.assign(names[1], { provider: 'other', model: 'o-9' });
  modelOf(lifted.rows[0]).handlers.pointerenter();
  assert.equal(modelOf(lifted.rows[0]).title, 'Its own model: other · o-9');
});

test('an agent\'s rung and cache length name the model they are for', () => {
  const providers = [{ name: 'claude', type: 'claude', model: 'opus', models: ['opus'], options: { efforts: ['low', 'high'], effort: 'high', cacheTtls: ['5m', '1h'] } }];
  const { rows } = liftAgents({
    agents: [{ id: 'c-b', provider: 'claude', model: 'opus' }],
    list,
    choices: [{ provider: 'claude', model: 'opus', label: 'claude · opus' }],
    providers,
  });
  const cell = rows[0].children[2];
  assert.equal(cell.querySelector('.agent-effort').title, 'Reasoning effort for claude · opus');
  assert.match(cell.querySelector('.agent-cache').title, /this agent’s prompt cache, on claude · opus\. 1h: the default/);
});

test('each row has an on/off tick: unticked is saved as off, greyed, counted, and kept through a change of conversation or model', () => {
  const lifted = liftAgents({ agents: [{ id: 'c-b' }, { id: 'c-c', provider: 'other', model: 'o-9', off: true }], list, choices });
  const tick = (i) => lifted.rows[i].children[0].querySelector('.agent-on');
  assert.equal(tick(0).checked, true);
  assert.equal(tick(1).checked, false);
  assert.match(lifted.rows[1].className, /\bis-off\b/);
  assert.doesNotMatch(lifted.rows[0].className, /is-off/);
  assert.equal(lifted.ids.agentCount.textContent, '2 of 8 · 1 off');

  tick(0).checked = false;
  tick(0).handlers.change();
  assert.deepEqual(lifted.saved.at(-1)[0], { id: 'c-b', off: true });
  tick(1).checked = true;
  tick(1).handlers.change();
  assert.deepEqual(lifted.saved.at(-1)[1], { id: 'c-c', provider: 'other', model: 'o-9' }, 'on is no field at all');

  // Pointing the off row at another conversation, or another model, keeps it off.
  const pick = lifted.rows[1].children[1];
  pick.value = 'c-d';
  pick.handlers.change();
  assert.deepEqual(lifted.saved.at(-1)[1], { id: 'c-d', provider: null, model: null, off: true });
  const model = modelOf(lifted.rows[1]);
  model.value = 'child::c-1';
  model.handlers.change();
  assert.deepEqual(lifted.saved.at(-1)[1], { id: 'c-c', provider: 'child', model: 'c-1', off: true });
});

test('saving the list keeps a row\'s off', () => {
  assert.match(source('agentShape'), /\.\.\.\(a\.off === true \? \{ off: true \} : \{\}\)/);
});

test('under each row, its conversation and model in words, before the flag', () => {
  const names = [...list.map((x) => ({ ...x })), { id: 'c-e', title: '' }];
  const lifted = liftAgents({
    agents: [{ id: 'c-b' }, { id: 'c-c', provider: 'other', model: 'o-9' }, { id: 'c-d' }, { id: 'c-z' }, { id: 'c-e', provider: 'gone', model: 'g-1' }],
    list: names,
    choices,
  });
  const lineOf = (row) => row.children.find((c) => c.className === 'agent-line').textContent;
  assert.deepEqual(lifted.rows.map(lineOf), [
    '“Price Scout” · its own model: child · c-1',
    '“Coder” · answers with other · o-9',
    '“Notes” · no model chosen yet',
    'A conversation that is gone',
    '“Untitled” · answers with gone · g-1 — unavailable',
  ]);
});

test('a title or model changed in an attached conversation, on any device, redraws the Agents tab and Overview\'s Agents', () => {
  const body = source('applySessionMeta');
  const run = (state, meta) => new Function('state', `
    let { session, sessionList, chatSection } = state;
    const metaStamps = new Map();
    const isStamp = () => false;
    const renderSessionPicker = () => state.picker.push(1);
    const refreshSessionSettings = () => {};
    const renderAgents = () => state.drawn.push(1);
    const overviewOpen = () => chatSection === 'overview';
    const el = (id) => id;
    const overviewAgentLines = (agents, list) => agents.map((a) => list.find((x) => x.id === a.id).model);
    const paintNowLines = (host, lines) => state.overview.push([host, lines]);
    ${body}
    applySessionMeta(${JSON.stringify(meta)});
  `)(state);
  const fresh = (over = {}) => ({
    session: { id: 'c-a', agents: [{ id: 'c-b' }] },
    sessionList: [{ id: 'c-a' }, { id: 'c-b', title: 'Scout', provider: 'child', model: 'c-1' }, { id: 'c-x', title: 'X' }],
    chatSection: 'agents',
    picker: [],
    drawn: [],
    overview: [],
    ...over,
  });

  const moved = fresh();
  run(moved, { id: 'c-b', title: 'Scout', provider: 'other', model: 'o-9' });
  assert.deepEqual([moved.sessionList[1].provider, moved.sessionList[1].model], ['other', 'o-9'], 'kept on its entry');
  assert.equal(moved.drawn.length, 1);

  const renamed = fresh();
  run(renamed, { id: 'c-b', title: 'Scout, EU', provider: 'child', model: 'c-1' });
  assert.equal(renamed.drawn.length, 1);
  assert.equal(renamed.picker.length, 1);

  const same = fresh();
  run(same, { id: 'c-b', title: 'Scout', provider: 'child', model: 'c-1' });
  assert.equal(same.drawn.length, 0, 'nothing moved: no redraw, which would close an open select');

  const notAttached = fresh();
  run(notAttached, { id: 'c-x', title: 'X2', provider: 'other', model: 'o-9' });
  assert.equal(notAttached.drawn.length, 0);

  const elsewhere = fresh({ chatSection: 'overview' });
  run(elsewhere, { id: 'c-b', title: 'Scout', provider: 'other', model: 'o-9' });
  assert.equal(elsewhere.drawn.length, 0, 'drawn when the tab is opened');
  assert.equal(elsewhere.sessionList[1].provider, 'other');
  // Overview names an own-model agent's model (D367), so it is drawn again.
  assert.deepEqual(elsewhere.overview, [['overviewAgents', ['o-9']]]);
  assert.deepEqual(moved.overview, [], 'Overview not open: not drawn');
  const stillOverview = fresh({ chatSection: 'overview' });
  run(stillOverview, { id: 'c-b', title: 'Scout', provider: 'child', model: 'c-1' });
  assert.deepEqual(stillOverview.overview, [], 'nothing moved: not drawn');
});

/* ---------- the count line's summaries as agents (D458) ---------- */

test('beside the count: each child\'s idle countdown, or its summary being written (D458)', () => {
  let now = 1_000_000;
  const FakeDate = { now: () => now };
  const ticks = [];
  const clock = { Date: FakeDate, setInterval: (fn) => { ticks.push(fn); return 7; }, clearInterval: () => {} };
  const agents = [{ id: 'c-b' }, { id: 'c-c' }, { id: 'c-d' }];
  const rows = [
    { id: 'c-a', title: 'Planning' },
    { id: 'c-b', title: 'Price Scout', compactInMs: 552_000 },
    { id: 'c-c', title: 'Slow Check', compactInMs: 220_000 },
    { id: 'c-d', title: 'Notes' },
  ];
  const lifted = liftAgents({ agents, list: rows, choices, maxAgents: 32, clock });
  assert.equal(lifted.ids.agentCount.textContent, '3 of 32 · #a1 compacts in 9:12 · #a2 in 3:40');
  assert.equal(ticks.length, 1, 'a one-second clock while a countdown shows');
  now += 2_000;
  ticks[0]();
  assert.equal(lifted.ids.agentCount.textContent, '3 of 32 · #a1 compacts in 9:10 · #a2 in 3:38');

  const writing = liftAgents({
    agents,
    list: [rows[0], { id: 'c-b', compacting: true, idleCompacting: true }, { id: 'c-c', compacting: true }, rows[3]],
    choices, maxAgents: 32, clock: { ...clock, setInterval: () => { throw new Error('no clock without a countdown'); } },
  });
  assert.equal(writing.ids.agentCount.textContent, '3 of 32 · #a1 compacting (idle) · #a2 compacting');

  const quiet = liftAgents({ agents: [{ id: 'c-d', off: true }], list: rows, choices, maxAgents: 32, clock: { ...clock, setInterval: () => { throw new Error('none'); } } });
  assert.equal(quiet.ids.agentCount.textContent, '1 of 32 · 1 off');
});

test('the count line reads again when an agent\'s task, summary or countdown begins or ends (D458)', () => {
  assert.match(panelJs, /if \(event\.change === 'working' && \(agentsShowing \|\| overviewShowing\)\) refreshAgentLinks\(\);/);
  assert.match(panelJs, /refreshAgentLinks\(\);\s*agentActivity\(event\);/);
  assert.match(panelJs, /el\('agentCount'\)\.textContent = agentCountText\(rows, sessionList\);\s*tickAgentCount\(\);/);
  // The card and the Chat List name the idle summary.
  assert.match(panelJs, /event\.phase === 'idle_compacting'\) \{[\s\S]{0,400}?to finish its idle compaction/);
  assert.match(panelJs, /item\.idleCompacting \? 'compacting \(idle\)' : 'compacting now'/);
});

/* ---------- the queue (D459, D473, D475) ---------- */

function liftQueue({ view = null, sent = [], open = true, next = null, room = null, locked = false } = {}) {
  const host = node('section');
  host.hidden = true;
  host.style = {};
  const button = node('button');
  button.hidden = true;
  const opened = [];
  const notices = [];
  const body = node('body');
  // The chat bar the card hangs from, and the top of the transcript (D486).
  if (room) host.parentElement = { getBoundingClientRect: () => ({ top: room.bar }) };
  const scope = { sent, opened, open, next, notices, locked };
  const page = {
    createElement: (tag) => { const n = document.createElement(tag); n.style ??= {}; return n; },
    body,
    querySelector: (sel) => (sel === '.log-wrap' && room ? { getBoundingClientRect: () => ({ top: room.top }) } : null),
  };
  const fn = new Function('document', 'el', 'scope', `
    const send = async (type, body) => {
      scope.sent.push({ type, body });
      if (scope.fail) return { ok: false, error: 'down' };
      return { ok: true, data: type === 'get' ? scope.next : { queue: scope.next ?? null } };
    };
    const MSG = { QUEUE_CANCEL: 'cancel', QUEUE_REMOVE: 'remove', QUEUE_RESUME: 'resume', QUEUE_GET: 'get' };
    const notice = (text) => scope.notices.push(text);
    const explainReply = (r) => r.error;
    const openSession = (id) => scope.opened.push(id);
    const stamp = () => '09:00';
    // Being compacted (D528): the rows say they go after it.
    const conversationLocked = () => scope.locked === true;
    let session = { id: 'c-p' };
    let queueView = null;
    let queueOpen = scope.open;
    let queueShowHandled = false;
    const QUEUE_GAP = 12;
    const QUEUE_TIP_MAX = 400;
    let queueTipAnchor = null;
    let queueTipItem = null;
    ${source('oneLine')}
    ${source('queueTipText')}
    ${source('queueTip')}
    ${source('showQueueTip')}
    ${source('hideQueueTip')}
    ${source('sizeQueueCard')}
    ${source('placeLabel')}
    ${source('taskOrderKey')}
    ${source('readTaskOrder')}
    ${source('orderedTasks')}
    ${source('queueEntries')}
    ${source('queueLabel')}
    ${source('toggleQueue')}
    ${source('queueTaskState')}
    ${source('queueEntryState')}
    ${source('scheduledNumbers')}
    ${source('queueButton')}
    ${source('cancelQueued')}
    ${source('unqueueMessage')}
    ${source('refreshQueue')}
    ${source('resumeQueue')}
    ${source('queueRow')}
    ${source('holdQueuePlace')}
    ${source('queueFitting')}
    // The bar and the chat's note follow the queue's compaction to fit (D591): not drawn here.
    const syncChatBar = () => {};
    const noteQueueFit = () => {};
    ${source('renderQueueCard')}
    return { renderQueueCard, queueTaskState, queueEntryState, queueLabel, queueEntries, toggleQueue, isOpen: () => queueOpen, showHandled: () => queueShowHandled, tipItem: () => queueTipItem };
  `)(page, (id) => ({ queueCard: host, queueToggle: button })[id] ?? null, scope);
  if (view) fn.renderQueueCard(view);
  return { host, button, opened, sent, notices, scope, body, ...fn };
}
const texts = (n) => (n.children ?? []).map((k) => (typeof k === 'string' ? k : k.textContent));
/** The list's rows, top to bottom, as their cells read. */
const rowsOf = (q) => {
  const rows = q.host.children.find((c) => c.className === 'queue-rows');
  return (rows?.children ?? []).filter((r) => r.className.startsWith('queue-row'));
};

test('a waiting call is in the Queue: Queue (n), its place, then answering; nothing to cancel, Stop ends it (D577)', () => {
  const view = { line: [], tasks: [
    { id: 'q-c1', agent: '#a1', childId: 'c-a', title: 'A', task: 'hi', state: 'waiting', call: true, position: 1 },
  ] };
  const q = liftQueue({ view, open: false });
  assert.equal(q.button.hidden, false, 'the button shows for a waiting call alone');
  assert.equal(q.button.textContent, 'Queue (1)');
  q.toggleQueue();
  const [head] = q.host.children;
  assert.deepEqual(texts(head), ['Queue · 1 agent call', 'Refresh'], 'no Cancel all: the call is the running turn\'s');
  const [row] = rowsOf(q);
  assert.deepEqual(texts(row), ['1', '#aq', '#a1', 'hi', 'waiting · 1st for #a1'], 'and no Cancel on its row');
  assert.match(row.dataset.tip, /Stop ends it$/);
  q.renderQueueCard({ line: [], tasks: [{ ...view.tasks[0], state: 'running', position: undefined }] });
  assert.deepEqual(texts(rowsOf(q)[0]), ['1', '#aq', '#a1', 'hi', 'answering this turn']);
  // Answered, it is gone; the button stays, the list open and empty (D578).
  q.renderQueueCard({ line: [], tasks: [] });
  assert.equal(q.button.hidden, false);
  assert.deepEqual(rowsOf(q), []);
});

test('the card says a call waits for the agent\'s own turn (D577)', () => {
  assert.match(panelJs, /event\.reason === 'turn' \? ` · waiting for “\$\{title\}” to finish its turn`/);
});

const SAMPLE = {
  line: [
    { id: 'q-9', kind: 'prompt', text: 'stop and summarise' },
    { id: 'q-8', kind: 'scheduled', taskId: 't-b', taskKind: 'prompt', text: 'write the daily report', firedAt: 1 },
    { id: 'q-7', kind: 'answer', taskId: 'q-2', agent: '#a2', childId: 'c-b', title: 'B', task: 'check stock', status: 'done' },
  ],
  tasks: [
    { id: 'q-1', agent: '#a2', childId: 'c-b', title: 'B', task: 'done one', state: 'handled', status: 'done' },
    { id: 'q-2', agent: '#a2', childId: 'c-b', title: 'B', task: 'check stock', state: 'answered', status: 'done' },
    { id: 'q-3', agent: '#a1', childId: 'c-a', title: 'A', task: 'full market report', state: 'running', progress: { chars: 1240 } },
    { id: 'q-5', agent: '#a3', childId: 'c-c', title: 'C', task: 'compare warranty', state: 'waiting', position: 2 },
  ],
  scheduledTasks: [{ id: 't-a', createdAt: 1, description: null }, { id: 't-b', createdAt: 2, description: 'daily report' }],
  sending: null,
  paused: null,
};

test('the queue: one line numbered in the order it goes, drawn highest first so the next is at the foot (D475)', async () => {
  const q = liftQueue({ view: SAMPLE });
  const [head] = q.host.children;
  assert.deepEqual(texts(head), ['Queue · 1 message · 1 scheduled · 3 agent tasks', 'Refresh', 'Cancel all']);
  const rows = rowsOf(q);
  // 5 at the top, 1 — sent next — at the foot, nearest the bar.
  assert.deepEqual(rows.map((r) => texts(r).slice(0, 5)), [
    ['5', '#aq', '#a3', 'compare warranty', 'waiting · 2nd for #a3'],
    ['4', '#aq', '#a1', 'full market report', 'running · 1,240 chars'],
    ['3', '#aq', '#a2', 'check stock', 'answered · waiting'],
    ['2', '#sq', '#t2', 'daily report', 'waiting'],
    ['1', '#msg', 'You', 'stop and summarise', 'sent next'],
  ]);
  // The handled one is folded, under the line.
  const rowsBox = q.host.children.find((c) => c.className === 'queue-rows');
  const more = rowsBox.children.at(-1);
  assert.deepEqual(texts(more), ['Show 1 handled']);
  more.children[0].handlers.click();
  const unfolded = rowsOf(q);
  assert.deepEqual(texts(unfolded.at(-1)).slice(0, 5), ['✓', '#aq', '#a2', 'done one', 'answered · handled']);
  assert.equal(texts(unfolded.at(-1)).length, 5, 'nothing to do on a handled one');

  // What each row offers.
  await rows[4].children.at(-1).handlers.click();
  assert.deepEqual(q.sent.at(-1), { type: 'remove', body: { id: 'c-p', itemId: 'q-9' } });
  await rows[3].children.at(-1).handlers.click();
  assert.deepEqual(q.sent.at(-1), { type: 'remove', body: { id: 'c-p', itemId: 'q-8' } }, 'a scheduled copy is dropped the same way');
  await rows[2].children.at(-1).handlers.click();
  assert.deepEqual(q.sent.at(-1), { type: 'cancel', body: { id: 'c-p', taskId: 'q-2' } });
  await rows[0].children.at(-1).handlers.click();
  assert.deepEqual(q.sent.at(-1), { type: 'cancel', body: { id: 'c-p', taskId: 'q-5' } });
  await head.children.at(-1).handlers.click();
  assert.deepEqual(q.sent.at(-1), { type: 'cancel', body: { id: 'c-p' } });

  // Being sent: number 1, nothing to take back, and the line's first is next after it.
  const sending = liftQueue({ view: { ...SAMPLE, sending: { id: 'q-6', kind: 'answer', taskId: 'q-0', agent: '#a1', task: 'earlier' } } });
  const s = rowsOf(sending);
  assert.deepEqual(texts(s.at(-1)), ['1', '#aq', '#a1', 'earlier', 'sending now']);
  assert.deepEqual(texts(s.at(-2)).slice(0, 5), ['2', '#msg', 'You', 'stop and summarise', 'sent next']);
  // An approval is answered in the child.
  const asks = liftQueue({ view: { tasks: [{ id: 'q-4', agent: '#a2', childId: 'c-b', title: 'B', task: 'recheck', state: 'running', progress: { approval: 'echo hi' } }] } });
  const [row] = rowsOf(asks);
  assert.deepEqual(texts(row).slice(4), ['waiting for approval in “B”', 'Open', 'Cancel']);
  row.children[5].handlers.click();
  assert.deepEqual(asks.opened, ['c-b']);
  assert.equal(asks.queueTaskState({ id: 'q-2', state: 'answered', status: 'failed' }, { sending: { taskId: 'q-2' } }), 'answered (failed) · being handled');
});

test('Queue (n) in the chat bar opens the list and reads Close Queue; only it closes it, an empty queue included (D473, D475, D578)', () => {
  const q = liftQueue({ view: SAMPLE, open: false });
  assert.equal(q.button.hidden, false);
  assert.equal(q.button.textContent, 'Queue (5)');
  assert.equal(q.button.classList.contains('queue-attention'), false);
  assert.equal(q.host.hidden, true, 'closed until asked');
  q.toggleQueue();
  assert.equal(q.host.hidden, false);
  assert.equal(q.button.textContent, 'Close Queue');
  assert.equal(q.button.attrs['aria-expanded'], 'true');
  q.renderQueueCard({ ...SAMPLE, line: SAMPLE.line.slice(1) });
  assert.equal(q.host.hidden, false, 'a change keeps it open');
  q.toggleQueue();
  assert.equal(q.host.hidden, true);
  assert.equal(q.button.textContent, 'Queue (4)');
  q.toggleQueue();
  q.renderQueueCard({ tasks: [], line: [] });
  // Always there (D578; was hidden when empty): emptied, the list stays open until its button closes it.
  assert.equal(q.button.hidden, false);
  assert.equal(q.isOpen(), true);
  assert.equal(q.button.textContent, 'Close Queue');
  assert.deepEqual(texts(q.host.children[0]), ['Queue · nothing waiting', 'Refresh'], 'no Cancel all with nothing to cancel');
  q.toggleQueue();
  assert.equal(q.button.textContent, 'Queue (0)');
  assert.equal(q.host.hidden, true);
  // With no conversation's queue read yet, it still reads Queue (0).
  const none = liftQueue({ open: false });
  none.renderQueueCard(null);
  assert.equal(none.button.hidden, false);
  assert.equal(none.button.textContent, 'Queue (0)');
  none.toggleQueue();
  assert.equal(none.host.hidden, false, 'and opens, empty');

  const asks = liftQueue({ view: { tasks: [{ id: 'q-4', state: 'running', progress: { approval: 'rm x' } }], paused: { since: 1 } }, open: false });
  assert.equal(asks.button.textContent, 'Queue (1) · approval', 'an approval before the pause: it needs you first');
  assert.equal(asks.button.classList.contains('queue-attention'), true);
  assert.equal(asks.host.hidden, true, 'it does not open itself');
  const held = liftQueue({ view: { ...SAMPLE, paused: { since: 1, reason: 'restart' } }, open: false });
  assert.equal(held.button.textContent, 'Queue (5) · paused');
  assert.equal(held.button.classList.contains('queue-attention'), true);
});

test('after a restart the list is held: it says so, each row is held, and Resume and Refresh read it again (D475)', async () => {
  const view = {
    ...SAMPLE,
    tasks: [...SAMPLE.tasks.slice(0, 3), { ...SAMPLE.tasks[3], stopped: true, position: 1 }],
    paused: { since: 1, reason: 'restart' },
  };
  const q = liftQueue({ view, next: { line: [], tasks: [] } });
  const [head] = q.host.children;
  assert.deepEqual(texts(head), ['Queue · paused after the agent restarted', 'Resume', 'Refresh', 'Cancel all']);
  assert.deepEqual(rowsOf(q).map((r) => texts(r)[4]), ['stopped by restart', 'running · 1,240 chars', 'answered · held', 'held', 'held']);
  assert.equal(texts(rowsOf(q)[3])[3], 'daily report · fired 09:00', 'a held fire says when it fired');
  await head.children[1].handlers.click();
  assert.deepEqual(q.sent.at(-1), { type: 'resume', body: { id: 'c-p' } });
  assert.equal(q.button.textContent, 'Close Queue', 'redrawn from the answer');
  assert.deepEqual(texts(q.host.children[0]), ['Queue · nothing waiting', 'Refresh'], 'redrawn from the answer, now empty');

  // Refresh: reads it again, says so while it waits, and says when it cannot.
  const r = liftQueue({ view: SAMPLE, next: SAMPLE });
  const refresh = r.host.children[0].children[1];
  const going = refresh.handlers.click();
  assert.equal(refresh.textContent, 'Refreshing…');
  assert.equal(refresh.disabled, true);
  await going;
  assert.deepEqual(r.sent.at(-1), { type: 'get', body: { id: 'c-p' } });
  assert.equal(r.host.children[0].children[1].textContent, 'Refresh', 'drawn again');
  r.scope.fail = true;
  const again = r.host.children[0].children[1];
  await again.handlers.click();
  assert.equal(again.textContent, 'Refresh');
  assert.equal(again.disabled, false);
  assert.deepEqual(r.notices, ['Could not refresh the queue: down']);
});

test('the list is as tall as the room above the bar, then its rows scroll under the heading, opened at its foot (D486; was ten rows)', () => {
  const many = { line: Array.from({ length: 12 }, (_, i) => ({ id: `q-${i}`, kind: 'prompt', text: `m${i}` })), tasks: [] };
  // The bar's top at 500, the transcript's at 100: 388px for the card.
  const q = liftQueue({ view: null, room: { bar: 500, top: 100 } });
  const realCreate = document.createElement;
  document.createElement = (tag) => {
    const n = realCreate(tag);
    n.scrollHeight = 600;
    n.clientHeight = 360;
    return n;
  };
  try {
    q.renderQueueCard(many);
    assert.equal(q.host.style.maxHeight, '388px', 'from the bar up to the transcript, less the gap');
    const rows = q.host.children.find((c) => c.className === 'queue-rows');
    assert.equal(rows.style?.maxHeight, undefined, 'no row count sets the rows\' height');
    assert.equal(rows.scrollTop, 240, 'at its foot, where the next one is');
    assert.equal(texts(rows.children[0])[0], '12');
    q.renderQueueCard({ ...many, line: many.line.slice(0, 2) });
    assert.equal(q.host.style.maxHeight, '388px', 'a cap, not a height: a short list is as tall as its rows');
  } finally {
    document.createElement = realCreate;
  }
  // No room measured (or none left): no cap at all, rather than a wrong one.
  const none = liftQueue({ view: many, room: { bar: 100, top: 100 } });
  assert.equal(none.host.style.maxHeight, '');
  const unmeasured = liftQueue({ view: many });
  assert.equal(unmeasured.host.style.maxHeight, '');
  // Closed, it is not measured.
  const shut = liftQueue({ view: many, open: false, room: { bar: 500, top: 100 } });
  assert.equal(shut.host.style.maxHeight, undefined);

  const css = readFileSync(new URL('../../extension/sidepanel/panel.css', import.meta.url), 'utf8');
  const card = css.slice(css.indexOf('.queue-card {'), css.indexOf('}', css.indexOf('.queue-card {')));
  assert.doesNotMatch(card, /(^|[^-])height:/, 'no set height on the card');
  assert.match(card, /display: flex;\s*flex-direction: column;/);
  assert.match(css, /\.queue-rows \{ overflow-y: auto; min-height: 0; \}/);
  assert.doesNotMatch(panelJs, /QUEUE_ROWS/);
  // The values the lifted list was tested with are the panel's own.
  assert.match(panelJs, /\nconst QUEUE_GAP = 12;\n/);
  assert.match(panelJs, /\nconst QUEUE_TIP_MAX = 400;\n/);
  // Measured again when the window or the transcript's box changes.
  assert.match(panelJs, /const resizeQueue = \(\) => \{\s*if \(queueOpen\) renderQueueCard\(queueView\);\s*\};\s*window\.addEventListener\('resize', resizeQueue\);/);
  assert.match(panelJs, /new ResizeObserver\(resizeQueue\)\.observe\(document\.querySelector\('\.log-wrap'\)\)/);
});

test('every row has a balloon above it: who, the whole text, where it is; a button says what it does (D486)', () => {
  const long = `fix the guards ${'and more '.repeat(60)}`;
  const q = liftQueue({ view: {
    line: [{ id: 'q-1', kind: 'prompt', text: 'check\n  the totals' }],
    tasks: [{ id: 't-1', agent: '#a2', title: 'Builder', childId: 'c-b', task: long, state: 'running', progress: { chars: 1204 } }],
  } });
  const rows = q.host.children.find((c) => c.className === 'queue-rows').children;
  const [task, prompt] = rows;
  assert.equal(prompt.dataset.tip, 'You · check the totals · sent next');
  assert.equal(task.dataset.tip.split(' · ')[0], '#a2 (“Builder”)');
  const quoted = task.dataset.tip.split(' · ')[1];
  assert.equal(quoted.length, 400, 'the whole text, up to 400 characters');
  assert.ok(quoted.endsWith('…'));
  assert.equal(task.dataset.tip.split(' · ').at(-1), 'running · 1,204 chars'.split(' · ').at(-1));
  assert.ok(!task.children.some((c) => c.title), 'no native title: the balloon says it');

  // Pointed at: one anchor, fixed outside the rows, over the row, pinned open, up.
  task.getBoundingClientRect = () => ({ left: 10, top: 300, width: 500 });
  task.handlers.mouseover({ target: { closest: () => null } });
  const [anchor] = q.body.children;
  assert.equal(anchor.className, 'queue-tip');
  assert.deepEqual([anchor.style.left, anchor.style.top, anchor.style.width], ['10px', '300px', '500px']);
  assert.equal(anchor.attrs['data-balloon-pos'], 'up');
  assert.equal(anchor.attrs['data-balloon-length'], 'xlarge');
  assert.equal(anchor.attrs['aria-label'], task.dataset.tip);
  assert.ok(Object.hasOwn(anchor.attrs, 'data-balloon-visible'));
  assert.equal(anchor.hidden, false);

  // Over its button: what the button does, from the button.
  const cancel = task.children.find((c) => c.textContent === 'Cancel');
  cancel.getBoundingClientRect = () => ({ left: 460, top: 302, width: 40 });
  task.handlers.mouseover({ target: { closest: (sel) => (sel === 'button' ? cancel : null) } });
  assert.equal(anchor.attrs['aria-label'], 'Cancel this agent task');
  assert.equal(anchor.style.left, '460px');
  assert.equal(q.body.children.length, 1, 'one anchor, reused');

  // Left, or scrolled: hidden.
  task.handlers.mouseleave();
  assert.equal(anchor.hidden, true);
  assert.ok(!Object.hasOwn(anchor.attrs, 'data-balloon-visible'));
  prompt.handlers.focusin({ target: prompt });
  assert.equal(anchor.attrs['aria-label'], 'You · check the totals · sent next', 'by keyboard too');
  prompt.handlers.focusout();
  assert.equal(anchor.hidden, true);
  task.handlers.mouseover({ target: {} });
  q.host.children.find((c) => c.className === 'queue-rows').handlers.scroll();
  assert.equal(anchor.hidden, true);
});

test('a redraw keeps the balloon on the row still pointed at, with its new state; drops it otherwise (D486)', () => {
  const view = (chars) => ({ line: [], tasks: [{ id: 't-1', agent: '#a2', childId: 'c-b', task: 'build it', state: 'running', progress: { chars } }] });
  const q = liftQueue({ view: view(10) });
  const realCreate = document.createElement;
  let hovered = true;
  document.createElement = (tag) => {
    const n = realCreate(tag);
    n.matches = (sel) => sel === ':hover' && hovered;
    n.getBoundingClientRect = () => ({ left: 0, top: 50, width: 300 });
    return n;
  };
  try {
    const first = q.host.children.find((c) => c.className === 'queue-rows').children[0];
    first.handlers.mouseover({ target: {} });
    q.renderQueueCard(view(20));
    const anchor = q.body.children[0];
    assert.equal(anchor.hidden, false);
    assert.match(anchor.attrs['aria-label'], /running · 20 chars$/);
    assert.equal(q.tipItem(), 't-1');
    hovered = false;
    q.renderQueueCard(view(30));
    assert.equal(anchor.hidden, true, 'the pointer left while it was redrawn');
    assert.equal(q.tipItem(), null);
  } finally {
    document.createElement = realCreate;
  }
  const css = readFileSync(new URL('../../extension/sidepanel/panel.css', import.meta.url), 'utf8');
  assert.match(css, /\.queue-tip\[aria-label\]\[data-balloon-pos\] \{ position: fixed; height: 0; pointer-events: none;/);
  assert.match(css, /\.queue-tip\[hidden\] \{ display: none; \}/);
});

test('the list sits over the foot of the transcript, from between Selector and Compact, and a switch closes it (D473)', () => {
  const frame = panelHtml.slice(panelHtml.indexOf('<div class="log-frame">'), panelHtml.indexOf('<nav class="prompt-rail" id="promptRail"'));
  assert.doesNotMatch(frame, /queueCard/);
  assert.match(panelHtml, /<div class="chat-bar">\s*<!--[\s\S]*?-->\s*<section id="queueCard" class="queue-card" hidden aria-label="Queue"><\/section>/);
  assert.match(panelHtml, /id="pickElement"[^\n]*>Selector<\/button>\s*<button id="queueToggle" type="button" class="linky queue-toggle" aria-expanded="false" aria-controls="queueCard"[^>]*>Queue \(0\)<\/button>\s*<button type="button" class="linky" id="chatCompact"/);
  const css = readFileSync(new URL('../../extension/sidepanel/panel.css', import.meta.url), 'utf8');
  const rule = css.slice(css.indexOf('.queue-card {'), css.indexOf('}', css.indexOf('.queue-card {')));
  for (const want of ['position: absolute;', 'bottom: calc(100% + 4px);']) assert.ok(rule.includes(want), want);
  assert.match(css, /\.chat-bar \{[^}]*position: relative;/);
  assert.match(panelJs, /queueOpen = false;\s*queueShowHandled = false;\s*loadQueueCard\(\);/);
  assert.match(panelJs, /el\('queueToggle'\)\?\.addEventListener\('click', toggleQueue\);/);
  // Scheduled fires count in the picker's "waiting" too.
  assert.match(panelJs, /\(s\.answersWaiting \?\? 0\) \+ \(s\.promptsQueued \?\? 0\) \+ \(s\.scheduledQueued \?\? 0\)/);
});

test('an answer line says which agent answered and goes there; the record keeps it (D459)', () => {
  const wrap = node('div');
  const who = node('div');
  who.className = 'who';
  const label = node('span');
  who.append(label);
  wrap.append(who);
  const opened = [];
  const answeredBy = new Function('document', 'openSession', `${source('answeredBy')}\nreturn answeredBy;`)(document, (id) => opened.push(id));
  answeredBy({ wrap }, { agent: '#a2', sessionId: 'c-b', title: 'Price Scout', status: 'failed' });
  assert.equal(label.textContent, 'Answer from #a2 ');
  assert.equal(label.children[0].textContent, 'Price Scout');
  assert.equal(label.children[1], ' · failed');
  label.children[0].handlers.click();
  assert.deepEqual(opened, ['c-b']);
  assert.match(panelJs, /if \(m\.role === 'user' && m\.answer\?\.sessionId\) answeredBy\(t, m\.answer\);/);
  assert.match(panelJs, /\.\.\.\(m\.answer\?\.sessionId \? \{ answer: m\.answer \} : \{\}\),/);
  assert.match(source('lineKey'), /m\.answer \?\? null,/);
});

test('while a turn runs the box stays open and Send queues; the Agents count and the picker show what waits (D459)', () => {
  assert.match(panelJs, /el\('input'\)\.disabled = false;/);
  assert.match(panelJs, /if \(el\('queueSend'\)\) el\('queueSend'\)\.hidden = !busy;/);
  assert.match(panelJs, /if \(port \|\| turnInFlight\) \{\s*queueMessage\(text\);\s*return;\s*\}/);
  assert.match(panelHtml, /<button id="queueSend" type="submit"[^>]*>Queue<\/button>/);
  assert.match(panelHtml, /<section id="queueCard" class="queue-card" hidden/);
  assert.match(panelHtml, /<button id="queueToggle"/);
  // Attachments go by path (D528): queued, not refused.
  assert.doesNotMatch(source('queueMessage'), /if \(attachedTabsContext\.length\) \{/);
  assert.match(source('queueMessage'), /const queued = await queuedText\(text\);/);

  const lifted = liftAgents({ agents: [{ id: 'c-b' }], list: [{ id: 'c-a' }, { id: 'c-b', title: 'B', queued: 3 }], choices, maxAgents: 32 });
  assert.equal(lifted.ids.agentCount.textContent, '1 of 32 · #a1 3 queued');
  const pickerBusy = new Function('liveTurns', `${source('pickerBusy')}\nreturn pickerBusy;`)(new Map());
  assert.equal(pickerBusy({ id: 's', answersWaiting: 2, promptsQueued: 1 }), '3 waiting in its queue');
  assert.equal(pickerBusy({ id: 's' }), '');
});

/* ---------- Steer, and answers into a running turn (D478) ---------- */

test('a steer is #msg in the line, waiting for the next round; an answer waiting is ×, not Cancel; a batch is handled together (D478)', async () => {
  const view = {
    ...SAMPLE,
    line: [{ id: 'q-10', kind: 'prompt', text: 'use the cached one', steer: true }, ...SAMPLE.line],
  };
  const q = liftQueue({ view });
  const rows = rowsOf(q);
  const steer = rows.at(-1);
  assert.deepEqual(texts(steer), ['1', '#msg', 'You', 'use the cached one', 'steer · next round', '×']);
  assert.equal(steer.children.at(-1).attrs['aria-label'], 'Take back this steer');
  await steer.children.at(-1).handlers.click();
  assert.deepEqual(q.sent.at(-1), { type: 'remove', body: { id: 'c-p', itemId: 'q-10' } });
  // The answer waiting: the agent is done, so it is only kept from being sent here.
  const answered = rows.find((r) => texts(r)[3] === 'check stock');
  assert.equal(texts(answered).at(-1), '×');
  assert.equal(answered.children.at(-1).attrs['aria-label'], 'Don\'t send this answer here — it stays in the agent\'s conversation');
  await answered.children.at(-1).handlers.click();
  assert.deepEqual(q.sent.at(-1), { type: 'cancel', body: { id: 'c-p', taskId: 'q-2' } });
  // A task still to do keeps Cancel.
  assert.equal(texts(rows.find((r) => texts(r)[3] === 'compare warranty')).at(-1), 'Cancel');
  // Held by a restart, a steer says so like the rest.
  const held = rowsOf(liftQueue({ view: { ...view, paused: { since: 1, reason: 'restart' } } }));
  assert.equal(texts(held.at(-1))[4], 'held');
  // Sent together: each of them is being handled.
  assert.equal(q.queueTaskState({ id: 'q-2', state: 'answered', status: 'done' }, { sending: { taskId: 'q-0', taskIds: ['q-0', 'q-2'] } }), 'answered · being handled');
  assert.equal(q.queueTaskState({ id: 'q-2', state: 'answered', status: 'done' }, { sending: { taskId: 'q-0' } }), 'answered · waiting for its turn');
});

test('answers sent as one turn name each agent on their line (D478)', () => {
  const wrap = node('div');
  const who = node('div');
  who.className = 'who';
  const label = node('span');
  who.append(label);
  wrap.append(who);
  const opened = [];
  const answeredBy = new Function('document', 'openSession', `${source('answeredBy')}\nreturn answeredBy;`)(document, (id) => opened.push(id));
  answeredBy({ wrap }, { agent: '#a1', sessionId: 'c-a', title: 'A', status: 'done', more: [{ agent: '#a2', sessionId: 'c-b', title: 'B', status: 'failed' }, { agent: '#a3', title: 'no id' }] });
  assert.equal(label.textContent, 'Answers from #a1 ');
  assert.deepEqual(texts(label), ['A', ', #a2 ', 'B', ' · failed']);
  label.children[2].handlers.click();
  assert.deepEqual(opened, ['c-b']);
  const single = node('span');
  const w2 = node('div');
  const who2 = node('div');
  who2.className = 'who';
  who2.append(single);
  w2.append(who2);
  answeredBy({ wrap: w2 }, { agent: '#a1', sessionId: 'c-a', title: 'A' });
  assert.equal(single.textContent, 'Answer from #a1 ');
});

test('what reached a reply is drawn above its words, each once, an answer\'s title opening its conversation (D478)', () => {
  /** A box with direct children, `:scope > .x` lookups and `before`. */
  const box = (cls = '') => {
    const n = node('div');
    n.className = cls;
    n.before = (other) => { const at = n.parent.children.indexOf(n); n.parent.children.splice(at, 0, other); other.parent = n.parent; };
    const append = n.append;
    n.append = (...kids) => { for (const k of kids) if (k && typeof k === 'object') k.parent = n; append(...kids); };
    n.querySelector = (sel) => n.children.find((k) => typeof k === 'object' && k.classList?.contains(sel.replace(':scope > .', ''))) ?? null;
    return n;
  };
  const doc = { createElement: (tag) => box() };
  const opened = [];
  const addArrivals = new Function('document', 'openSession', `${source('oneLine')}\n${source('answerReply')}\n${source('addArrivals')}\nreturn addArrivals;`)(doc, (id) => opened.push(id));
  const wrap = box('turn');
  const bubble = box('bubble');
  wrap.append(bubble);
  addArrivals(wrap, [
    { id: 'q-1', kind: 'steer', text: 'use the cached one', round: 12 },
    { id: 'q-2', kind: 'answer', text: '#a3 ("C") answered the task you queued:\n> check\n\nAll 16 fields declared.', agent: '#a3', title: 'C', sessionId: 'c-c', status: 'done', round: 12 },
  ]);
  addArrivals(wrap, [{ id: 'q-1', kind: 'steer', text: 'use the cached one', round: 12 }]);
  const [strip, after] = wrap.children;
  assert.equal(strip.className, 'arrived-strip');
  assert.equal(after, bubble, 'above the words');
  assert.equal(strip.children.length, 2, 'each once');
  const [steer, answer] = strip.children;
  assert.equal(steer.className, 'arrived arrived-steer');
  assert.deepEqual(steer.children.map((c) => c.textContent), ['You · round 12', 'use the cached one']);
  const head = answer.children[0];
  assert.equal(head.textContent, 'Answer from #a3 ');
  assert.deepEqual(texts(head), ['C', ' · round 12']);
  assert.equal(answer.children[1].textContent, 'All 16 fields declared.');
  head.children[0].handlers.click();
  assert.deepEqual(opened, ['c-c']);
});

test('an agent\'s note is #msg from the agent, never You: its state, ×, the heading, the reply and the turn it came in (D487)', async () => {
  const note = (extra = {}) => ({ id: 'q-20', kind: 'note', text: 'the cache is the cause', agent: '#a2', childId: 'c-b', title: 'B', taskId: 'q-3', ...extra });
  const q = liftQueue({ view: { ...SAMPLE, line: [...SAMPLE.line, note({ waits: true })] } });
  const rows = rowsOf(q);
  const row = rows.find((r) => texts(r)[3] === 'the cache is the cause');
  assert.deepEqual(texts(row).slice(1), ['#msg', '#a2', 'the cache is the cause', 'note · next round or with its answer', '×']);
  assert.ok(row.className.includes('queue-note'));
  assert.equal(row.dataset.tip, '#a2 (“B”) · the cache is the cause · note · next round or with its answer');
  assert.equal(row.children.at(-1).attrs['aria-label'], 'Don\'t send this note here; the agent goes on with its task');
  assert.match(q.host.children[0].children[0].textContent, /^Queue · 2 messages · /, 'a note is a message');
  await row.children.at(-1).handlers.click();
  assert.deepEqual(q.sent.at(-1), { type: 'remove', body: { id: 'c-p', itemId: 'q-20' } });
  // Its task answered: it goes next, or waits its place; held after a restart; no name, Agent.
  assert.equal(q.queueEntryState(note(), true, {}), 'note · sent next');
  assert.equal(q.queueEntryState(note(), false, {}), 'note · waiting');
  assert.equal(q.queueEntryState(note({ waits: true }), false, { paused: { since: 1 } }), 'note · held');
  const nameless = rowsOf(liftQueue({ view: { line: [note({ agent: null })], tasks: [] } }))[0];
  assert.equal(texts(nameless)[2], 'Agent');

  // In the reply it reached: from the agent, its words whole, its conversation a click away.
  const box = (cls = '') => {
    const n = node('div');
    n.className = cls;
    n.before = (other) => { const at = n.parent.children.indexOf(n); n.parent.children.splice(at, 0, other); other.parent = n.parent; };
    const append = n.append;
    n.append = (...kids) => { for (const k of kids) if (k && typeof k === 'object') k.parent = n; append(...kids); };
    n.querySelector = (sel) => n.children.find((k) => typeof k === 'object' && k.classList?.contains(sel.replace(':scope > .', ''))) ?? null;
    return n;
  };
  const opened = [];
  const addArrivals = new Function('document', 'openSession', `${source('oneLine')}\n${source('answerReply')}\n${source('addArrivals')}\nreturn addArrivals;`)({ createElement: () => box() }, (id) => opened.push(id));
  const wrap = box('turn');
  wrap.append(box('bubble'));
  addArrivals(wrap, [{ id: 'q-20', kind: 'note', text: 'line one\nline two', agent: '#a2', title: 'B', sessionId: 'c-b', round: 4 }]);
  const [line] = wrap.children[0].children;
  assert.equal(line.className, 'arrived arrived-note');
  assert.equal(line.children[0].textContent, 'Note from #a2 ');
  assert.deepEqual(texts(line.children[0]), ['B', ' · round 4']);
  assert.equal(line.children[0].children[0].title, 'Open the conversation that sent it');
  assert.equal(line.children[1].textContent, 'line one\nline two', 'whole, as it was written');
  line.children[0].children[0].handlers.click();
  assert.deepEqual(opened, ['c-b']);
  const css = readFileSync(new URL('../../extension/sidepanel/panel.css', import.meta.url), 'utf8');
  assert.match(css, /\.arrived-note \{ border-left-color: var\(--ok\); \}/);

  // The turn it went in: notes alone, or answers with notes.
  const answeredBy = new Function('document', 'openSession', `${source('answeredBy')}\nreturn answeredBy;`)(document, () => {});
  const label = (answer) => {
    const w = node('div');
    const who = node('div');
    who.className = 'who';
    const span = node('span');
    who.append(span);
    w.append(who);
    answeredBy({ wrap: w }, answer);
    return [span.textContent, ...texts(span)].join('|');
  };
  assert.equal(label({ agent: '#a2', sessionId: 'c-b', title: 'B', notes: 2, kind: 'notes' }), 'Notes from #a2 |B');
  assert.equal(label({ agent: '#a2', sessionId: 'c-b', title: 'B', notes: 1, kind: 'notes' }), 'Note from #a2 |B');
  assert.equal(label({ agent: '#a2', sessionId: 'c-b', title: 'B', notes: 1 }), 'Answer from #a2 |B| · a note sent while working');
  assert.equal(label({ agent: '#a2', sessionId: 'c-b', title: 'B', notes: 3, more: [{ agent: '#a1', sessionId: 'c-a', title: 'A' }] }), 'Answers from #a2 |B|, #a1 |A| · 3 notes sent while working');
});

test('Steer beside Queue while a turn runs; the reply keeps what reached it, live, saved, reopened and picked up (D478)', () => {
  assert.match(panelHtml, /<button id="stop"[^>]*>Stop<\/button>\s*<button id="steerSend" type="button" class="secondary" hidden[^>]*>Steer<\/button>\s*<button id="queueSend"/);
  assert.match(panelJs, /if \(el\('steerSend'\)\) el\('steerSend'\)\.hidden = !busy;/);
  assert.match(panelJs, /el\('steerSend'\)\?\.addEventListener\('click', \(\) => \{\s*const text = input\.value\.trim\(\);\s*if \(!text \|\| !\(port \|\| turnInFlight\)\) return;\s*queueMessage\(text, \{ steer: true \}\);/);
  assert.match(source('queueMessage'), /send\(MSG\.QUEUE_ADD, \{ id, text: queued\.text, \.\.\.\(steer \? \{ steer: true \} : \{\}\) \}\)/);
  // Enter still queues.
  assert.match(panelJs, /if \(port \|\| turnInFlight\) \{\s*queueMessage\(text\);\s*return;\s*\}/);
  assert.match(panelJs, /case 'arrived': \{\s*const \{ type: _t, \.\.\.entry \} = event;\s*if \(entry\.id && turnArrived\.some\(\(x\) => x\.id === entry\.id\)\) break;\s*turnArrived\.push\(entry\);\s*addArrivals\(target\(\)\.wrap, \[entry\]\);/);
  assert.match(panelJs, /\.\.\.\(turnArrived\.length \? \{ arrived: turnArrived\.map\(\(a\) => \(\{ \.\.\.a \}\)\) \} : \{\}\),/, 'saved with the reply');
  assert.match(panelJs, /\.\.\.\(m\.role === 'assistant' && Array\.isArray\(m\.arrived\) && m\.arrived\.length \? \{ arrived: m\.arrived \} : \{\}\),/, 'kept on load');
  assert.match(panelJs, /drawRuns\(t, m\.tools \?\? \[\]\);\n\s*if \(m\.role === 'assistant' && Array\.isArray\(m\.arrived\)\) addArrivals\(t\.wrap, m\.arrived\);/, 'drawn on reopen');
  assert.match(panelJs, /for \(const a of Array\.isArray\(snap\.arrived\) \? snap\.arrived : \[\]\) \{/, 'picked up mid-turn');
  const client = readFileSync(new URL('../../extension/lib/agent-client.js', import.meta.url), 'utf8');
  assert.match(client, /body: \{ text, \.\.\.\(steer \? \{ steer: true \} : \{\}\) \}/);
  const handlers = readFileSync(new URL('../../extension/lib/worker-handlers.js', import.meta.url), 'utf8');
  assert.match(handlers, /\[MSG\.QUEUE_ADD\]: \(\{ id, text, steer \}\) => agent\.queuePrompt\(id, text, steer === true\),/);
});

test('paused by Stop, the queue says so, and Resume says what it will start (D570)', async () => {
  const q = liftQueue({ view: { ...SAMPLE, paused: { since: 1, reason: 'stopped' } }, next: { line: [], tasks: [] } });
  const [head] = q.host.children;
  assert.deepEqual(texts(head), ['Queue · paused: you pressed Stop', 'Resume', 'Refresh', 'Cancel all']);
  assert.match(head.children[1].getAttribute('aria-label'), /Start the agent tasks still waiting/);
  await head.children[1].handlers.click();
  assert.deepEqual(q.sent.at(-1), { type: 'resume', body: { id: 'c-p' } });
});
