import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestAgent, fakeShells } from './helpers.js';
import { ProviderError } from '../src/providers/base.js';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSkills } from '../src/skills/index.js';

/** Drive /chat and collect the normalized event stream. */
async function collect(agent, body, init = {}) {
  const res = await agent.fetch('/chat', {
    method: 'POST',
    headers: { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
    ...init,
  });
  if (!res.ok) return { status: res.status, body: await res.json(), events: [] };

  const events = [];
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buffer.indexOf('\n\n')) !== -1) {
      const frame = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      for (const line of frame.split('\n')) {
        if (line.startsWith('data:')) events.push(JSON.parse(line.slice(5).trim()));
      }
    }
  }
  return { status: res.status, events };
}

/** A provider that yields scripted events — keeps tests off the network. */
function stubProvider(script, { onAbort } = {}) {
  return {
    name: 'stub',
    type: 'stub',
    model: 'stub-1',
    async *stream({ signal }) {
      for (const event of script) {
        if (signal?.aborted) {
          onAbort?.();
          return;
        }
        if (event instanceof Error) throw event;
        yield event;
        await new Promise((r) => setTimeout(r, 5));
      }
    },
    async test() {
      return { ok: true };
    },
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

test('streams text deltas then done', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  withProvider(agent, stubProvider([
    { type: 'thinking', text: 'considering' },
    { type: 'text', text: 'Hello' },
    { type: 'text', text: ' world' },
    { type: 'done', stopReason: 'end_turn', usage: { output_tokens: 2 } },
  ]));

  const { events } = await collect(agent, { messages: [{ role: 'user', content: 'hi' }] });

  // `start` leads, carrying which model is answering. It has to arrive before
  // the first token: the panel labels the reply with it while it is being
  // written, and `done` would be too late to be worth showing.
  // `ended` closes every turn, whatever kind of ending it had — it is how a
  // turn that never sends `done` (one you stopped, one that failed) still says
  // how long it ran. On a clean turn it arrives after `done` and adds nothing
  // but the confirmation.
  assert.deepEqual(events.map((e) => e.type), ['start', 'thinking', 'text', 'text', 'done', 'ended']);
  assert.equal(events.at(-1).state, 'done');
  assert.ok(Number.isFinite(events.at(-1).ms), 'and how long the whole turn took');
  assert.equal(events[0].model, 'stub-1');
  assert.equal(events.filter((e) => e.type === 'text').map((e) => e.text).join(''), 'Hello world');
  assert.equal(events.find((e) => e.type === 'done').stopReason, 'end_turn');
});

test('chat_finished names the model the turn ran, not the card\'s pick (D562)', async (t) => {
  // A conversation bound to a model other than the provider's current pick
  // was logged under the pick: agy's log said one model while agy ran another.
  const agent = await startTestAgent();
  t.after(() => agent.close());
  withProvider(agent, stubProvider([
    { type: 'text', text: 'ok' },
    { type: 'done', stopReason: 'end_turn' },
  ]));
  const lines = [];
  const original = process.stdout.write;
  process.stdout.write = function write(chunk, ...rest) {
    const text = typeof chunk === 'string' ? chunk : chunk?.toString?.() ?? '';
    for (const line of text.split('\n')) if (line.includes('"chat_finished"')) lines.push(JSON.parse(line));
    return original.call(process.stdout, chunk, ...rest);
  };
  t.after(() => { process.stdout.write = original; });

  const { events } = await collect(agent, { model: 'stub-2', messages: [{ role: 'user', content: 'hi' }] });
  process.stdout.write = original;

  assert.equal(events[0].model, 'stub-2', 'the turn ran on the model the chat named');
  assert.equal(lines.length, 1);
  assert.equal(lines[0].model, 'stub-2');
  assert.equal(lines[0].provider, 'stub');
});

test('a skill reaches the model as instructions, and cannot grant itself a tool', async (t) => {
  // The whole safety story of skills is here. A skill may *ask* for a tool;
  // whether it gets one is still decided by shellMode, a resolved PowerShell,
  // and the provider's own capability. If a skill could widen that, the folder
  // would be an execution grant rather than a prompt.
  const agent = await startTestAgent();
  t.after(() => agent.close());

  const seen = {};
  withProvider(agent, {
    name: 'stub',
    type: 'stub',
    model: 'stub-1',
    supportsTools: true,
    async *stream({ system, tools }) {
      seen.system = system;
      seen.tools = (tools ?? []).map((tool) => tool.name);
      yield { type: 'done', stopReason: 'end_turn' };
    },
  });

  agent.ctx.skills = {
    skills: new Map([['facts', {
      id: 'facts',
      name: 'facts',
      body: 'Consult the machine before answering.',
      surfaces: ['chat'],
      tools: ['run_powershell'],
      providers: null,
    }]]),
    broken: new Map(),
  };
  agent.ctx.config.skills = { chat: ['facts'] };

  // shellMode is 'off' in the test agent, so the tool must be withheld even
  // though the skill asked for it and the provider could use it.
  agent.ctx.config.shellMode = 'off';
  await collect(agent, { messages: [{ role: 'user', content: 'hi' }] });

  assert.match(seen.system, /Consult the machine before answering/, 'the instructions arrive');
  assert.deepEqual(seen.tools, [], 'the request for a tool is not a grant');
});

test('a provider failure arrives as an error event, not a dropped stream', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  withProvider(agent, stubProvider([
    { type: 'text', text: 'partial' },
    new ProviderError('rate_limited', 'Rate limited.', { retryable: true }),
  ]));

  const { events } = await collect(agent, { messages: [{ role: 'user', content: 'hi' }] });
  // Named rather than taken from the end: `ended` closes every turn now, so
  // the error is the last thing the turn *said*, not the last frame.
  const error = events.find((e) => e.type === 'error');

  assert.equal(error.type, 'error');
  assert.equal(error.code, 'rate_limited');
  assert.equal(error.retryable, true, 'clients need to know whether retrying could help');
});

test('client disconnect leaves the turn running', async (t) => {
  /*
   * This asserted the opposite until 2026-08-25, and the sentence it carried —
   * "a closed client must stop the upstream stream, not keep billing" — was the
   * decision written as a test.
   *
   * It was the right rule while a turn was a question and an answer, and the
   * wrong one for an hour-long agentic run, where walking away is ordinary. A
   * disconnect now means only that this reader left; ending a turn is asked for
   * by route. The cost is real and taken deliberately: a hosted model keeps
   * billing with nobody attached, which is why `chat_finished` records whether
   * anyone still was.
   */
  const agent = await startTestAgent();
  t.after(() => agent.close());

  let aborted = false;
  const script = Array.from({ length: 100 }, (_, i) => ({ type: 'text', text: `${i} ` }));
  withProvider(agent, stubProvider(script, { onAbort: () => { aborted = true; } }));

  const controller = new AbortController();
  const res = await agent.fetch('/chat', {
    method: 'POST',
    headers: { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'go' }] }),
    signal: controller.signal,
  });

  const reader = res.body.getReader();
  await reader.read();
  controller.abort();

  await new Promise((r) => setTimeout(r, 120));
  assert.equal(aborted, false, 'the reader leaving is not the turn ending');

  // And the turn is still there to be found, which is the point of the change.
  const { turns } = await (await agent.fetch('/chat/turns', {
    headers: { authorization: `Bearer ${agent.token}` },
  })).json();
  assert.equal(turns.length, 1);
  assert.equal(turns[0].subscribers, 0, 'nobody is reading it');
});

test('a turn stopped by route stops the provider stream', async (t) => {
  // The other half of the rule above: a disconnect no longer stops a turn, so
  // something else has to, and this is it. Stop is the only circuit breaker on
  // a loop with no round cap, so it is the half that must not regress.
  const agent = await startTestAgent();
  t.after(() => agent.close());

  let aborted = false;
  const script = Array.from({ length: 100 }, (_, i) => ({ type: 'text', text: `${i} ` }));
  withProvider(agent, stubProvider(script, { onAbort: () => { aborted = true; } }));

  const res = await agent.fetch('/chat', {
    method: 'POST',
    headers: { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'go' }] }),
  });
  const reader = res.body.getReader();
  await reader.read();

  const { turns } = await (await agent.fetch('/chat/turns', {
    headers: { authorization: `Bearer ${agent.token}` },
  })).json();
  await agent.fetch(`/chat/turns/${turns[0].id}/stop`, {
    method: 'POST', headers: { authorization: `Bearer ${agent.token}` },
  });

  await new Promise((r) => setTimeout(r, 120));
  assert.equal(aborted, true, 'asking a turn to stop must stop the upstream stream');
  await reader.cancel().catch(() => {});
});

test('chat requires a token', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  const res = await agent.fetch('/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }),
  });
  assert.equal(res.status, 401);
});

test('malformed conversations are rejected before reaching a provider', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  withProvider(agent, stubProvider([{ type: 'done', stopReason: 'end_turn' }]));

  const cases = [
    [{}, 'no messages'],
    [{ messages: [] }, 'empty messages'],
    [{ messages: [{ role: 'system', content: 'x' }] }, 'bad role'],
    [{ messages: [{ role: 'user', content: '' }] }, 'empty content'],
    [{ messages: [{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }] }, 'last turn not user'],
  ];

  for (const [body, label] of cases) {
    const { status } = await collect(agent, body);
    assert.equal(status, 400, `expected 400 for ${label}`);
  }
});

test('an unknown provider name is a 400, not a stream', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  withProvider(agent, stubProvider([{ type: 'done', stopReason: 'end_turn' }]));

  const { status, body } = await collect(agent, {
    provider: 'nope',
    messages: [{ role: 'user', content: 'hi' }],
  });
  assert.equal(status, 400);
  assert.equal(body.error, 'unknown_provider');
});

/** POST a JSON body and read the JSON back. */
async function postJson(agent, path, body) {
  const res = await agent.fetch(path, {
    method: 'POST',
    headers: { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

test('the preview is the same composition the real request uses', async (t) => {
  // The panel cannot work out which skills apply — that depends on the
  // provider's capabilities and on config, both of which live here. A second
  // approximate composition in the panel would drift, and a preview that lies
  // about what was sent is worse than no preview.
  const dir = mkdtempSync(join(tmpdir(), 'aida-skills-'));
  mkdirSync(join(dir, 'demo'), { recursive: true });
  writeFileSync(
    join(dir, 'demo', 'skill.json'),
    JSON.stringify({ surfaces: ['chat'], tools: ['run_powershell'], auto: { requiresTools: true } }),
    'utf8',
  );
  writeFileSync(join(dir, 'demo', 'SKILL.md'), 'Be demonstrative.', 'utf8');
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const agent = await startTestAgent({ shellMode: 'auto', skills: {} });
  t.after(() => agent.close());
  agent.ctx.skills = loadSkills(dir);
  agent.ctx.shells = fakeShells(['powershell']);
  withProvider(agent, { ...stubProvider([]), supportsTools: true, contextTokens: 1_050_000 });

  const { status, body } = await postJson(agent, '/chat/preview', { provider: 'stub', system: 'Mine.' });
  assert.equal(status, 200);
  assert.match(body.system, /^Mine\./, "the caller's text leads");
  assert.match(body.system, /Be demonstrative\./, 'and the skill is appended after it');
  assert.deepEqual(body.skills, ['demo']);
  // The skill above asked for `run_powershell`, which is the tool's old name.
  // It still narrows to the tool rather than matching nothing, which is the
  // point of the alias: a stale name in somebody's skill folder must not
  // silently switch the capability off.
  assert.deepEqual(body.tools, ['run_shell']);
  assert.equal(body.ownSystem, 'Mine.', 'so the panel can tell the two apart');
});

test('compacting asks for the least reasoning the model offers, and a real budget', async (t) => {
  // The live failure: "openai/gpt-5.6-luna returned nothing." `max_tokens`
  // counts reasoning tokens on the OpenAI dialect, Luna's standing effort is
  // `max`, and 1,024 tokens of it were spent before any summary existed.
  const agent = await startTestAgent();
  t.after(() => agent.close());

  let asked = null;
  withProvider(agent, {
    ...stubProvider([]),
    options: { efforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'], effort: 'max' },
    async *stream(request) {
      asked = request;
      yield { type: 'text', text: 'notes' };
      yield { type: 'done', stopReason: 'end_turn' };
    },
  });

  const { status, body } = await postJson(agent, '/chat/compact', {
    provider: 'stub',
    messages: [{ role: 'user', content: 'hello' }, { role: 'assistant', content: 'hi' }],
  });
  assert.equal(status, 200);
  assert.equal(body.summary, 'notes');
  assert.equal(asked.effort, 'none', 'the cheapest rung, not the stored one');
  // A real budget: 80% of the 8,192 assumed ceiling is 6,553, held to a
  // twentieth of the 128,000 assumed window, 6,400 (D558).
  assert.equal(asked.maxTokens, 6_400);
  assert.deepEqual(asked.tools, [], 'summarising is not a turn that reaches for a shell');
});

test('a model that only thinks is told apart from one that says nothing', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  withProvider(agent, {
    ...stubProvider([]),
    async *stream() {
      yield { type: 'thinking', text: 'x'.repeat(1200) };
      yield { type: 'done', stopReason: 'length' };
    },
  });

  const { status, body } = await postJson(agent, '/chat/compact', {
    provider: 'stub',
    messages: [{ role: 'user', content: 'hello' }],
  });
  assert.equal(status, 502);
  assert.equal(body.error, 'empty_summary');
  // "Returned nothing" was true about the wire and useless about the cause.
  // The two failures need different fixes, so they read differently.
  assert.match(body.detail, /spent the whole reply thinking/);
  assert.match(body.detail, /1,200 characters of reasoning/);
  assert.match(body.detail, /Lower its reasoning effort/);
});

test("a session's memory reaches the prompt, and a long-term line it unticks does not (D399)", async (t) => {
  const agent = await startTestAgent({ shellMode: 'off', skills: {} });
  t.after(() => agent.close());
  withProvider(agent, stubProvider([]));

  const s = agent.ctx.sessions.create();
  agent.ctx.sessions.setLongMemory('the user prefers PowerShell 7');
  agent.ctx.sessions.update(s.id, { shortMemory: 'we looked at C: earlier' });

  const on = await postJson(agent, '/chat/preview', { provider: 'stub', system: 'Mine.', sessionId: s.id });
  assert.match(on.body.system, /^Mine\./, "the caller's text still leads");
  assert.match(on.body.system, /What AIDA remembers[\s\S]*PowerShell 7/);
  assert.match(on.body.system, /Conversation so far[\s\S]*C: earlier/);

  // A long-term line unticked here is not sent here, and nothing was deleted
  // to achieve that. Long-term's first line is always sent (D399).
  const tea = agent.ctx.sessions.addLong({ text: 'the user drinks tea' }).fragment;
  const both = await postJson(agent, '/chat/preview', { provider: 'stub', system: 'Mine.', sessionId: s.id });
  assert.match(both.body.system, /What AIDA remembers\n\nthe user prefers PowerShell 7\n- #lmf2 the user drinks tea/);
  agent.ctx.sessions.update(s.id, { longOff: [tea.id] });
  const off = await postJson(agent, '/chat/preview', { provider: 'stub', system: 'Mine.', sessionId: s.id });
  assert.doesNotMatch(off.body.system, /drinks tea/);
  assert.match(off.body.system, /PowerShell 7/, 'the first line is always sent');
  assert.match(off.body.system, /C: earlier/, "the session's own memory is unaffected");
  assert.equal(agent.ctx.sessions.longList().length, 2);

  // And a turn with no session named behaves exactly as it did before sessions
  // existed: the caller's text and nothing else.
  const none = await postJson(agent, '/chat/preview', { provider: 'stub', system: 'Mine.' });
  assert.equal(none.body.system, 'Mine.');
  assert.equal(none.body.sessionId, null);
});

test('a session may narrow skills and tools, and may not widen them', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'aida-skills-'));
  for (const id of ['alpha', 'beta']) {
    mkdirSync(join(dir, id), { recursive: true });
    writeFileSync(
      join(dir, id, 'skill.json'),
      JSON.stringify({ surfaces: ['chat'], tools: ['run_powershell'], auto: { requiresTools: true } }),
      'utf8',
    );
    writeFileSync(join(dir, id, 'SKILL.md'), `I am ${id}.`, 'utf8');
  }
  // Declares `flow` only, so no session may bring it into a chat.
  mkdirSync(join(dir, 'flowonly'), { recursive: true });
  writeFileSync(join(dir, 'flowonly', 'skill.json'), JSON.stringify({ surfaces: ['flow'] }), 'utf8');
  writeFileSync(join(dir, 'flowonly', 'SKILL.md'), 'Flow only.', 'utf8');
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const agent = await startTestAgent({ shellMode: 'auto', skills: {} });
  t.after(() => agent.close());
  agent.ctx.skills = loadSkills(dir);
  agent.ctx.shells = fakeShells(['powershell']);
  withProvider(agent, { ...stubProvider([]), supportsTools: true, contextTokens: 1_050_000 });

  const s = agent.ctx.sessions.create();
  // Tasks off (on in a new conversation, D394): their tools are not what this lists.
  agent.ctx.sessions.update(s.id, { autoTasks: false, autoMemory: false });
  const before = await postJson(agent, '/chat/preview', { provider: 'stub', sessionId: s.id });
  assert.deepEqual(before.body.skills.sort(), ['alpha', 'beta'], 'no opinion means both auto-load');

  agent.ctx.sessions.update(s.id, { skills: ['alpha', 'flowonly'] });
  const narrowed = await postJson(agent, '/chat/preview', { provider: 'stub', sessionId: s.id });
  assert.deepEqual(narrowed.body.skills, ['alpha'], 'beta is dropped; flowonly never had this surface');
  // `pack_files` and `show_files` are house tools, as `generate_image` is: not
  // ticks, so a session's tools never narrow them (D390, D392).
  assert.deepEqual(narrowed.body.tools, ['run_shell', 'pack_files', 'show_files']);

  // The empty array is a real answer — "none" — and must not read as unset.
  agent.ctx.sessions.update(s.id, { skills: [], tools: [] });
  const none = await postJson(agent, '/chat/preview', { provider: 'stub', sessionId: s.id });
  assert.deepEqual(none.body.skills, []);
  assert.deepEqual(none.body.tools, ['pack_files', 'show_files']);
  assert.deepEqual(none.body.availableTools, ['run_shell'],
    'the panel still needs the full list to draw boxes for what was unticked');
});

test('an off-by-default skill is used where a conversation ticks it, and nowhere else', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'aida-skills-optin-'));
  const skill = (id, manifest, body = `I am ${id}.`) => {
    mkdirSync(join(dir, id), { recursive: true });
    writeFileSync(join(dir, id, 'skill.json'), JSON.stringify(manifest), 'utf8');
    writeFileSync(join(dir, id, 'SKILL.md'), body, 'utf8');
  };
  // The shape of `traffic-capture`: no `auto`, not in config, a floor.
  skill('capture', { surfaces: ['chat'], tools: ['run_shell'], requires: { minContextTokens: 200000, requiresTools: true } });
  skill('always', { surfaces: ['chat'], auto: { requiresTools: true } });
  skill('banned', { surfaces: ['chat'] });
  skill('flowonly', { surfaces: ['flow'] });
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const agent = await startTestAgent({ shellMode: 'auto', skills: { disabled: ['banned'] } });
  t.after(() => agent.close());
  agent.ctx.skills = loadSkills(dir);
  agent.ctx.shells = fakeShells(['powershell']);
  withProvider(agent, { ...stubProvider([]), supportsTools: true, contextTokens: 1_050_000 });

  // Untouched: off. That is the whole point of a skill with no `auto`.
  const other = agent.ctx.sessions.create();
  const untouched = await postJson(agent, '/chat/preview', { provider: 'stub', sessionId: other.id });
  assert.deepEqual(untouched.body.skills, ['always']);

  // Ticked in this conversation: on. This used to do nothing while the panel
  // drew the box as ticked, so the skill looked enabled and never loaded.
  const s = agent.ctx.sessions.create();
  agent.ctx.sessions.update(s.id, { skills: ['capture', 'banned', 'flowonly'] });
  const ticked = await postJson(agent, '/chat/preview', { provider: 'stub', sessionId: s.id });
  assert.deepEqual(ticked.body.skills, ['capture'],
    'a tick turns it on — and cannot revive a disabled skill or bring one to a surface it never declared');
  assert.match(ticked.body.system, /I am capture\./);

  // Scoped to the conversation that asked.
  const stillOther = await postJson(agent, '/chat/preview', { provider: 'stub', sessionId: other.id });
  assert.deepEqual(stillOther.body.skills, ['always']);

  // A tick is consent to a skill, not a way past its floor.
  withProvider(agent, { ...stubProvider([]), supportsTools: true, contextTokens: 32_000 });
  const small = await postJson(agent, '/chat/preview', { provider: 'stub', sessionId: s.id });
  assert.deepEqual(small.body.skills, [], 'a model under the floor does not get it, ticked or not');
});

test('a skill floor is measured against the conversation\'s model, not the one the provider is pointed at', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'aida-skills-floor-'));
  mkdirSync(join(dir, 'big'), { recursive: true });
  writeFileSync(join(dir, 'big', 'skill.json'), JSON.stringify({
    surfaces: ['chat'],
    auto: { minContextTokens: 200000, requiresTools: true },
    requires: { minContextTokens: 200000, requiresTools: true },
  }), 'utf8');
  writeFileSync(join(dir, 'big', 'SKILL.md'), 'Needs room.', 'utf8');
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const agent = await startTestAgent({ shellMode: 'auto', skills: {} });
  t.after(() => agent.close());
  agent.ctx.skills = loadSkills(dir);
  agent.ctx.shells = fakeShells(['powershell']);

  // One subscription, three sizes — the Antigravity shape. `model` is what the
  // provider is pointed at, and `contextTokens` is that model's window.
  let seenSystem = null;
  const provider = {
    ...stubProvider([]),
    supportsTools: true,
    models: [
      { id: 'huge', contextTokens: 1_000_000 },
      { id: 'tiny', contextTokens: 32_000 },
      { id: 'mystery' },
    ],
    model: 'huge',
    contextTokens: 1_000_000,
    async *stream({ system }) {
      seenSystem = system;
      yield { type: 'done', stopReason: 'end_turn' };
    },
  };
  withProvider(agent, provider);
  const preview = (body) => postJson(agent, '/chat/preview', { provider: 'stub', ...body });

  // The dangerous direction: pointed at a million, bound to 32k. This used to
  // hand the small model a skill written for 200k.
  const small = agent.ctx.sessions.create();
  agent.ctx.sessions.update(small.id, { provider: 'stub', model: 'tiny' });
  const bound = await preview({ sessionId: small.id });
  assert.equal(bound.body.model, 'tiny', 'the preview is of the conversation\'s model, found from its binding');
  assert.deepEqual(bound.body.skills, [], 'and the floor is measured against it');

  // Named explicitly, which is what the panel now sends.
  assert.deepEqual((await preview({ sessionId: small.id, model: 'huge' })).body.skills, ['big']);

  // A model whose window nobody stated is unknown, and unknown is not a pass —
  // not a borrowed number from the model the provider happens to be on.
  assert.deepEqual((await preview({ model: 'mystery' })).body.skills, []);

  // A subscription's `models` is only what is ticked. A model the adapter sizes
  // by name but nobody ticked still has a known window, and gets it.
  provider.describe = ({ model } = {}) => ({ model, contextTokens: model === 'unticked' ? 300_000 : null });
  assert.deepEqual((await preview({ model: 'unticked' })).body.skills, ['big']);
  // An adapter that ignores the name and describes its active model must not
  // lend that model's window to the one asked about.
  provider.describe = () => ({ model: 'huge', contextTokens: 1_000_000 });
  assert.deepEqual((await preview({ model: 'mystery' })).body.skills, []);
  delete provider.describe;

  // The other direction still works: pointed small, bound big.
  provider.model = 'tiny';
  provider.contextTokens = 32_000;
  const large = agent.ctx.sessions.create();
  agent.ctx.sessions.update(large.id, { provider: 'stub', model: 'huge' });
  assert.deepEqual((await preview({ sessionId: large.id })).body.skills, ['big']);

  // And the real turn composes the same way the preview does.
  await collect(agent, { provider: 'stub', model: 'huge', sessionId: large.id, messages: [{ role: 'user', content: 'hi' }] });
  assert.match(seenSystem ?? '', /Needs room\./);
  seenSystem = null;
  await collect(agent, { provider: 'stub', model: 'tiny', sessionId: large.id, messages: [{ role: 'user', content: 'hi' }] });
  assert.doesNotMatch(seenSystem ?? '', /Needs room\./);

  // The panel sends the model it is bound to, and the worker passes it on.
  const panel = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  // The handler table lives in `worker-handlers.js`, shared by the worker and
  // the web panel (D210).
  const background = readFileSync(new URL('../../extension/lib/worker-handlers.js', import.meta.url), 'utf8');
  assert.match(panel, /model: selectedProvider && provider === selectedProvider \? selectedModel \?\? undefined : undefined,/);
  // And its rung beside the model, through the same hop (D270).
  assert.match(panel, /effort: selectedProvider && provider === selectedProvider \? appliedEffort \?\? undefined : undefined,/);
  assert.match(background, /\[MSG\.CHAT_PREVIEW\]: \(\{ provider, model, effort, system, sessionId \}\) => agent\.previewChat\(\{ provider, model, effort, system, sessionId \}\)/);
});

test('the skill list says which skills a conversation gets without choosing', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'aida-skills-default-'));
  for (const [id, manifest] of [
    ['named', { surfaces: ['chat'] }],
    ['auto', { surfaces: ['chat'], auto: { requiresTools: true } }],
    ['optin', { surfaces: ['chat'] }],
  ]) {
    mkdirSync(join(dir, id), { recursive: true });
    writeFileSync(join(dir, id, 'skill.json'), JSON.stringify(manifest), 'utf8');
    writeFileSync(join(dir, id, 'SKILL.md'), id, 'utf8');
  }
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const agent = await startTestAgent({ skills: { chat: ['named'] } });
  t.after(() => agent.close());
  agent.ctx.skills = loadSkills(dir);

  const res = await agent.fetch('/skills', { headers: { authorization: `Bearer ${agent.token}` } });
  const byId = Object.fromEntries((await res.json()).skills.map((s) => [s.id, s.chatDefault]));
  assert.deepEqual(byId, { named: 'config', auto: 'auto', optin: null });

  // And the panel draws its boxes from that rather than ticking everything —
  // which drew `traffic-capture` as on, and would have saved it as chosen on
  // the first click anywhere in the list.
  const panel = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  assert.match(panel, /box\.checked = chosen \? chosen\.includes\(skill\.id\) : onByDefault\(skill\);/);
  assert.ok(!panel.includes('box.checked = chosen ? chosen.includes(skill.id) : true;'));
});

test('a chat command runs in its own conversation directory, and is told so', async (t) => {
  const agent = await startTestAgent({ shellMode: 'auto', skills: {} });
  t.after(() => agent.close());
  agent.ctx.shells = fakeShells(['powershell']);
  withProvider(agent, { ...stubProvider([]), supportsTools: true });

  const s = agent.ctx.sessions.create();
  const { body } = await postJson(agent, '/chat/preview', { provider: 'stub', sessionId: s.id });
  assert.match(body.workdir, /conversation-c-/);
  assert.match(body.system, /## Working directory/);
  assert.ok(body.system.includes(body.workdir), 'the prompt names the real path, not a description of it');

  // No tool means no directory to write to, so the paragraph is not spent.
  const noTools = await startTestAgent({ shellMode: 'off', skills: {} });
  t.after(() => noTools.close());
  withProvider(noTools, { ...stubProvider([]), supportsTools: true });
  const quiet = noTools.ctx.sessions.create();
  const off = await postJson(noTools, '/chat/preview', { provider: 'stub', sessionId: quiet.id });
  assert.doesNotMatch(off.body.system, /Working directory/);
});

test('ticking a tool cannot raise the shell ceiling', async (t) => {
  // The dangerous misreading of a Tools panel is that a tick grants something.
  // With execution off there is no tool to offer, whatever the session says.
  const agent = await startTestAgent({ shellMode: 'off', skills: {} });
  t.after(() => agent.close());
  agent.ctx.shells = fakeShells(['powershell']);
  withProvider(agent, { ...stubProvider([]), supportsTools: true });

  const s = agent.ctx.sessions.create();
  agent.ctx.sessions.update(s.id, { tools: ['run_powershell'], autoTasks: false, autoMemory: false });
  const { body } = await postJson(agent, '/chat/preview', { provider: 'stub', sessionId: s.id });
  assert.deepEqual(body.tools, []);
});

test('the skills route lists what the panel has to draw, broken ones included', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'aida-skills-'));
  mkdirSync(join(dir, 'good'), { recursive: true });
  writeFileSync(join(dir, 'good', 'skill.json'), JSON.stringify({ surfaces: ['chat'], description: 'A good one' }), 'utf8');
  writeFileSync(join(dir, 'good', 'SKILL.md'), 'Body.', 'utf8');
  mkdirSync(join(dir, 'bad'), { recursive: true });
  writeFileSync(join(dir, 'bad', 'skill.json'), '{ not json', 'utf8');
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const agent = await startTestAgent({ skills: { disabled: ['good'] } });
  t.after(() => agent.close());
  agent.ctx.skills = loadSkills(dir);

  const res = await agent.fetch('/skills', { headers: { authorization: `Bearer ${agent.token}` } });
  const body = await res.json();
  assert.deepEqual(body.skills.map((s) => s.id), ['good']);
  assert.equal(body.skills[0].description, 'A good one');
  // A folder that failed to parse is exactly what someone needs to see. Leaving
  // it out is how a typo in skill.json becomes a skill that silently never runs.
  assert.deepEqual(body.broken.map((b) => b.id), ['bad']);
  assert.deepEqual(body.disabled, ['good'], 'so the panel can draw a box that cannot lie');
  assert.deepEqual(body.tools, ['run_shell']);
});

test('a preview for a provider that cannot use tools offers none', async (t) => {
  const agent = await startTestAgent({ shellMode: 'auto', skills: {} });
  t.after(() => agent.close());
  agent.ctx.shells = fakeShells(['powershell']);
  withProvider(agent, { ...stubProvider([]), supportsTools: false });

  const { body } = await postJson(agent, '/chat/preview', { provider: 'stub', system: 'Hi.' });
  assert.deepEqual(body.tools, []);
});

test('compact accepts a conversation ending with the assistant', async (t) => {
  // Which is every finished conversation, and therefore every time the button
  // is worth pressing. `/chat/compact` shared `validateBody` with `/chat`,
  // whose "last message must be from the user" rule exists because a turn is a
  // question. Compact failed with that message in real use; the first test
  // missed it by hand-building an array that ended with a user turn.
  const agent = await startTestAgent();
  t.after(() => agent.close());
  withProvider(agent, stubProvider([
    { type: 'text', text: 'Notes: port 8787.' },
    { type: 'done', stopReason: 'end_turn' },
  ]));

  const { status, body } = await postJson(agent, '/chat/compact', {
    provider: 'stub',
    messages: [
      { role: 'user', content: 'The agent port is 8787.' },
      { role: 'assistant', content: 'Noted — 8787.' },
    ],
  });

  assert.equal(status, 200, body.detail ?? '');
  assert.equal(body.replaced, 2);
  assert.match(body.summary, /8787/);
});

test('a chat turn still requires the user to have spoken last', async (t) => {
  // The rule is right for /chat and only for /chat: the model answers whatever
  // came last, so the last thing has to be the question.
  const agent = await startTestAgent();
  t.after(() => agent.close());
  withProvider(agent, stubProvider([{ type: 'done', stopReason: 'end_turn' }]));

  const { status, body } = await collect(agent, {
    messages: [
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'hello' },
    ],
  });
  assert.equal(status, 400);
  assert.match(body.detail, /last message must be from the user/);
});

/**
 * A provider that calls a tool every round, so the loop keeps going.
 *
 * `command` decides whether each round is different work or the same request
 * over again — the one distinction that now ends a turn on its own.
 */
function loopingProvider({ rounds, command, onRound = () => {} }) {
  let round = 0;
  return {
    name: 'stub',
    type: 'stub',
    model: 'stub-1',
    async *stream({ signal }) {
      round += 1;
      onRound(round);
      // A round costs something in real life — a model call — so the stub pays
      // a little too. Without it the loop finishes before a test can stop it.
      await new Promise((r) => setTimeout(r, 10));
      if (signal?.aborted) return;
      if (round > rounds) {
        yield { type: 'text', text: 'finished' };
        yield { type: 'done', stopReason: 'end_turn' };
        return;
      }
      yield {
        type: 'tool_use',
        id: `call-${round}`,
        name: 'run_powershell',
        input: { command: typeof command === 'function' ? command(round) : command },
      };
      yield { type: 'done', stopReason: 'tool_use' };
    },
    async test() { return { ok: true }; },
  };
}

test('a tool loop is not stopped for being long', async (t) => {
  // Eight was a guess, and it killed real work: a model going through a
  // directory a file at a time is not malfunctioning at the ninth file.
  const agent = await startTestAgent();
  t.after(() => agent.close());
  agent.ctx.config.shellMode = 'off';
  withProvider(agent, loopingProvider({ rounds: 12, command: (n) => `Get-Item file${n}.txt` }));

  const { events } = await collect(agent, { messages: [{ role: 'user', content: 'go' }] });

  assert.equal(events.some((e) => e.type === 'error'), false, 'twelve distinct rounds is work, not a loop');
  assert.equal(events.filter((e) => e.type === 'done').length, 1, 'it finished, once');
  assert.equal(events.at(-1).type, 'ended', 'and said how long it took on the way out');
  assert.equal(events.filter((e) => e.type === 'tool_denied').length, 12);
});

test('the panel is told the round from the eighth on', async (t) => {
  // Below eight a count is noise — three tool calls is an ordinary answer. Past
  // it, a Stop button with no number beside it is the only thing on screen for
  // a run that may have minutes left.
  const agent = await startTestAgent();
  t.after(() => agent.close());
  agent.ctx.config.shellMode = 'off';
  withProvider(agent, loopingProvider({ rounds: 11, command: (n) => `Get-Item file${n}.txt` }));

  const { events } = await collect(agent, { messages: [{ role: 'user', content: 'go' }] });
  const rounds = events.filter((e) => e.type === 'tool_round').map((e) => e.round);

  assert.deepEqual(rounds, [8, 9, 10, 11]);
});

test('the same call three times running ends the turn', async (t) => {
  // The deadlock the round cap never caught: a model that gets stuck in three
  // used to burn the other five before anything noticed.
  const agent = await startTestAgent();
  t.after(() => agent.close());
  agent.ctx.config.shellMode = 'off';
  let calls = 0;
  withProvider(agent, loopingProvider({
    rounds: 50, command: 'Get-Location', onRound: () => { calls += 1; },
  }));

  const { events } = await collect(agent, { messages: [{ role: 'user', content: 'go' }] });
  const error = events.find((e) => e.type === 'error');

  assert.equal(error?.code, 'tool_loop_stuck');
  assert.match(error.message, /run_powershell/, 'the tool that repeated is the actionable part');
  assert.equal(calls, 3, 'stopped on the third identical round, not the fourth');
});

test('stopping a long tool loop stops it', async (t) => {
  // Unlimited rounds only works if the user can end one. The signal used to be
  // the stream closing; it is the stop route now, and it still has to be seen
  // between rounds as well as inside one.
  const agent = await startTestAgent();
  t.after(() => agent.close());
  agent.ctx.config.shellMode = 'off';
  let reached = 0;
  withProvider(agent, loopingProvider({
    rounds: 300, command: (n) => `Get-Item file${n}.txt`, onRound: (n) => { reached = n; },
  }));

  const res = await agent.fetch('/chat', {
    method: 'POST',
    headers: { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'go' }] }),
  });
  const reader = res.body.getReader();
  await reader.read();
  await new Promise((r) => setTimeout(r, 150));

  const { turns } = await (await agent.fetch('/chat/turns', {
    headers: { authorization: `Bearer ${agent.token}` },
  })).json();
  await agent.fetch(`/chat/turns/${turns[0].id}/stop`, {
    method: 'POST', headers: { authorization: `Bearer ${agent.token}` },
  });

  const atStop = reached;
  await new Promise((r) => setTimeout(r, 400));
  assert.ok(reached <= atStop + 1, `the loop kept going after Stop: ${atStop} -> ${reached}`);
  assert.ok(reached < 300, 'it must not have run to completion');
  await reader.cancel().catch(() => {});
});

test('a detached tool loop carries on, and can still be stopped', async (t) => {
  // The case the whole change exists for: close the panel mid-run and the work
  // continues. Before this, the disconnect above and this one were the same
  // event, so there was no way to express "I am leaving" without "and stop".
  const agent = await startTestAgent();
  t.after(() => agent.close());
  agent.ctx.config.shellMode = 'off';
  let reached = 0;
  withProvider(agent, loopingProvider({
    rounds: 300, command: (n) => `Get-Item file${n}.txt`, onRound: (n) => { reached = n; },
  }));

  const controller = new AbortController();
  const res = await agent.fetch('/chat', {
    method: 'POST',
    headers: { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'go' }] }),
    signal: controller.signal,
  });
  const reader = res.body.getReader();
  await reader.read();
  await new Promise((r) => setTimeout(r, 100));
  controller.abort(); // the reader leaves

  const atLeave = reached;
  await new Promise((r) => setTimeout(r, 300));
  assert.ok(reached > atLeave, `the turn stopped when nobody was watching: ${atLeave} -> ${reached}`);

  const { turns } = await (await agent.fetch('/chat/turns', {
    headers: { authorization: `Bearer ${agent.token}` },
  })).json();
  assert.equal(turns[0].state, 'running');
  await agent.fetch(`/chat/turns/${turns[0].id}/stop`, {
    method: 'POST', headers: { authorization: `Bearer ${agent.token}` },
  });
});

test('a compaction runs until it is stopped, and the stop is what stops it', async (t) => {
  // Measured on three local models with one 24-message transcript: 1.8s, 55.7s,
  // and 179s ending in nothing at all. A clock cannot tell those apart — it cut
  // the 55.7s model off with barely any margin while a genuinely hung one looked
  // identical to a working one for the full two minutes. A person can tell, so
  // a person stops it.
  const agent = await startTestAgent();
  t.after(() => agent.close());

  let sawSignal = null;
  let started;
  const running = new Promise((resolve) => { started = resolve; });
  withProvider(agent, {
    name: 'stub', type: 'stub', model: 'slow-1',
    async *stream({ signal }) {
      sawSignal = signal;
      started();
      // Never finishes on its own. Nothing here bounds it any more, so this
      // test would hang forever if the stop did not work — which is the point.
      await new Promise((resolve) => { signal?.addEventListener('abort', resolve, { once: true }); });
      yield { type: 'done', stopReason: 'aborted' };
    },
    async test() { return { ok: true }; },
  });

  const compacting = agent.fetch('/chat/compact', {
    method: 'POST',
    headers: { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ provider: 'stub', id: 'k1', messages: [{ role: 'user', content: 'hello' }] }),
  });

  await running;
  const stop = await agent.fetch('/chat/compact/stop', {
    method: 'POST',
    headers: { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'k1' }),
  });
  assert.deepEqual(await stop.json(), { stopped: true });

  const res = await compacting;
  const body = await res.json();
  assert.ok(sawSignal, 'the provider is given a signal it can be stopped with');
  assert.equal(res.status, 409);
  assert.equal(body.error, 'compact_stopped');
  assert.match(body.detail, /Stopped after/, 'and it says it was stopped rather than that it failed');
});

test('stopping a compaction that is not running says so rather than failing', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  // Already finished, never started, and stopped a moment ago are the same
  // thing from here, and a button pressed a beat late is not an error.
  const res = await agent.fetch('/chat/compact/stop', {
    method: 'POST',
    headers: { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'never-ran' }),
  });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { stopped: false });

  const bad = await agent.fetch('/chat/compact/stop', {
    method: 'POST',
    headers: { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({}),
  });
  assert.equal(bad.status, 400);
});

test('a stopped compaction throws its partial summary away', async (t) => {
  // Compaction *replaces* the transcript. Half a summary, cut mid-sentence,
  // looks complete and is missing whatever came after the cut — which is worse
  // than no summary, because nothing says anything is gone.
  const agent = await startTestAgent();
  t.after(() => agent.close());

  let started;
  const running = new Promise((resolve) => { started = resolve; });
  withProvider(agent, {
    name: 'stub', type: 'stub', model: 'slow-1',
    async *stream({ signal }) {
      yield { type: 'text', text: 'Notes: the first decision was' };
      started();
      await new Promise((resolve) => { signal?.addEventListener('abort', resolve, { once: true }); });
      yield { type: 'done', stopReason: 'aborted' };
    },
    async test() { return { ok: true }; },
  });

  const compacting = agent.fetch('/chat/compact', {
    method: 'POST',
    headers: { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ provider: 'stub', id: 'k2', messages: [{ role: 'user', content: 'hello' }] }),
  });

  await running;
  await agent.fetch('/chat/compact/stop', {
    method: 'POST',
    headers: { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'k2' }),
  });

  const res = await compacting;
  const body = await res.json();
  assert.equal(res.status, 409);
  assert.equal(body.summary, undefined, 'the fragment must not reach the transcript');
});

test('a skill floor is measured against the window AIDA opens, not the model card', async (t) => {
  // The defect that would have passed silently. A local provider reports the
  // *allocated* window as `contextSize` and only the model card's number on
  // `meta.contextTokens`, and D75 keeps them apart deliberately because they
  // are far apart: LFM2.5's card says 128,000 against an allocated 32,768,
  // MiniCPM5's says 131,072 against 16,384.
  //
  // Qwen3.5 is the case that bites in production: its card says 262,144 and
  // AIDA opens 32,768, so against `browser-control`'s 200,000 floor the card
  // *clears* and the real window does not. Read the card and a model with a
  // 32k window is handed a skill written for a 1M one.
  //
  // The numbers below are Qwen3.5's, and the floor is the shipped one, because
  // a floor above both numbers cannot tell them apart — the first version of
  // this test used 128,000 against 200,000 and passed with the fix reverted.
  const dir = mkdtempSync(join(tmpdir(), 'aida-skills-'));
  mkdirSync(join(dir, 'big'), { recursive: true });
  writeFileSync(
    join(dir, 'big', 'skill.json'),
    JSON.stringify({ surfaces: ['chat'], requires: { minContextTokens: 200_000 } }),
    'utf8',
  );
  writeFileSync(join(dir, 'big', 'SKILL.md'), 'Drive the browser.', 'utf8');
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const agent = await startTestAgent({ shellMode: 'off', skills: { chat: ['big'] } });
  t.after(() => agent.close());
  agent.ctx.skills = loadSkills(dir);

  // Qwen3.5's shape: 32,768 actually open, a card claiming 262,144. The card
  // alone clears the 200,000 floor; the window it runs in does not.
  withProvider(agent, {
    ...stubProvider([]),
    supportsTools: true,
    contextSize: 32_768,
    meta: { contextTokens: 262_144 },
  });
  const small = await postJson(agent, '/chat/preview', { provider: 'stub' });
  assert.deepEqual(small.body.skills, [], 'the allocated window decides, and it is under the floor');

  // A hosted model, where the two agree and the skill should arrive.
  withProvider(agent, { ...stubProvider([]), supportsTools: true, contextTokens: 1_050_000 });
  const large = await postJson(agent, '/chat/preview', { provider: 'stub' });
  assert.deepEqual(large.body.skills, ['big']);
});

// ---------------------------------------------------------------------------
// What a failed compaction says, and the two live failures that said nothing.

test('a provider error during compaction is reported as the provider said it', async (t) => {
  // Measured live: codex answered HTTP 400 `Unsupported parameter:
  // max_output_tokens`, and the panel said "gpt-6-astra returned nothing" —
  // true of the text, and useless about the cause. The loop was accumulating
  // text and thinking and ignoring error events entirely.
  const agent = await startTestAgent();
  t.after(() => agent.close());

  withProvider(agent, {
    name: 'stub', type: 'stub', model: 'gpt-6-astra',
    async *stream() {
      yield { type: 'error', code: 'backend_error', message: 'Codex: HTTP 400 Unsupported parameter: max_output_tokens' };
    },
    async test() { return { ok: true }; },
  });

  const res = await agent.fetch('/chat/compact', {
    method: 'POST',
    headers: { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ provider: 'stub', messages: [{ role: 'user', content: 'hello' }] }),
  });
  const body = await res.json();

  assert.equal(res.status, 502);
  assert.equal(body.error, 'backend_error', 'the provider own code, not a generic one');
  assert.match(body.detail, /max_output_tokens/, 'and the parameter it named');
  assert.doesNotMatch(body.detail, /returned nothing/);
});

test('a refusal is reported as a refusal, and points at the transcript', async (t) => {
  // Also measured live: claude-opus-5 ends `refusal` with zero output tokens on
  // some transcripts and answers the identical request on others, so the thing
  // to change is the range being compacted rather than the instruction.
  const agent = await startTestAgent();
  t.after(() => agent.close());

  withProvider(agent, {
    name: 'stub', type: 'stub', model: 'claude-opus-5',
    async *stream() {
      yield { type: 'done', stopReason: 'refusal', usage: { input_tokens: 122, output_tokens: 0 } };
    },
    async test() { return { ok: true }; },
  });

  const res = await agent.fetch('/chat/compact', {
    method: 'POST',
    headers: { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ provider: 'stub', messages: [{ role: 'user', content: 'hello' }] }),
  });
  const body = await res.json();

  assert.equal(body.error, 'compact_refused', 'not the same error as an empty reply');
  assert.match(body.detail, /refused/);
  assert.match(body.detail, /transcript/, 'and says which end of it to change');
});

test('an ordinary empty reply still says so, and names the stop reason it had', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  withProvider(agent, {
    name: 'stub', type: 'stub', model: 'quiet-1',
    async *stream() { yield { type: 'done', stopReason: 'end_turn' }; },
    async test() { return { ok: true }; },
  });

  const res = await agent.fetch('/chat/compact', {
    method: 'POST',
    headers: { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ provider: 'stub', messages: [{ role: 'user', content: 'hello' }] }),
  });
  const body = await res.json();
  assert.equal(body.error, 'empty_summary');
  assert.match(body.detail, /quiet-1 returned nothing\./, 'a plain end_turn needs no parenthetical');
});

test("a failed compaction names the conversation's model it was sent to, not the provider's shared pick", async (t) => {
  // Seen live: a chat on one model compacted on it, and the error named
  // another, the one the shared provider was last pointed at.
  const agent = await startTestAgent();
  t.after(() => agent.close());

  const sentTo = [];
  withProvider(agent, {
    name: 'stub', type: 'stub', model: 'shared-pick',
    async *stream({ model }) {
      sentTo.push(model);
      if (sentTo.length === 1) yield { type: 'error', code: 'backend_error', message: 'HTTP 500' };
      else yield { type: 'done', stopReason: 'end_turn' };
    },
    async test() { return { ok: true }; },
  });

  const compact = async () => {
    const res = await agent.fetch('/chat/compact', {
      method: 'POST',
      headers: { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'stub', model: 'chat-model', messages: [{ role: 'user', content: 'hello' }] }),
    });
    return res.json();
  };

  const failed = await compact();
  assert.equal(failed.detail, 'chat-model: HTTP 500');
  const empty = await compact();
  assert.equal(empty.detail, 'chat-model returned nothing.');
  assert.deepEqual(sentTo, ['chat-model', 'chat-model'], 'and it was sent there');
});

for (const [label, metadata, expected] of [
  ['named luna beats provider and other models', { models: [{ id: 'other', maxOutputTokens: 65536 }, { id: 'chosen', maxOutputTokens: 128000 }], maxOutputTokens: 2048, describe: () => ({ maxOutputTokens: 4096 }) }, 102400],
  ['gemini rounds down', { models: [{ id: 'chosen', maxOutputTokens: 65536 }] }, 52428],
  ['deepseek has no fixed cap', { models: [{ id: 'chosen', maxOutputTokens: 384000 }] }, 307200],
  ['agnes', { models: [{ id: 'chosen', maxOutputTokens: 65500 }] }, 52400],
  ['provider fallback', { maxOutputTokens: 10000, describe: () => ({ maxOutputTokens: 2048 }) }, 8000],
  ['describe fallback', { describe: ({ model }) => { assert.equal(model, 'chosen'); return { maxOutputTokens: 20000 }; } }, 16000],
  ['unstated ceiling fallback', { models: [{ id: 'chosen' }] }, 6553],
  ['absurdly small ceiling floors at 1024', { models: [{ id: 'chosen', maxOutputTokens: 1 }] }, 1024],
  ['invalid ceiling falls through', { models: [{ id: 'chosen', maxOutputTokens: -1 }], maxOutputTokens: 0 }, 6553],
  ['a window caps it at a twentieth (D558)', { models: [{ id: 'chosen', maxOutputTokens: 65536 }], contextTokens: 200_000 }, 10000],
  ['the window cap is floored at 4,096 (D558)', { models: [{ id: 'chosen', maxOutputTokens: 65536 }], contextTokens: 50_000 }, 4096],
]) {
  test('compaction output budget: ' + label, async (t) => {
    const agent = await startTestAgent();
    t.after(() => agent.close());
    let asked;
    withProvider(agent, {
      // The reply's budget is 80% of the output ceiling (D192), held to a
      // twentieth of the window, never under 4,096 (D558). A window this
      // large leaves the ceiling to decide; the rows that name a smaller one
      // test the cap. The provider's own tokenizer is still never asked.
      ...stubProvider([]), contextTokens: 10_000_000, ...metadata,
      count() { throw Error('compaction tokenized transcript'); },
      async *stream(request) {
        asked = request;
        yield { type: 'text', text: 'summary' };
        yield { type: 'done', stopReason: 'end_turn' };
      },
    });
    const result = await postJson(agent, '/chat/compact', { model: 'chosen', messages: [{ role: 'user', content: 'hello' }] });
    assert.equal(result.status, 200);
    assert.equal(asked.maxTokens, expected);
    assert.equal(asked.model, 'chosen');
  });
}
