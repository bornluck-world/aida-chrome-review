import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { WebSocket } from 'ws';

import { startTestAgent, EXT_ORIGIN } from './helpers.js';
import { ProviderError } from '../src/providers/base.js';
import { claim, unclaim } from '../src/chat/delegate.js';
import { busyReason } from '../src/routes/chat.js';

/**
 * One turn at a time in a conversation, for panels too (D310). The scheduler,
 * the API and subagent calls already waited or said busy; a panel's send
 * started a second turn beside the first. Now both of a panel's ways in
 * refuse it, and the panel takes its question back and picks up the turn
 * that is running.
 */

async function pair(agent) {
  const res = await agent.fetch('/pair', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: EXT_ORIGIN },
    body: JSON.stringify({ code: agent.code }),
  });
  assert.equal(res.status, 200);
}

/** A provider whose turns wait until released, so a conversation can be held busy. */
function heldProvider() {
  let release;
  const gate = new Promise((r) => { release = r; });
  return {
    release: () => release(),
    name: 'stub',
    type: 'stub',
    model: 'stub-1',
    async *stream() {
      yield { type: 'text', text: 'working' };
      await gate;
      yield { type: 'done', stopReason: 'end_turn' };
    },
    async test() { return { ok: true }; },
  };
}

function withProvider(agent, provider) {
  agent.ctx.providers = {
    size: 1,
    default: provider,
    resolve: (name) => {
      if (name && name !== provider.name) throw new ProviderError('unknown_provider', `No provider named "${name}".`);
      return provider;
    },
    list: () => [{ name: provider.name, type: provider.type, model: provider.model, ok: true, isDefault: true }],
  };
}

async function open(agent) {
  const ws = new WebSocket(agent.wsUrl, [`aida.bearer.${agent.token}`], { origin: EXT_ORIGIN });
  const frames = [];
  ws.on('message', (raw) => frames.push(JSON.parse(String(raw))));
  await new Promise((resolve, reject) => { ws.on('open', resolve); ws.on('error', reject); });
  const until = (match, ms = 3_000) => new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = setInterval(() => {
      const hit = frames.find(match);
      if (hit) { clearInterval(tick); resolve(hit); } else if (Date.now() - started > ms) {
        clearInterval(tick);
        reject(new Error(`waited ${ms}ms; saw ${JSON.stringify(frames.map((f) => f.type))}`));
      }
    }, 5);
  });
  return { ws, frames, until, send: (f) => ws.send(JSON.stringify(f)), close: () => ws.close() };
}

const ask = (sessionId, content, id) => ({
  sessionId,
  messages: [{ role: 'user', content }],
  question: { id, content },
});

test('a second send into a busy conversation is refused on the socket and over HTTP, and nothing is written', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  await pair(agent);
  const provider = heldProvider();
  withProvider(agent, provider);
  t.after(() => provider.release());
  const { id } = agent.ctx.sessions.create({ title: 'shared' });

  const pc = await open(agent);
  t.after(() => pc.close());
  pc.send({ type: 'start', sub: 1, ...ask(id, 'first', 'm-1') });
  await pc.until((f) => f.sub === 1 && f.type === 'text');

  const phone = await open(agent);
  t.after(() => phone.close());
  phone.send({ type: 'start', sub: 2, ...ask(id, 'second', 'm-2') });
  const refused = await phone.until((f) => f.sub === 2 && f.type === 'error');
  assert.equal(refused.code, 'busy');
  assert.match(refused.message, /already running a turn/);

  const http = await agent.fetch('/chat', {
    method: 'POST',
    headers: { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json', origin: EXT_ORIGIN },
    body: JSON.stringify(ask(id, 'third', 'm-3')),
  });
  assert.equal(http.status, 409);
  assert.deepEqual(Object.keys(await http.json()).sort(), ['detail', 'error']);

  const asked = agent.ctx.sessions.get(id).messages.filter((m) => m.role === 'user').map((m) => m.content);
  assert.deepEqual(asked, ['first'], 'the refused questions were never written');

  provider.release();
  await pc.until((f) => f.sub === 1 && f.type === 'closed');
  // Free again: the next one goes.
  phone.send({ type: 'start', sub: 3, ...ask(id, 'now', 'm-4') });
  await phone.until((f) => f.sub === 3 && f.type === 'start');
});

test('busy means a turn running or parked, a compaction, or a claim; another conversation or none is never busy', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const a = agent.ctx.sessions.create({ title: 'a' }).id;
  const b = agent.ctx.sessions.create({ title: 'b' }).id;
  assert.equal(busyReason(agent.ctx, a), null);
  claim(agent.ctx, a);
  assert.match(busyReason(agent.ctx, a), /already running a turn/, 'a scheduled task or an API call holding it');
  assert.equal(busyReason(agent.ctx, b), null);
  unclaim(agent.ctx, a);
  const turn = agent.ctx.turns.create({ sessionId: a, provider: 'p', model: 'm' });
  assert.match(busyReason(agent.ctx, a), /already running/);
  agent.ctx.turns.finish(turn, agent.ctx.turns.STATE.DONE);
  assert.equal(busyReason(agent.ctx, a), null);
  agent.ctx.compactions.busy = (id) => id === a;
  assert.match(busyReason(agent.ctx, a), /compacted/);
  assert.equal(busyReason(agent.ctx, null), null, 'a turn with no conversation');
  assert.equal(busyReason(agent.ctx, 'c-zzzz-zzzz'), null, 'one the agent does not have reports that itself');
});

test('the panel: a refused question is taken back, its words and pictures restored, and the running turn picked up', () => {
  const js = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  assert.match(js, /pendingAsk = \{ id: messages\.at\(-1\)\.id, wrap: drawn\.wrap, text, images: \[\] \};/);
  assert.match(js, /pendingAsk\.images = attachedTabsContext\.filter\(\(item\) => item\.image\);/);
  assert.match(js, /case 'start':\n[^]{0,200}?pendingAsk = null;/, 'taken once the agent starts it');
  const busy = js.slice(js.indexOf("if ((event.code ?? event.error) === 'busy' && !answer) {"));
  assert.ok(busy.length > 0);
  const block = busy.slice(0, busy.indexOf('break;'));
  for (const step of ['own.messages.pop();', 'taken.wrap.remove();', 'input.value = taken.text;', 'attachedTabsContext = [...attachedTabsContext, ...taken.images];', 'notice(', 'finish();', 'reattachLiveTurn();']) {
    assert.ok(block.includes(step), step);
  }
  const client = readFileSync(new URL('../../extension/lib/agent-client.js', import.meta.url), 'utf8');
  assert.match(client, /throw new AgentError\(data\?\.error \?\? `http_\$\{res\.status\}`, res\.status, typeof data\?\.detail === 'string' \? data\.detail : null\);/, 'the reason travels over HTTP too');
});

test('the panel is told: the dots move on activity, and the fallback poll picks up a running turn', async () => {
  const js = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  assert.match(js, /if \(event\.change === 'turn'\) refreshTurnDotsSoon\(\);/);
  assert.match(js, /syncOpenSession\(\);\n[^\n]*\n  pollOpenTurn\(\)\.catch\(\(\) => \{\}\);/);
  const at = js.indexOf('async function pollOpenTurn(');
  const poll = js.slice(at, js.indexOf('\n}\n', at) + 2);
  const run = async ({ port = null, turns = {}, sessionId = 'c-1' }) => {
    const calls = [];
    const liveTurns = new Map();
    const fn = new Function('state', 'calls', 'liveTurns', `
      const port = state.port;
      const session = state.sessionId ? { id: state.sessionId } : null;
      const refreshLiveTurns = async () => { calls.push('read'); for (const [k, v] of Object.entries(state.turns)) liveTurns.set(k, v); };
      const renderSessionPicker = () => calls.push('dots');
      const attachLiveTurn = () => calls.push('attach');
      ${poll}
      return pollOpenTurn;
    `)({ port, turns, sessionId }, calls, liveTurns);
    await fn();
    return calls;
  };
  assert.deepEqual(await run({ turns: { 'c-1': { id: 'n-1', working: true } } }), ['read', 'dots', 'attach']);
  assert.deepEqual(await run({ turns: { 'c-1': { id: 'n-1', working: false } } }), ['read', 'dots'], 'a finished one is not attached every poll');
  assert.deepEqual(await run({ turns: { 'c-2': { id: 'n-2', working: true } } }), ['read', 'dots'], 'another conversation: its dot only');
  assert.deepEqual(await run({ port: {}, turns: { 'c-1': { id: 'n-1', working: true } } }), [], 'drawing one already: its own stream says');
});
