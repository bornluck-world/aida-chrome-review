import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { saveSub, setSubModels, setSubLimits } from '../src/subs/store.js';
import { createCodexProvider } from '../src/providers/codex.js';
import { promptCacheKeyFor } from '../src/sessions/keys.js';
import { createClaudeSubProvider, CLAUDE_BILLING_HEADER, systemBlocks } from '../src/providers/claude.js';
import { createAntigravityProvider } from '../src/providers/antigravity.js';
import { forgetAccess } from '../src/subs/antigravity/auth.js';
import { emailFingerprint } from '../src/subs/claude/auth.js';
import { loadSkills } from '../src/skills/index.js';
import { startTestAgent, fakeShells } from './helpers.js';

/**
 * Prompt caching, by the order of the prompt and the counts that come back
 * (D276).
 *
 * Every vendor caches a prompt by its prefix and misses from the first byte
 * that changed. So the system prompt goes from what changes least to what
 * changes most; Claude marks the end of the stable part so a memory change
 * still reads it back; and each adapter reports what was read from the cache,
 * under the name the gateway and the panel read.
 */

/** A throwaway `.aida` and user home: `readSub` also reads the real CLI credentials. */
function isolated(t) {
  const home = mkdtempSync(join(tmpdir(), 'aida-cache-'));
  const userHome = mkdtempSync(join(tmpdir(), 'aida-cache-user-'));
  const prior = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
  process.env.USERPROFILE = userHome;
  process.env.HOME = userHome;
  t.after(() => {
    for (const [key, value] of Object.entries(prior)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(home, { recursive: true, force: true });
    rmSync(userHome, { recursive: true, force: true });
  });
  return home;
}

function sse(events) {
  return new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(''), {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

/** Run a turn against scripted replies; returns every body sent and the last `done`. */
async function run(provider, request, replies) {
  const original = globalThis.fetch;
  const bodies = [];
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.includes('oauth2.googleapis.com/token')) {
      return new Response(JSON.stringify({ access_token: 't', expires_in: 3600 }), { status: 200 });
    }
    bodies.push(JSON.parse(init.body));
    return replies[Math.min(bodies.length, replies.length) - 1]();
  };
  let done = null;
  try {
    for await (const event of provider.stream({ messages: [{ role: 'user', content: 'hi' }], ...request })) {
      if (event.type === 'done') done = event;
      if (event.type === 'error') throw new Error(`turn failed: ${event.error?.message ?? event.message}`);
    }
  } finally {
    globalThis.fetch = original;
  }
  return { bodies, done };
}

/* ---------- the order ---------- */

test('the system prompt goes from what changes least to what changes most', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'aida-cache-skills-'));
  mkdirSync(join(dir, 'notes'));
  // It asks for the shell: a ticked skill narrows the tools to what it names,
  // and the working directory is only said when the shell is on the table.
  writeFileSync(join(dir, 'notes', 'skill.json'), JSON.stringify({ surfaces: ['chat'], tools: ['run_shell'] }));
  writeFileSync(join(dir, 'notes', 'SKILL.md'), 'Write tidy notes.');
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const agent = await startTestAgent({ shellMode: 'auto', skills: {} });
  t.after(() => agent.close());
  agent.ctx.skills = loadSkills(dir);
  agent.ctx.shells = fakeShells(['powershell']);
  const provider = {
    name: 'stub', type: 'stub', model: 'stub-1', supportsTools: true,
    describe: () => ({ model: 'stub-1', stream: true, effort: null, thinking: null, cache: 'test', cacheMarkers: ['stable', 'end'] }),
    async *stream() {},
  };
  agent.ctx.providers = { size: 1, default: provider, resolve: () => provider, list: () => [] };

  const s = agent.ctx.sessions.create();
  // Tasks off (on in a new conversation, D394): the clock they add is not what this measures.
  agent.ctx.sessions.update(s.id, { skills: ['notes'], shortMemory: 'we looked at C: earlier', autoTasks: false });
  agent.ctx.sessions.setLongMemory('the user prefers PowerShell 7');

  const res = await agent.fetch('/chat/preview', {
    method: 'POST',
    headers: { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ provider: 'stub', sessionId: s.id, system: 'Mine.' }),
  });
  const body = await res.json();

  const at = (text) => body.system.indexOf(text);
  assert.ok(at('Mine.') === 0, "the caller's text leads");
  assert.ok(at('Mine.') < at('Write tidy notes.'), 'then the skills');
  assert.ok(at('Write tidy notes.') < at('## Working directory'), 'then the working directory');
  assert.ok(at('## Working directory') < at('What AIDA remembers'), 'then memory, which changes on every edit');
  assert.ok(at('What AIDA remembers') < at('Conversation so far'), 'and the summary, which changes on every compaction, last');

  assert.deepEqual(body.systemParts.map((p) => [p.label, p.stable]), [
    ['instruction', true],
    ['skills', true],
    ['working directory', true],
    ['memory', false],
    ['conversation so far', false],
  ]);
  assert.equal(body.systemParts.map((p) => p.text).join('\n\n'), body.system, 'the parts are the system text, nothing else');
  assert.equal(body.parameters.cache, 'test');
});

test('a turn hands the provider the same parts, so Claude can mark the stable one', async (t) => {
  const agent = await startTestAgent({ shellMode: 'off', skills: {} });
  t.after(() => agent.close());
  let asked = null;
  const provider = {
    name: 'stub', type: 'stub', model: 'stub-1', supportsTools: true,
    async *stream(request) {
      asked = request;
      yield { type: 'text', text: 'ok' };
      yield { type: 'done', stopReason: 'end_turn' };
    },
  };
  agent.ctx.providers = { size: 1, default: provider, resolve: () => provider, list: () => [] };
  const s = agent.ctx.sessions.create();
  agent.ctx.sessions.update(s.id, { shortMemory: 'we looked at C: earlier', autoTasks: false });

  const res = await agent.fetch('/chat', {
    method: 'POST',
    headers: { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ provider: 'stub', sessionId: s.id, system: 'Mine.', messages: [{ role: 'user', content: 'hi' }] }),
  });
  await res.text();
  // Whatever skills apply here, the instruction leads, the summary is last,
  // and nothing stable comes after something that changes.
  const labels = asked.systemParts.map((p) => p.label);
  assert.equal(labels[0], 'instruction');
  assert.equal(labels.at(-1), 'conversation so far');
  const flags = asked.systemParts.map((p) => p.stable);
  assert.deepEqual(flags, [...flags].sort((a, b) => Number(b) - Number(a)), 'stable parts first');
  assert.equal(asked.systemParts.map((p) => p.text).join('\n\n'), asked.system, 'and the string beside them is the same text');
});

/* ---------- Claude ---------- */

function claudeSignedIn(t, record = {}) {
  const home = isolated(t);
  saveSub('claude', {
    refreshToken: 'r-fixture',
    accessToken: 'a-fixture',
    expiresAt: Date.now() + 3_600_000,
    email: 'fixture@example.test',
    emailFrom: emailFingerprint('r-fixture'),
    models: ['claude-opus-5'],
    limits: { 'claude-opus-5': { contextTokens: 1_000_000, maxOutputTokens: 128_000 } },
    ...record,
  }, { home });
  return createClaudeSubProvider({ config: { home } });
}

const PARTS = [
  { label: 'instruction', text: 'You are AIDA.', stable: true },
  { label: 'skills', text: '## Skill: notes', stable: true },
  { label: 'memory', text: '## What AIDA remembers\n\nPowerShell 7', stable: false },
];

test('Claude marks the end of the stable system part, five minutes, no scope', () => {
  assert.deepEqual(systemBlocks(PARTS), [
    { type: 'text', text: 'You are AIDA.\n\n## Skill: notes', cache_control: { type: 'ephemeral' } },
    { type: 'text', text: '## What AIDA remembers\n\nPowerShell 7' },
  ]);
  assert.deepEqual(systemBlocks(PARTS.slice(2)), [{ type: 'text', text: PARTS[2].text }], 'no stable part, no marker');
  assert.equal(systemBlocks([]), null);
});

test('Claude sends the billing line, the stable block with its breakpoint, then memory, and one breakpoint at the end', async (t) => {
  const claude = claudeSignedIn(t);
  const reply = () => sse([
    { type: 'message_start', message: { usage: { input_tokens: 10, cache_read_input_tokens: 900, cache_creation_input_tokens: 40 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok' } },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } },
    { type: 'message_stop' },
  ]);
  const { bodies } = await run(claude, { system: PARTS.map((p) => p.text).join('\n\n'), systemParts: PARTS, effort: 'none' }, [reply]);
  const body = bodies[0];
  assert.deepEqual(body.system, [
    { type: 'text', text: CLAUDE_BILLING_HEADER },
    { type: 'text', text: 'You are AIDA.\n\n## Skill: notes', cache_control: { type: 'ephemeral' } },
    { type: 'text', text: '## What AIDA remembers\n\nPowerShell 7' },
  ]);
  assert.deepEqual(body.cache_control, { type: 'ephemeral' }, 'the end of the request, as before');
  const ttl = JSON.stringify(body).match(/"ttl"|"scope"/g);
  assert.equal(ttl, null, 'no ttl and no scope anywhere');

  const shown = claude.describe();
  assert.deepEqual(shown.cacheMarkers, ['stable', 'end']);
  assert.match(shown.cache, /5m/);
});

test('an hour, when the conversation chose it: ttl "1h" on both breakpoints, and Overview says so (D306)', async (t) => {
  const claude = claudeSignedIn(t);
  assert.deepEqual(claude.options.cacheTtls, ['5m', '1h'], 'offered, so the panel shows the switch');
  const reply = () => sse([{ type: 'message_stop' }]);
  const { bodies } = await run(claude, { system: PARTS.map((p) => p.text).join('\n\n'), systemParts: PARTS, effort: 'none', cacheTtl: '1h' }, [reply]);
  const body = bodies[0];
  assert.deepEqual(body.system[1].cache_control, { type: 'ephemeral', ttl: '1h' }, 'the stable prefix');
  assert.deepEqual(body.cache_control, { type: 'ephemeral', ttl: '1h' }, 'the end of the request: the same length, so the two never mix');
  assert.equal(JSON.stringify(body).match(/"scope"/g), null);
  assert.deepEqual(systemBlocks(PARTS, '1h')[0].cache_control, { type: 'ephemeral', ttl: '1h' });
  assert.deepEqual(systemBlocks(PARTS, '5m')[0].cache_control, { type: 'ephemeral' }, '5m is the default, sent with no ttl');
  const shown = claude.describe({ cacheTtl: '1h' });
  assert.match(shown.cache, /^ephemeral 1h · /);
  assert.equal(shown.cacheTtl, '1h');
  assert.equal(claude.describe().cacheTtl, '5m');
});

test('Claude keeps a read of 0, and how much of a write was for an hour (D461)', async (t) => {
  const claude = claudeSignedIn(t);
  const reply = () => sse([
    { type: 'message_start', message: { usage: { input_tokens: 3, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 5000, cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 5000 } } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok' } },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 7 } },
    { type: 'message_stop' },
  ]);
  const { done } = await run(claude, { system: 'x', systemParts: PARTS, effort: 'none', cacheTtl: '1h' }, [reply]);
  assert.equal(done.usage.cache_read_input_tokens, 0, 'a miss is said, not left out');
  assert.equal(done.usage.cache_creation_input_tokens, 5000);
  assert.deepEqual(done.usage.cache_creation, { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 5000 });
  assert.equal(done.usage.prompt_tokens, 5003, 'the whole prompt, as before');
});

test('Claude, asked by a gateway caller with a plain system string, sends it as it came', async (t) => {
  const claude = claudeSignedIn(t);
  const reply = () => sse([{ type: 'message_stop' }]);
  const { bodies } = await run(claude, { system: 'Caller text.', effort: 'none' }, [reply]);
  assert.deepEqual(bodies[0].system, [
    { type: 'text', text: CLAUDE_BILLING_HEADER },
    { type: 'text', text: 'Caller text.' },
  ]);
});

/* ---------- Codex ---------- */

function codexSignedIn(t, record = {}) {
  const home = isolated(t);
  saveSub('codex', {
    refreshToken: 'r-fixture',
    accessToken: 'head.payload.sig',
    models: ['gpt-6-luna'],
    limits: { 'gpt-6-luna': { contextTokens: 272_000, maxOutputTokens: 64_000 } },
    ...record,
  }, { home });
  return createCodexProvider({ config: { home } });
}

const responsesRound = ({ call = false, cached, write = 0, input = 1000, command = 'dir' }) => () => sse([
  ...(call ? [
    { type: 'response.output_item.added', item: { type: 'function_call', id: `fc_${command}`, call_id: `c_${command}`, name: 'run_shell', arguments: JSON.stringify({ command }) } },
    { type: 'response.output_item.done', item: { type: 'function_call', id: `fc_${command}`, call_id: `c_${command}`, name: 'run_shell', arguments: JSON.stringify({ command }) } },
  ] : [{ type: 'response.output_text.delta', delta: 'ok' }]),
  // The plural name, as codex.exe's own ResponseCompletedUsage has it.
  { type: 'response.completed', response: { usage: { input_tokens: input, input_tokens_details: { cached_tokens: cached, cache_write_tokens: write }, output_tokens: 5, total_tokens: input + 5 } } },
]);

test('Codex reads its cache from input_tokens_details, and banks it across a turn', async (t) => {
  const codex = codexSignedIn(t);
  const { bodies, done } = await run(codex, {
    sessionId: 'c-abc',
    tools: [{ name: 'run_shell', description: 'Run.', input_schema: { type: 'object', properties: {} } }],
    executeTool: async () => ({ content: 'files' }),
  }, [
    responsesRound({ call: true, cached: 0, write: 900 }),
    responsesRound({ cached: 900, input: 1100 }),
  ]);
  assert.equal(bodies.length, 2, 'a tool round, then the answer');
  assert.equal(bodies[0].prompt_cache_key, promptCacheKeyFor('c-abc'), 'a UUIDv7 made from the conversation (D283)');
  assert.equal(bodies[1].prompt_cache_key, promptCacheKeyFor('c-abc'), 'the same key on every round');

  const u = done.usage;
  assert.equal(u.cache_read_input_tokens, 900, 'the last round, under the name the gateway reads');
  assert.equal(u.prompt_tokens, 1100, 'the whole prompt, cache included, as OpenAI counts it');
  assert.equal(u.turnCached, 900);
  assert.equal(u.turnCacheWrite, 900);
  assert.equal(u.turnPrompt, 2100);
  assert.equal(codex.describe().cache, 'prompt_cache_key = UUIDv7 of the conversation');
});

test("Codex compacts against its model's own window, not a flat 1,050,000", async (t) => {
  // A 4,000-token window and results of ~2,500 tokens: past half by the third
  // round, so the oldest result is condensed before the fourth request (D278).
  const codex = codexSignedIn(t, { limits: { 'gpt-6-luna': { contextTokens: 4_000, maxOutputTokens: 1_000 } } });
  const { bodies } = await run(codex, {
    model: 'gpt-6-luna',
    tools: [{ name: 'run_shell', description: 'Run.', input_schema: { type: 'object', properties: {} } }],
    executeTool: async () => ({ content: 'line of output '.repeat(700) }),
  }, [
    responsesRound({ call: true, cached: 0, command: 'one' }),
    responsesRound({ call: true, cached: 0, command: 'two' }),
    responsesRound({ call: true, cached: 0, command: 'three' }),
    responsesRound({ cached: 0 }),
  ]);
  const outputs = bodies[3].input.filter((item) => item.type === 'function_call_output').map((item) => item.output);
  assert.equal(outputs.length, 3);
  assert.match(outputs[0], /characters not kept/, 'the oldest result was condensed');
  assert.doesNotMatch(outputs[2], /characters not kept/, 'the newest is whole');
});

test("Codex sends the key on the conversation's record when the turn hands it one", async (t) => {
  // The record is what was sent: a valid key already there is kept and sent,
  // even one not made here (D283).
  const codex = codexSignedIn(t);
  const stored = '01a03dd8-6433-7e61-addc-63bc0058f9bf';
  const { bodies } = await run(codex, { sessionId: 'c-abc', promptCacheKey: stored }, [responsesRound({ cached: 0 })]);
  assert.equal(bodies[0].prompt_cache_key, stored);
});

test('Codex sends no cache key without a conversation', async (t) => {
  const codex = codexSignedIn(t);
  const { bodies } = await run(codex, {}, [responsesRound({ cached: 0 })]);
  assert.equal('prompt_cache_key' in bodies[0], false);
});

test('Codex on an API key finishes its turn, sends the key, and reads its cache', async (t) => {
  // The bank sat inside the subscription branch, so this path threw a
  // ReferenceError as its first round finished.
  const codex = codexSignedIn(t, { accessToken: undefined, apiKey: 'sk-fixture' });
  const reply = () => sse([
    { choices: [{ delta: { content: 'ok' } }] },
    { choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 1000, completion_tokens: 2, prompt_tokens_details: { cached_tokens: 768 } } },
  ]);
  const { bodies, done } = await run(codex, { sessionId: 'c-key' }, [reply]);
  assert.equal(bodies[0].prompt_cache_key, promptCacheKeyFor('c-key'));
  assert.ok(done, 'the turn ended with done, not a thrown error');
  assert.equal(done.usage.cache_read_input_tokens, 768);
  assert.equal(done.usage.turnCached, 768);
});

/* ---------- Antigravity ---------- */

test('Antigravity reports what Google served from its cache, inside the prompt it already counted', async (t) => {
  forgetAccess();
  const home = isolated(t);
  saveSub('antigravity', { refreshToken: 'r' }, { home });
  setSubModels('antigravity', ['gemini-3.8-flash-low'], { home });
  setSubLimits('antigravity', { 'gemini-3.8-flash-low': { maxOutputTokens: 65_536, thinkingBudget: 1000, supportsThinking: true } }, { home });
  const ag = createAntigravityProvider({ config: { home } });
  const reply = () => sse([{
    response: {
      candidates: [{ content: { role: 'model', parts: [{ text: 'ok' }] }, finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: 43_864, candidatesTokenCount: 42, cachedContentTokenCount: 14_722 },
    },
  }]);
  const { done } = await run(ag, {}, [reply]);
  assert.equal(done.usage.prompt_tokens, 43_864, 'the prompt as Google counts it, cache included');
  assert.equal(done.usage.cache_read_input_tokens, 14_722);
  assert.equal(ag.describe().cache, 'implicit prefix match');
});

/* ---------- Overview ---------- */

test('Overview names the cache, and draws the parts in order with the breakpoints', () => {
  const js = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  const fn = (name) => {
    const at = js.indexOf(`function ${name}(`);
    return js.slice(at, js.indexOf('\n}\n', at) + 2);
  };
  const parameterLines = new Function(`${fn('parameterLines')}; return parameterLines;`)();
  assert.match(parameterLines({ model: 'm', cache: 'ephemeral 5m · end of stable system, end of request' }), /^cache: ephemeral 5m/m);
  assert.match(parameterLines({ model: 'm' }), /^cache: none sent$/m, 'said even when nothing asks for it');

  const render = fn('renderSentBody');
  assert.match(render, /blocks\.push\(\[`system · \$\{part\.label\}`, part\.text\]\)/);
  assert.match(render, /markers\.includes\('stable'\)\) blocks\.push\(\['◆ cache breakpoint · end of stable system', ''\]\)/);
  assert.match(render, /markers\.includes\('end'\)\) blocks\.push\(\['◆ cache breakpoint · end of request', ''\]\)/);
});
