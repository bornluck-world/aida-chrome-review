import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { startTestAgent } from './helpers.js';
import { ProviderError } from '../src/providers/base.js';
import { wireMessages } from '../src/chat/wire.js';
import { holdSettings, withPending, pendingPatch } from '../src/sessions/store.js';

/**
 * Settings held until Apply (D471): while a conversation has a cache run, a
 * tick (Tools, Skills, the house-tool boxes, agents) is saved as pending and
 * the turns keep the applied settings, so the cache holds. The model is told
 * of it in an `[update]` at once. Apply, a compaction or another model brings
 * it into effect; Discard cancels it.
 */

const auth = (agent) => ({ authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' });

/** A model that keeps what each call carried, and calls the tools it is told to through the turn. */
function recorder() {
  const calls = [];
  const plan = { call: null, results: [] };
  return {
    calls,
    plan,
    name: 'p',
    type: 'stub',
    model: 'p-1',
    supportsTools: true,
    async *stream({ messages, system, tools, effort, executeTool }) {
      calls.push(JSON.parse(JSON.stringify({ system, tools: (tools ?? []).map((t) => t.name), messages, effort: effort ?? null })));
      if (plan.call && executeTool) {
        const ran = await executeTool(plan.call);
        plan.results.push(JSON.parse(ran.content));
        plan.call = null;
      }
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
  const s = agent.ctx.sessions.create({ title: 'Hold' });
  agent.ctx.sessions.update(s.id, { provider: 'p', model: 'p-1' });
  let n = 0;
  const ask = async ({ effort = 'low' } = {}) => {
    n += 1;
    const session = agent.ctx.sessions.get(s.id);
    const question = { id: `m-q${n}`, role: 'user', content: `q${n}`, at: Date.now() };
    const res = await agent.fetch('/chat', {
      method: 'POST',
      headers: auth(agent),
      body: JSON.stringify({
        sessionId: s.id, messageId: `m-r${n}`, effort, system: 'You help.',
        question: { id: question.id, content: question.content, at: question.at },
        messages: wireMessages({ ...session, messages: [...session.messages, question] }),
      }),
    });
    const raw = await res.text();
    assert.equal(res.status, 200, raw);
    await agent.ctx.sessions.flush(s.id);
    return model.calls.at(-1);
  };
  const patch = async (body) => {
    const res = await agent.fetch(`/sessions/${s.id}`, { method: 'PATCH', headers: auth(agent), body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  const post = async (path) => {
    const res = await agent.fetch(`/sessions/${s.id}/${path}`, { method: 'POST', headers: auth(agent), body: '{}' });
    return { status: res.status, body: await res.json() };
  };
  const preview = async (effort = 'low') => (await agent.fetch('/chat/preview', {
    method: 'POST', headers: auth(agent), body: JSON.stringify({ provider: 'p', sessionId: s.id, system: 'You help.', effort }),
  })).json();
  const stored = () => agent.ctx.sessions.get(s.id);
  return { agent, model, id: s.id, ask, patch, post, preview, stored };
}

const lastUser = (call) => JSON.stringify(call.messages.at(-1));

test('an untick in a run is held: the cache holds, the model is told, and the tool still runs', async (t) => {
  const { model, ask, patch, preview, stored } = await setup(t);
  assert.equal((await patch({ autoTasks: true })).status, 200, 'no run yet: applied at once');
  assert.equal(stored().autoTasks, true);
  assert.equal(stored().pending, undefined);
  const first = await ask();
  assert.ok(first.tools.includes('schedule_task'));

  // Unticked while the run goes on: held, and said so to every panel.
  const saved = await patch({ autoTasks: false });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.autoTasks, true, 'applied as it was');
  assert.deepEqual(saved.body.pending, { autoTasks: false });
  const shown = await preview();
  assert.equal(shown.headReset, false);
  assert.match(shown.held[0], /^tools off: .*schedule_task/);

  // The next message: the same tools and system, the notice in front of it.
  model.plan.call = { id: 'c1', name: 'list_tasks', input: {} };
  const second = await ask();
  assert.deepEqual(second.tools, first.tools, 'the tool list is the cached one');
  assert.equal(second.system, first.system);
  assert.match(lastUser(second), /Pending — settings the user changed[\s\S]*turned off, which still work until then: [^.]*schedule_task/);
  assert.equal(model.plan.results.length, 1, 'the call was made');
  assert.notEqual(model.plan.results[0].status, 'refused', 'a held untick still runs');
  // Told once: the message after carries no second notice.
  const third = await ask();
  assert.doesNotMatch(lastUser(third), /Pending —/);

  // Ticked back: the model is told it is not coming.
  await patch({ autoTasks: true });
  assert.equal(stored().pending, undefined);
  const fourth = await ask();
  assert.match(lastUser(fourth), /cancelled the settings changes they had not applied/);
});

test('Apply brings the held ticks in: a fresh head without the tool, and no old updates sent', async (t) => {
  const { ask, patch, post, stored } = await setup(t);
  await patch({ autoTasks: true });
  const first = await ask();
  await patch({ autoTasks: false });
  const second = await ask();
  assert.match(lastUser(second), /Pending —/);
  const applied = await post('apply');
  assert.equal(applied.status, 200);
  assert.equal(applied.body.session.autoTasks, false);
  assert.equal(applied.body.session.pending, undefined);
  assert.equal(stored().autoTasks, false);
  const third = await ask();
  assert.ok(!third.tools.includes('schedule_task'), 'in effect now');
  assert.notDeepEqual(third.tools, first.tools);
  assert.doesNotMatch(JSON.stringify(third.messages), /Pending —|\[update\]/, 'the notes before Apply are not sent again');
});

test('Discard cancels the held ticks; the run goes on with the applied ones', async (t) => {
  const { ask, patch, post, stored, preview } = await setup(t);
  await patch({ autoTasks: true });
  const first = await ask();
  await patch({ autoTasks: false });
  assert.ok(stored().pending);
  const discarded = await post('discard');
  assert.equal(discarded.status, 200);
  assert.equal(discarded.body.session.pending, undefined);
  assert.equal(stored().autoTasks, true);
  assert.equal((await preview()).headReset, false);
  const second = await ask();
  assert.deepEqual(second.tools, first.tools);
});

test('a compaction or another model brings the held ticks in with it', async (t) => {
  const { ask, patch, stored } = await setup(t);
  await patch({ autoTasks: true });
  await ask();
  await patch({ autoTasks: false });
  assert.deepEqual(stored().pending, { autoTasks: false });
  // A panel's compaction, saved with the transcript.
  const covered = stored().messages.map((m) => m.id);
  const compacted = await patch({ compactions: [{ id: 'k-1', covers: covered, summary: 'Earlier.' }] });
  assert.equal(compacted.status, 200);
  assert.equal(stored().autoTasks, false);
  assert.equal(stored().pending, undefined);
  const after = await ask();
  assert.ok(!after.tools.includes('schedule_task'));

  // Another model, the same.
  await patch({ autoTasks: true });
  assert.deepEqual(stored().pending, { autoTasks: true }, 'held again in the new run');
  await patch({ model: 'p-2' });
  assert.equal(stored().autoTasks, true);
  assert.equal(stored().pending, undefined);
});

test('the rung chosen is held until Apply, and Overview says so', async (t) => {
  const { model, ask, preview, post } = await setup(t);
  await ask({ effort: 'low' });
  await ask({ effort: 'high' });
  assert.deepEqual(model.calls.map((c) => c.effort), ['low', 'low']);
  const shown = await preview('high');
  assert.ok(shown.held.includes('effort: low → high'));
  await post('apply');
  await ask({ effort: 'high' });
  assert.equal(model.calls.at(-1).effort, 'high');
});

test('a save cannot write the held ticks itself, and the helpers hold only in a run', () => {
  assert.deepEqual(holdSettings({ id: 'x' }, { tools: ['a'] }), { tools: ['a'] }, 'no run, applied');
  const run = { id: 'x', head: { key: 'k' }, autoTasks: true, tools: null };
  assert.deepEqual(holdSettings(run, { autoTasks: false, title: 'T' }), { title: 'T', pending: { autoTasks: false } });
  assert.deepEqual(holdSettings({ ...run, pending: { autoTasks: false } }, { autoTasks: true }), { pending: null }, 'back to applied');
  assert.deepEqual(holdSettings(run, { autoMemory: true }), { pending: null }, 'memory is on when never set');
  const held = { ...run, pending: { tools: ['b'] } };
  assert.deepEqual(withPending(held).tools, ['b']);
  assert.deepEqual(pendingPatch(held), { pending: null, tools: ['b'] });
});

test('PATCH refuses a pending of its own', async (t) => {
  const { patch } = await setup(t);
  const res = await patch({ pending: { tools: [] } });
  assert.equal(res.status, 400);
  assert.match(res.body.detail, /pending is the agent's own/);
});

test('the tabs draw the held ticks, say they are held, and Overview offers Apply and Discard', () => {
  const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  const html = readFileSync(new URL('../../extension/sidepanel/index.html', import.meta.url), 'utf8');
  for (const sid of ['chatAgentsPanel', 'chatToolsPanel', 'chatSkillPanel', 'chatMemoryPanel', 'chatSchedulerPanel']) {
    assert.match(html, new RegExp(`<section class="chat-section" id="${sid}" hidden>\\s*<!--[^>]*-->\\s*<div class="held-note" data-held hidden></div>`));
  }
  assert.match(html, /id="sentDiscard" hidden[\s\S]{0,200}>Discard<\/button>/);
  assert.match(panelJs, /function ticked\(\) \{\n\s+if \(!session\?\.pending \|\| typeof session\.pending !== 'object'\) return session;\n\s+return \{ \.\.\.session, \.\.\.session\.pending \};/);
  assert.match(panelJs, /const chosen = ticked\(\)\?\.tools \?\? null;/);
  assert.match(panelJs, /const chosen = ticked\(\)\?\.skills \?\? null;/);
  assert.match(panelJs, /box\.checked = autoTickOn\(field, shown\);/);
  assert.match(panelJs, /box\.checked = ticked\(\)\?\.autoBoard === true;/);
  assert.match(panelJs, /held until Apply \(or the next compaction\):/);
  assert.match(panelJs, /const res = await send\(MSG\.SESSION_DISCARD, \{ id \}\);/);
  assert.match(panelJs, /el\('sentDiscard'\)\?\.addEventListener\('click', discardWaiting\);/);
  // The settings read again carry the held ticks.
  assert.match(panelJs, /pending: next\.pending && typeof next\.pending === 'object' \? next\.pending : undefined,/);
  const messages = readFileSync(new URL('../../extension/lib/messages.js', import.meta.url), 'utf8');
  assert.match(messages, /SESSION_DISCARD: 'aida\/sessionDiscard',/);
  const handlers = readFileSync(new URL('../../extension/lib/worker-handlers.js', import.meta.url), 'utf8');
  assert.match(handlers, /\[MSG\.SESSION_DISCARD\]: \(\{ id \}\) => agent\.discardSession\(id\),/);
});
