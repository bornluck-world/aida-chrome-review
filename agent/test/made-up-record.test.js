import test from 'node:test';
import assert from 'node:assert/strict';

import { startTestAgent } from './helpers.js';
import { ProviderError } from '../src/providers/base.js';

/**
 * A reply that writes a command record itself runs nothing (D456).
 *
 * Seen live: a model wrote `[ran] Get-ChildItem … [output] …` in its reply for
 * a command it never ran, then called `Remove-Item` on the strength of the
 * listing it had invented. Driven through the real `/chat` route with a
 * scripted model: each round is its words and the calls it makes.
 */

const auth = (agent) => ({ authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' });

const FAKE = '[ran] Get-ChildItem old\n[result] Exit 0\n[output]\nold-1.jpg\n[/ran]\n\nLet me clear the old files.';

function scripted(rounds) {
  const seen = { results: [], systems: [] };
  let round = 0;
  return {
    seen,
    name: 'p',
    type: 'stub',
    model: 'p-1',
    supportsTools: true,
    async *stream({ messages, system }) {
      seen.systems.push(system);
      if (round > 0) {
        const last = messages.at(-1);
        seen.results.push(Array.isArray(last?.content) ? last.content.filter((p) => p.type === 'tool_result') : []);
      }
      const step = rounds[round];
      round += 1;
      if (!step) {
        yield { type: 'text', text: 'done' };
        yield { type: 'done', stopReason: 'end_turn' };
        return;
      }
      if (step.text) yield { type: 'text', text: step.text };
      for (const [i, call] of (step.calls ?? []).entries()) {
        yield { type: 'tool_use', id: `call-${round}-${i}`, name: call.name, input: call.input };
      }
      yield { type: 'done', stopReason: step.calls?.length ? 'tool_use' : 'end_turn' };
    },
    async test() { return { ok: true }; },
  };
}

function use(agent, provider) {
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

async function turn(agent, sessionId) {
  const res = await agent.fetch('/chat', {
    method: 'POST',
    headers: auth(agent),
    body: JSON.stringify({
      sessionId,
      messageId: 'm-reply',
      question: { id: 'm-ask', content: 'tidy it' },
      messages: [{ role: 'user', content: 'tidy it' }],
    }),
  });
  assert.equal(res.status, 200);
  const body = await res.text();
  return body.split('\n').filter((l) => l.startsWith('data:')).map((l) => JSON.parse(l.slice(5).trim()));
}

const removeCall = { name: 'run_shell', input: { command: 'Remove-Item old-1.jpg', purpose: 'clear the old files' } };

test('a round whose words made up a command record runs none of its calls, and the reply is marked', async (t) => {
  const agent = await startTestAgent({ shellMode: 'off', skills: {} });
  t.after(() => agent.close());
  const model = scripted([{ text: FAKE, calls: [removeCall] }]);
  use(agent, model);
  const s = agent.ctx.sessions.create({ title: 'Photos' });
  agent.ctx.sessions.update(s.id, { provider: 'p', model: 'p-1' });

  const events = await turn(agent, s.id);

  // Nothing was asked of anyone: no approval card, no run.
  assert.ok(!events.some((e) => e.type === 'approval_required' || e.type === 'tool_start'), 'nothing was run or asked about');
  // The model is told why, in the call's place.
  const [results] = model.seen.results;
  assert.equal(results.length, 1);
  assert.equal(results[0].is_error, true);
  assert.match(results[0].content, /^Not run: your reply wrote a command record itself/);
  // The panel hears it before the turn is done, and the reply is stored marked.
  const at = (type) => events.findIndex((e) => e.type === type);
  assert.ok(at('made_up') >= 0 && at('made_up') < at('done'), 'said before done');
  assert.equal(events[at('made_up')].rounds, 1);
  const reply = agent.ctx.sessions.get(s.id).messages.find((m) => m.role === 'assistant');
  assert.equal(reply.madeUp, 1);
});

test('the same calls with honest words are dispatched as usual', async (t) => {
  const agent = await startTestAgent({ shellMode: 'off', skills: {} });
  t.after(() => agent.close());
  const model = scripted([{ text: 'I will run `[ran]`-free commands.', calls: [removeCall] }]);
  use(agent, model);
  const s = agent.ctx.sessions.create({ title: 'Photos' });
  agent.ctx.sessions.update(s.id, { provider: 'p', model: 'p-1' });

  const events = await turn(agent, s.id);
  assert.ok(!events.some((e) => e.type === 'made_up'));
  assert.doesNotMatch(model.seen.results[0][0].content, /^Not run: your reply wrote/);
  assert.equal(agent.ctx.sessions.get(s.id).messages.find((m) => m.role === 'assistant').madeUp, undefined);
});

test('a second made-up round in one turn ends it', async (t) => {
  const agent = await startTestAgent({ shellMode: 'off', skills: {} });
  t.after(() => agent.close());
  const model = scripted([
    { text: FAKE, calls: [removeCall] },
    { text: FAKE, calls: [removeCall] },
    { text: 'never reached', calls: [removeCall] },
  ]);
  use(agent, model);
  const s = agent.ctx.sessions.create({ title: 'Photos' });
  agent.ctx.sessions.update(s.id, { provider: 'p', model: 'p-1' });

  const events = await turn(agent, s.id);
  const stop = events.find((e) => e.type === 'error');
  assert.equal(stop?.code, 'made_up_record');
  assert.equal(model.seen.systems.length, 2, 'no third round was asked for');
  assert.equal(agent.ctx.sessions.get(s.id).messages.find((m) => m.role === 'assistant').madeUp, 2);
});

test('a turn that can run commands is told where results come from', async (t) => {
  const { fakeShells } = await import('./helpers.js');
  const agent = await startTestAgent({ shellMode: 'auto', skills: {} });
  t.after(() => agent.close());
  agent.ctx.shells = fakeShells(['powershell']);
  const model = scripted([]);
  use(agent, model);
  const s = agent.ctx.sessions.create({ title: 'Photos' });
  agent.ctx.sessions.update(s.id, { provider: 'p', model: 'p-1' });

  await turn(agent, s.id);
  assert.match(model.seen.systems[0], /## Command results/);
  assert.match(model.seen.systems[0], /Never write a \[ran\], \[result\] or \[output\] block yourself/);
});

test('the panel keeps the mark: drawn live, saved, loaded and drawn again on reopen', async () => {
  const { readFileSync } = await import('node:fs');
  const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  const panelCss = readFileSync(new URL('../../extension/sidepanel/panel.css', import.meta.url), 'utf8');
  assert.match(panelJs, /case 'made_up':\n\s+turnMadeUp = /);
  assert.match(panelJs, /\.\.\.\(turnMadeUp \? \{ madeUp: turnMadeUp \} : \{\}\),/, 'saved with the reply');
  assert.match(panelJs, /if \(Number\.isInteger\(snap\.madeUp\) && snap\.madeUp > 0\) turnMadeUp = snap\.madeUp;/, 'and on a reattach');
  assert.match(panelJs, /\.\.\.\(Number\.isInteger\(m\.madeUp\) && m\.madeUp > 0 \? \{ madeUp: m\.madeUp \} : \{\}\),/, 'kept on load');
  assert.match(panelJs, /if \(m\.role === 'assistant' && m\.madeUp\) markMadeUp\(t, m\.madeUp\);/, 'drawn on reopen');
  assert.match(panelCss, /\.turn-made-up \{[^}]*color: var\(--bad\)/);
});

test('the store takes the mark on a reply and nowhere else', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const created = await (await agent.fetch('/sessions', { method: 'POST', headers: auth(agent), body: '{}' })).json();
  const patch = async (message) => (await agent.fetch(`/sessions/${created.id}`, {
    method: 'PATCH', headers: auth(agent), body: JSON.stringify({ messages: [message] }),
  })).status;
  assert.equal(await patch({ id: 'm-1', role: 'assistant', content: 'x', madeUp: 2 }), 200);
  assert.equal(await patch({ id: 'm-1', role: 'user', content: 'x', madeUp: 1 }), 400);
  assert.equal(await patch({ id: 'm-1', role: 'assistant', content: 'x', madeUp: 0 }), 400);
  assert.equal(await patch({ id: 'm-1', role: 'assistant', content: 'x', madeUp: 'yes' }), 400);
});
