import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { startTestAgent } from './helpers.js';
import { ProviderError } from '../src/providers/base.js';
import { wireMessages } from '../src/chat/wire.js';

/**
 * Overview's Apply (D469): what waits for the next compaction — the rung the
 * run holds, runs collapsed since, edits told as updates — put into effect on
 * the next message without compacting, at the cost of one fresh cache write.
 */

const auth = (agent) => ({ authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' });

/** A model that answers in one round and keeps what each call carried and at which rung. */
function recorder() {
  const calls = [];
  return {
    calls,
    name: 'p',
    type: 'stub',
    model: 'p-1',
    supportsTools: true,
    async *stream({ messages, system, tools, effort }) {
      calls.push(JSON.parse(JSON.stringify({ system, tools: tools ?? [], messages, effort: effort ?? null })));
      yield { type: 'text', text: `answer ${calls.length}` };
      yield { type: 'done', stopReason: 'end_turn' };
    },
    async test() { return { ok: true }; },
  };
}

async function setup(t) {
  const agent = await startTestAgent({ skills: {} });
  t.after(() => agent.close());
  const model = recorder();
  agent.ctx.providers = {
    size: 1,
    default: model,
    resolve: (name) => {
      if (name && name !== model.name) throw new ProviderError('unknown_provider', `No provider named "${name}".`);
      return model;
    },
    list: () => [{ name: model.name, type: model.type, model: model.model, ok: true, isDefault: true }],
  };
  const s = agent.ctx.sessions.create({ title: 'Apply' });
  agent.ctx.sessions.update(s.id, { provider: 'p', model: 'p-1' });
  let n = 0;
  const ask = async ({ effort = 'low', system = 'You help.' } = {}) => {
    n += 1;
    const session = agent.ctx.sessions.get(s.id);
    const question = { id: `m-q${n}`, role: 'user', content: `q${n}` };
    const res = await agent.fetch('/chat', {
      method: 'POST',
      headers: auth(agent),
      body: JSON.stringify({
        sessionId: s.id, messageId: `m-r${n}`, effort, system,
        question: { id: question.id, content: question.content },
        messages: wireMessages({ ...session, messages: [...session.messages, question] }),
      }),
    });
    const raw = await res.text();
    assert.equal(res.status, 200, raw);
    await agent.ctx.sessions.flush(s.id);
  };
  const apply = async () => {
    const res = await agent.fetch(`/sessions/${s.id}/apply`, { method: 'POST', headers: auth(agent), body: '{}' });
    return { status: res.status, body: await res.json() };
  };
  const read = async () => (await agent.fetch(`/sessions/${s.id}`, { headers: auth(agent) })).json();
  return { agent, model, id: s.id, ask, apply, read };
}

test('Apply ends the run: the next message is composed fresh, on the rung then chosen, with the edits in its system text', async (t) => {
  const { agent, model, id, ask, apply, read } = await setup(t);
  await ask({ effort: 'low', system: 'You help.' });
  // An edited instruction and another rung: told as an update, the rung held.
  await ask({ effort: 'high', system: 'You help, briefly.' });
  assert.deepEqual(model.calls.map((c) => c.effort), ['low', 'low']);
  assert.doesNotMatch(model.calls[1].system, /briefly/, 'the head is held');
  assert.match(JSON.stringify(model.calls[1].messages), /\[update\][\s\S]*briefly/, 'told as an update');
  assert.equal((await read()).cacheRun.effort, 'low');

  const applied = await apply();
  assert.equal(applied.status, 200, JSON.stringify(applied.body));
  assert.ok(Number.isFinite(applied.body.applied.at));
  const stored = agent.ctx.sessions.get(id);
  assert.equal(stored.head, null);
  assert.equal((await read()).cacheRun, undefined, 'no run is held, so the panel frees the rung');
  // The preview says the next message starts a new run.
  const preview = await (await agent.fetch('/chat/preview', { method: 'POST', headers: auth(agent), body: JSON.stringify({ provider: 'p', sessionId: id, system: 'You help, briefly.' }) })).json();
  assert.equal(preview.headReset, true);
  assert.equal(preview.update, null);

  await ask({ effort: 'high', system: 'You help, briefly.' });
  const third = model.calls[2];
  assert.equal(third.effort, 'high', 'on the rung chosen now');
  assert.match(third.system, /briefly/, 'the edit is in the system text now');
  const lines = third.messages;
  assert.doesNotMatch(JSON.stringify(lines.at(-1)), /\[update\]/, 'nothing to tell the new head');
  // And the run after it holds again.
  await ask({ effort: 'low', system: 'You help, briefly.' });
  assert.equal(model.calls[3].effort, 'high');
});

test('Apply describes the runs collapsed so far on the wire; one collapsed after it waits again', () => {
  const reply = { id: 'm-2', role: 'assistant', content: 'built', tools: [{ id: 'r1', jobId: 'j1', command: 'npm run build', status: 'Exit 0', output: 'lots of output', compactId: 'g-run' }] };
  const lines = [{ id: 'm-1', role: 'user', content: 'build it' }, reply, { id: 'm-3', role: 'user', content: 'ok?' }];
  const described = { id: 'g-run', kind: 'run', summary: 'Built fine.', runs: ['r1'] };
  assert.match(JSON.stringify(wireMessages({ messages: lines, compactions: [described] })), /lots of output/);
  const after = wireMessages({ messages: lines, compactions: [described], applied: { at: 1, through: 'g-run' } });
  assert.match(JSON.stringify(after), /Built fine/);
  assert.doesNotMatch(JSON.stringify(after), /lots of output/);
  // A run collapsed after the Apply goes as first sent until the next one.
  const later = { id: 'g-run2', kind: 'run', summary: 'Tested fine.', runs: ['r2'] };
  const more = [...lines, { id: 'm-4', role: 'assistant', content: 'tested', tools: [{ id: 'r2', jobId: 'j2', command: 'npm test', status: 'Exit 0', output: 'test output', compactId: 'g-run2' }] }];
  const both = JSON.stringify(wireMessages({ messages: more, compactions: [described, later], applied: { at: 1, through: 'g-run' } }));
  assert.match(both, /Built fine/);
  assert.match(both, /test output/);
});

test('Apply is the agent\'s: a save cannot set it, and it waits for a running turn or compaction', async (t) => {
  const { agent, id, ask, apply } = await setup(t);
  await ask();
  const patched = await agent.fetch(`/sessions/${id}`, { method: 'PATCH', headers: auth(agent), body: JSON.stringify({ applied: { at: 1, through: null } }) });
  assert.equal(patched.status, 400);
  assert.match((await patched.json()).detail, /applied is the agent's own/);
  // While it is being compacted.
  const held = agent.ctx.compactions.start('c-x', { sessionId: id, control: new AbortController() });
  const busy = await apply();
  assert.equal(busy.status, 409);
  assert.equal(busy.body.error, 'compacting');
  agent.ctx.compactions.done(held);
  assert.ok(agent.ctx.sessions.get(id).head, 'the head is still there');
  // A panel's save of the transcript keeps it.
  assert.equal((await apply()).status, 200);
  const session = agent.ctx.sessions.get(id);
  agent.ctx.sessions.update(id, { messages: session.messages, compactions: session.compactions ?? [] });
  assert.ok(agent.ctx.sessions.get(id).applied, 'kept across a save');
  // Unknown conversation.
  const unknown = await agent.fetch('/sessions/s-nope/apply', { method: 'POST', headers: auth(agent), body: '{}' });
  assert.ok([400, 404].includes(unknown.status));
});

test('Overview lists what waits and offers Apply; the rung and the reset line name it', () => {
  const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  const html = readFileSync(new URL('../../extension/sidepanel/index.html', import.meta.url), 'utf8');
  assert.match(html, /id="sentWaiting" hidden/);
  assert.match(html, /id="sentApply"[\s\S]{0,300}>Apply · resets the cache<\/button>/);
  assert.match(panelJs, /function waitingChanges\(\)/);
  // The held ticks and rung as the preview says them (D471).
  assert.match(panelJs, /if \(lastPreview\?\.sessionId === session\.id && Array\.isArray\(lastPreview\.held\)\) items\.push\(\.\.\.lastPreview\.held\);/);
  assert.match(panelJs, /told as an update, in the system prompt from Apply: /);
  assert.match(panelJs, /const res = await send\(MSG\.SESSION_APPLY, \{ id \}\);/);
  assert.match(panelJs, /el\('sentApply'\)\?\.addEventListener\('click', applyWaiting\);/);
  assert.match(panelJs, /is held until you press Apply in Overview \(or the next compaction\); messages go at \$\{run\.effort\} until then/);
  assert.match(panelJs, /applied = typeof session === 'undefined' \? null : session\?\.applied \?\? null \} = \{\}\) \{/);
  const messages = readFileSync(new URL('../../extension/lib/messages.js', import.meta.url), 'utf8');
  assert.match(messages, /SESSION_APPLY: 'aida\/sessionApply',/);
  const handlers = readFileSync(new URL('../../extension/lib/worker-handlers.js', import.meta.url), 'utf8');
  assert.match(handlers, /\[MSG\.SESSION_APPLY\]: \(\{ id \}\) => agent\.applySession\(id\),/);
  const client = readFileSync(new URL('../../extension/lib/agent-client.js', import.meta.url), 'utf8');
  assert.match(client, /request\(`\/sessions\/\$\{encodeURIComponent\(id\)\}\/apply`, \{ method: 'POST', body: \{\} \}\)/);
});

test('a tick unticked in a run is held, not a reset; ticked back it is not held (D469, D471)', async (t) => {
  const { agent, id, ask } = await setup(t);
  const patch = (body) => agent.fetch(`/sessions/${id}`, { method: 'PATCH', headers: auth(agent), body: JSON.stringify(body) });
  // "Let the model manage tasks" on, then a run.
  assert.equal((await patch({ autoTasks: true })).status, 200);
  await ask();
  const preview = async () => (await agent.fetch('/chat/preview', { method: 'POST', headers: auth(agent), body: JSON.stringify({ provider: 'p', sessionId: id, system: 'You help.' }) })).json();
  const first = await preview();
  assert.equal(first.headReset, false);
  assert.deepEqual(first.resets, []);
  assert.ok(first.cacheRun);
  assert.ok(first.tools.includes('schedule_task'));
  // Unticked: held, named by the tools it takes away, the run going on.
  assert.equal((await patch({ autoTasks: false })).status, 200);
  const unticked = await preview();
  assert.equal(unticked.headReset, false);
  assert.deepEqual(unticked.resets, []);
  assert.equal(unticked.held.length, 1);
  assert.match(unticked.held[0], /^tools off: .*schedule_task/);
  assert.equal(unticked.cacheRun.since, first.cacheRun.since);
  // Ticked back: nothing held.
  assert.equal((await patch({ autoTasks: true })).status, 200);
  const back = await preview();
  assert.equal(back.headReset, false);
  assert.deepEqual(back.held, []);
  assert.equal(agent.ctx.sessions.get(id).pending, undefined);
});

test('the reasons, in words: model, tools, skills, agents, compaction, and no head', async () => {
  const { resetReasons } = await import('../src/chat/head.js');
  const key = (over = {}) => JSON.stringify({ provider: 'p', model: 'p-1', tools: ['a', 'b'], skills: ['s1'], agents: ['x'], compacted: [0, null], ...over });
  assert.deepEqual(resetReasons({ key: key() }, key({ model: 'p-2' })), ['model: p/p-1 → p/p-2']);
  assert.deepEqual(resetReasons({ key: key() }, key({ tools: ['b', 'c'] })), ['tools off: a', 'tools on: c']);
  assert.deepEqual(resetReasons({ key: key() }, key({ skills: [] })), ['skills off: s1']);
  assert.deepEqual(resetReasons({ key: key() }, key({ agents: [] }), { title: () => 'Helper' }), ['agents removed or switched off: Helper']);
  assert.deepEqual(resetReasons({ key: key() }, key({ compacted: [1, 'k-1'] })), ['compacted']);
  assert.deepEqual(resetReasons(null, key(), { applied: { at: 1 } }), ['Apply was pressed']);
  assert.deepEqual(resetReasons(null, key()), ['nothing has been sent in this cache run yet']);
});

test('the panel asks the preview after a tick is saved, follows its run, and shows what resets the cache', () => {
  const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  // Saved first, then asked: before, the preview read the tools not yet saved.
  assert.match(panelJs, /const res = await send\(MSG\.SESSION_PATCH, \{ id: session\.id, tools: picked \}\);\n(?:\s+\/\/.*\n)?\s+if \(res\.ok\) session = \{ \.\.\.withoutHeld\(session\), \.\.\.res\.data \};\n\s+renderTools\(\);\n\s+renderHeldNotes\(\);\n(?:\s+\/\/.*\n)?\s+afterTick\(\);/);
  assert.match(panelJs, /const res = await send\(MSG\.SESSION_PATCH, \{ id: session\.id, skills: picked \}\);\n(?:\s+\/\/.*\n)?\s+if \(res\.ok\) session = \{ \.\.\.withoutHeld\(session\), \.\.\.res\.data \};\n\s+renderSkills\(\);\n\s+renderHeldNotes\(\);\n(?:\s+\/\/.*\n)?\s+afterTick\(\);/);
  assert.doesNotMatch(panelJs, /renderTools\(\);\n\s+if \(overviewOpen\(\)\) refreshSentBody\(\);/);
  // The run from the preview, not from a save's answer.
  assert.match(panelJs, /previewRun = \{ id: session\.id, run: lastPreview\.cacheRun \?\? null \};/);
  assert.match(panelJs, /if \(previewRun\.id === session\.id\) return previewRun\.run;/);
  assert.match(panelJs, /  const run = heldRun\(\);\n  if \(!session\?\.id \|\| !run\) return null;/);
  // What resets it, by name, with no Apply.
  assert.match(panelJs, /`the next message resets the cache:\\n\$\{resets\.map\(\(x\) => `  · \$\{x\}`\)\.join\('\\n'\)\}`/);
  assert.match(panelJs, /if \(apply\) apply\.hidden = true;/);
  // A turn's end asks again.
  assert.match(panelJs, /if \(!busy && previewRun\.id\) \{\n\s+previewRun = \{ id: null, run: null \};\n\s+afterTick\(\);/);
});

test('Overview has a Refresh: the conversation read again, the preview asked fresh (D470)', () => {
  const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  const html = readFileSync(new URL('../../extension/sidepanel/index.html', import.meta.url), 'utf8');
  assert.match(html, /<span>Sent to the model<\/span>[\s\S]{0,200}id="sentRefresh"[\s\S]{0,200}>Refresh<\/button>/);
  assert.match(panelJs, /el\('sentRefresh'\)\?\.addEventListener\('click', refreshOverview\);/);
  // Its agents too (D545): Overview's Agents is drawn from them, and one
  // attached elsewhere did not show after Refresh (seen in a headless Chrome).
  assert.match(panelJs, /const \{ cacheRun, applied, agents \} = res\.data \?\? \{\};/);
  assert.match(panelJs, /paintNowLines\(el\('overviewAgents'\), overviewAgentLines\(session\?\.agents, sessionList\)\);/);
  assert.match(panelJs, /async function refreshOverview\(\) \{[\s\S]*?send\(MSG\.SESSION_GET, \{ id \}\)[\s\S]*?session = \{ \.\.\.rest, \.\.\.\(cacheRun \? \{ cacheRun \} : \{\}\), applied: applied \?\? null, \.\.\.\(Array\.isArray\(agents\) \? \{ agents \} : \{\}\) \};[\s\S]*?previewRun = \{ id: null, run: null \};[\s\S]*?await refreshSentBody\(\);/);
  assert.match(panelJs, /button\.textContent = 'Refreshing…';/);
});
