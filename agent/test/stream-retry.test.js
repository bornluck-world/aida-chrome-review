import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { saveSub, setSubModels, setSubLimits } from '../src/subs/store.js';
import { createClaudeSubProvider } from '../src/providers/claude.js';
import { createAntigravityProvider } from '../src/providers/antigravity.js';
import { createCodexProvider } from '../src/providers/codex.js';
import { createOpenAICompatProvider } from '../src/providers/openai-compat.js';
import { forgetAccess as forgetAntigravity } from '../src/subs/antigravity/auth.js';
import { forgetAccess as forgetClaude, emailFingerprint } from '../src/subs/claude/auth.js';
import {
  OVERLOAD_WAITS_MS, OVERLOAD_ATTEMPTS, MAX_ATTEMPTS,
  streamFailureKind, streamRetryWait, streamFailureCode, streamFailureMessage, waitForStatus,
} from '../src/providers/rate-limit.js';
import { fallbackReason, asEvents } from '../src/routes/chat.js';

/**
 * Failures inside a stream are asked again (D457): Codex's `response.failed`
 * saying overloaded, Claude's SSE `error` event, a Gemini error frame, an
 * OpenRouter error chunk, a stream that broke — while the round has shown
 * nothing. An overload waits 5 s, 10 s, 15 s; a broken stream 0.4 s, 2 s.
 */

/** The overload ladder at 1 ms for the provider tests, put back afterwards. */
function quickOverloads(t) {
  const real = [...OVERLOAD_WAITS_MS];
  OVERLOAD_WAITS_MS.splice(0, real.length, ...real.map(() => 1));
  t.after(() => OVERLOAD_WAITS_MS.splice(0, OVERLOAD_WAITS_MS.length, ...real));
}

function isolated(t) {
  const home = mkdtempSync(join(tmpdir(), 'aida-stream-retry-'));
  const userHome = mkdtempSync(join(tmpdir(), 'aida-stream-retry-user-'));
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

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const sse = (events) => new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(''), {
  status: 200, headers: { 'content-type': 'text/event-stream' },
});
/** A 200 whose body breaks before a single frame. */
const broken = () => new Response(new ReadableStream({ start(c) { c.error(new TypeError('terminated')); } }), {
  status: 200, headers: { 'content-type': 'text/event-stream' },
});

async function run(provider, request, script, model) {
  const original = globalThis.fetch;
  let sent = 0;
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (/oauth\/token|oauth2\.googleapis\.com\/token/.test(u)) {
      return json(200, { access_token: 'fresh', refresh_token: 'r-fixture', expires_in: 3600 });
    }
    if (u.includes('/api/oauth/profile')) return json(200, { account: { email: 'fixture@example.test' } });
    if (!model.test(u)) throw new Error(`unexpected fetch ${u}`);
    sent += 1;
    return script[Math.min(sent, script.length) - 1]();
  };
  const events = [];
  let thrown = null;
  try {
    for await (const event of provider.stream({ messages: [{ role: 'user', content: 'hi' }], effort: 'none', ...request })) {
      events.push(event);
    }
  } catch (err) {
    thrown = err;
  } finally {
    globalThis.fetch = original;
  }
  return { sent, events, thrown };
}
const text = (events) => events.filter((e) => e.type === 'text').map((e) => e.text).join('');
const retries = (events) => events.filter((e) => e.type === 'retrying');

/* ---------- the rule ---------- */

test('what a stream failure is: overloaded, limited, broken, or not worth asking again', () => {
  const kinds = {
    overloaded: [
      { code: 'server_is_overloaded' }, { code: 'slow_down' }, { code: 'overloaded_error' },
      { code: 'UNAVAILABLE', status: 503 }, { code: 'server_error' }, { code: 'api_error' },
      { status: 529 }, { status: 500 }, { code: 'backend_error', message: 'Our servers are currently overloaded. Please try again later.' },
    ],
    limited: [{ code: 'rate_limit_exceeded' }, { status: 429 }],
    dropped: [{ code: 'connection_failed', dropped: true }, { code: 'empty_response', dropped: true }],
    null: [
      { code: 'context_length_exceeded' }, { code: 'insufficient_quota' }, { code: 'usage_limit_reached' },
      { code: 'invalid_request_error' }, { code: 'invalid_prompt' }, { code: 'content_filter' },
      { code: 'server_error', message: 'Your credit balance is too low' }, {},
    ],
  };
  for (const [kind, failures] of Object.entries(kinds)) {
    for (const f of failures) assert.equal(String(streamFailureKind(f)), kind, JSON.stringify(f));
  }
});

test('an overload waits 5 s, 10 s, 15 s and is asked four times; a broken stream 0.4 s, 2 s and three', () => {
  const over = { code: 'server_is_overloaded' };
  assert.deepEqual([0, 1, 2, 3].map((a) => streamRetryWait(over, a)?.ms ?? null), [5_000, 10_000, 15_000, null]);
  assert.equal(OVERLOAD_ATTEMPTS, 4);
  const drop = { dropped: true };
  assert.deepEqual([0, 1, 2].map((a) => streamRetryWait(drop, a)?.ms ?? null), [400, 2_000, null]);
  assert.equal(MAX_ATTEMPTS, 3);
  assert.equal(streamRetryWait({ code: 'context_length_exceeded' }, 0), null, 'never asked again');
  // The HTTP ladders: a 503 or 529 is an overload too.
  assert.equal(waitForStatus({ status: 503, headers: new Headers() }, 0).ms, 5_000);
  assert.equal(waitForStatus({ status: 529, headers: new Headers() }, 2).ms, 15_000);
  assert.equal(waitForStatus({ status: 502, headers: new Headers() }, 0).ms, 400);
  assert.equal(waitForStatus({ status: 429, headers: new Headers() }, 0).ms, 15_000);
  assert.equal(waitForStatus(null, 0).ms, 400, 'a connection that never landed');
});

test('a stream failure ends with a code the fallback hears, and words that say what happened', () => {
  assert.equal(streamFailureCode({ code: 'server_is_overloaded' }), 'overloaded');
  assert.equal(streamFailureCode({ code: 'rate_limit_exceeded' }), 'rate_limited');
  assert.equal(streamFailureCode({ code: 'empty_response', dropped: true }), 'empty_response');
  assert.equal(streamFailureCode({ code: 'context_length_exceeded' }), 'context_length_exceeded');
  assert.match(streamFailureMessage('Codex', { code: 'server_is_overloaded', message: 'busy' }, { tries: 4 }), /^Codex is overloaded, still after 4 tries — try again shortly\. \(busy\)$/);
  assert.match(streamFailureMessage('Claude', { code: 'overloaded_error', message: 'Overloaded' }, { spoke: true }), /stopped mid-reply — send again/);
  assert.equal(streamFailureMessage('Codex', { code: 'context_length_exceeded', message: 'too long' }), 'Codex: too long (context_length_exceeded)');
});

test('the chat moves to its fallback on an overload given up on, and hears a thrown one too', async () => {
  assert.equal(fallbackReason({ type: 'error', code: 'overloaded' }), 'overloaded');
  assert.equal(fallbackReason({ type: 'rate_limited', waitMs: 1 }), 'rate_limited');
  assert.equal(fallbackReason({ type: 'retrying', kind: 'overloaded' }), null, 'not while its own retries run');
  assert.equal(fallbackReason({ type: 'error', code: 'backend_error' }), null);
  const err = Object.assign(new Error('busy'), { code: 'overloaded' });
  const events = [];
  for await (const e of asEvents((async function* () { yield { type: 'retrying' }; throw err; })())) events.push(e);
  assert.deepEqual(events.map((e) => [e.type, e.code]), [['retrying', undefined], ['error', 'overloaded']]);
  assert.equal(events[1].thrown, err, 'the original, to throw on when nothing moves');
  const aborted = Object.assign(new Error('Stream aborted.'), { code: 'aborted' });
  await assert.rejects(async () => { for await (const _ of asEvents((async function* () { throw aborted; })())); }, aborted);
});

/* ---------- Codex ---------- */

function codexSignedIn(t) {
  const home = isolated(t);
  saveSub('codex', {
    refreshToken: 'r-fixture',
    accessToken: 'head.payload.sig',
    models: ['gpt-6-luna'],
    limits: { 'gpt-6-luna': { contextTokens: 272_000, maxOutputTokens: 64_000 } },
  }, { home });
  return createCodexProvider({ config: { home } });
}
const codexModel = /backend-api\/codex\/responses/;
const codexOk = () => sse([
  { type: 'response.output_text.delta', delta: 'ok' },
  { type: 'response.completed', response: { usage: { input_tokens: 5, output_tokens: 1, total_tokens: 6 } } },
]);
const codexOverloaded = () => sse([{
  type: 'response.failed',
  response: { error: { code: 'server_is_overloaded', message: 'Our servers are currently overloaded. Please try again later.' } },
}]);

test('Codex asks again when the stream says it is overloaded, which used to end the turn', async (t) => {
  quickOverloads(t);
  const { sent, events } = await run(codexSignedIn(t), {}, [codexOverloaded, codexOverloaded, codexOk], codexModel);
  assert.equal(sent, 3);
  assert.equal(text(events), 'ok');
  assert.deepEqual(retries(events).map((e) => [e.kind, e.attempt]), [['overloaded', 1], ['overloaded', 2]]);
  assert.match(retries(events)[0].message, /overloaded/);
  assert.equal(events.some((e) => e.type === 'error'), false);
});

test('Codex gives up after four overloads, with a code the fallback moves on', async (t) => {
  quickOverloads(t);
  const { sent, events } = await run(codexSignedIn(t), {}, [codexOverloaded], codexModel);
  assert.equal(sent, OVERLOAD_ATTEMPTS);
  const error = events.at(-1);
  assert.equal(error.type, 'error');
  assert.equal(error.code, 'overloaded');
  assert.match(error.message, /overloaded, still after 4 tries/);
});

test('Codex does not ask again once the round has shown text, and does not ask again a fatal failure', async (t) => {
  quickOverloads(t);
  const spoke = () => sse([
    { type: 'response.output_text.delta', delta: 'half' },
    { type: 'response.failed', response: { error: { code: 'server_error', message: 'boom' } } },
  ]);
  const midway = await run(codexSignedIn(t), {}, [spoke, codexOk], codexModel);
  assert.equal(midway.sent, 1, 'the text would be said twice');
  assert.match(midway.events.at(-1).message, /stopped mid-reply — send again/);

  const tooLong = () => sse([{ type: 'response.failed', response: { error: { code: 'context_length_exceeded', message: 'too long' } } }]);
  const fatal = await run(codexSignedIn(t), {}, [tooLong, codexOk], codexModel);
  assert.equal(fatal.sent, 1);
  assert.equal(fatal.events.at(-1).code, 'context_length_exceeded', 'as it was before (D434)');
});

test('Codex asks again a stream that broke before its first word', async (t) => {
  const { sent, events } = await run(codexSignedIn(t), {}, [broken, codexOk], codexModel);
  assert.equal(sent, 2);
  assert.equal(text(events), 'ok');
  assert.deepEqual(retries(events).map((e) => [e.kind, e.waitMs]), [['dropped', 400]]);
});

test('Codex asks again a later round of its own tool loop, though an earlier round spoke', async (t) => {
  quickOverloads(t);
  const call = () => sse([
    { type: 'response.output_text.delta', delta: 'looking. ' },
    { type: 'response.output_item.added', item: { type: 'function_call', id: 'fc1', call_id: 'c1', name: 'probe', arguments: '' } },
    { type: 'response.output_item.done', item: { type: 'function_call', id: 'fc1', call_id: 'c1', name: 'probe', arguments: '{}' } },
    { type: 'response.completed', response: { usage: { input_tokens: 5, output_tokens: 1, total_tokens: 6 } } },
  ]);
  let ran = 0;
  const { sent, events } = await run(codexSignedIn(t), {
    tools: [{ name: 'probe', description: 'probe', input_schema: { type: 'object', properties: {} } }],
    executeTool: async () => { ran += 1; return { content: 'probed' }; },
  }, [call, codexOverloaded, codexOk], codexModel);
  assert.equal(ran, 1, 'the tool ran once');
  assert.equal(sent, 3, 'round two asked again');
  assert.equal(text(events), 'looking. ok');
  assert.equal(events.some((e) => e.type === 'error'), false);
});

/* ---------- Claude ---------- */

function claudeSignedIn(t) {
  const home = isolated(t);
  forgetClaude();
  saveSub('claude', {
    refreshToken: 'r-fixture',
    accessToken: 'a-fixture',
    expiresAt: Date.now() + 3_600_000,
    email: 'fixture@example.test',
    emailFrom: emailFingerprint('r-fixture'),
    models: ['claude-opus-5', 'claude-haiku-4-5-20251001'],
    limits: { 'claude-opus-5': { contextTokens: 1_000_000, maxOutputTokens: 128_000 } },
  }, { home });
  return createClaudeSubProvider({ config: { home } });
}
const claudeModel = /\/v1\/messages/;
const claudeOk = () => sse([
  { type: 'message_start', message: { usage: { input_tokens: 5 } } },
  { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok' } },
  { type: 'content_block_stop', index: 0 },
  { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } },
  { type: 'message_stop' },
]);
const claudeOverloaded = () => sse([
  { type: 'message_start', message: { usage: { input_tokens: 5 } } },
  { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } },
]);

test('Claude reads the SSE error event and asks again an overload, which used to end as an empty reply', async (t) => {
  quickOverloads(t);
  const { sent, events } = await run(claudeSignedIn(t), {}, [claudeOverloaded, claudeOk], claudeModel);
  assert.equal(sent, 2);
  assert.equal(text(events), 'ok');
  assert.deepEqual(retries(events).map((e) => e.kind), ['overloaded']);
  const done = events.filter((e) => e.type === 'done');
  assert.equal(done.length, 1, 'one reply, not an empty one and then another');
});

test('Claude says an overload that outlasts its tries, rather than ending in silence', async (t) => {
  quickOverloads(t);
  const { sent, events } = await run(claudeSignedIn(t), {}, [claudeOverloaded], claudeModel);
  assert.equal(sent, OVERLOAD_ATTEMPTS);
  assert.equal(events.at(-1).code, 'overloaded');
  assert.equal(events.some((e) => e.type === 'done'), false);
});

/* ---------- Antigravity ---------- */

function antigravitySignedIn(t) {
  const home = isolated(t);
  forgetAntigravity();
  saveSub('antigravity', { refreshToken: 'r' }, { home });
  setSubModels('antigravity', ['gemini-3.8-flash-low'], { home });
  setSubLimits('antigravity', { 'gemini-3.8-flash-low': { maxOutputTokens: 65_536, thinkingBudget: 1000, supportsThinking: true } }, { home });
  return createAntigravityProvider({ config: { home } });
}
const geminiModel = /streamGenerateContent/;
const geminiOk = () => sse([{
  response: {
    candidates: [{ content: { role: 'model', parts: [{ text: 'ok' }] }, finishReason: 'STOP' }],
    usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 1 },
  },
}]);
const geminiOverloaded = () => sse([{ error: { code: 503, status: 'UNAVAILABLE', message: 'The model is overloaded. Please try again later.' } }]);

test('Antigravity reads an error frame and asks again an overload', async (t) => {
  quickOverloads(t);
  const { sent, events } = await run(antigravitySignedIn(t), {}, [geminiOverloaded, geminiOk], geminiModel);
  assert.equal(sent, 2);
  assert.equal(text(events), 'ok');
  assert.deepEqual(retries(events).map((e) => e.kind), ['overloaded']);
});

test('Antigravity says an overload that outlasts its tries, and asks again a broken stream', async (t) => {
  quickOverloads(t);
  const out = await run(antigravitySignedIn(t), {}, [geminiOverloaded], geminiModel);
  assert.equal(out.sent, OVERLOAD_ATTEMPTS);
  assert.equal(out.events.at(-1).code, 'overloaded');
  const drop = await run(antigravitySignedIn(t), {}, [broken, geminiOk], geminiModel);
  assert.equal(drop.sent, 2);
  assert.equal(text(drop.events), 'ok');
});

/* ---------- OpenAI-compatible ---------- */

const compat = () => createOpenAICompatProvider({
  name: 'test', apiKey: 'k', config: { baseUrl: 'https://example.test/v1', model: 'm' },
});
const compatModel = /example\.test/;
const chunk = (d, finish = null) => ({ choices: [{ delta: d, finish_reason: finish }] });
const compatOk = () => sse([chunk({ content: 'ok' }, 'stop')]);
const compatOverloaded = () => sse([{ error: { code: 502, message: 'Upstream overloaded' }, choices: [{ delta: { content: '' }, finish_reason: 'error' }] }]);

test('the OpenAI-compatible adapter reads an error chunk and asks again an overload', async (t) => {
  quickOverloads(t);
  const { sent, events, thrown } = await run(compat(), {}, [compatOverloaded, compatOk], compatModel);
  assert.equal(thrown, null);
  assert.equal(sent, 2);
  assert.equal(text(events), 'ok');
  assert.deepEqual(retries(events).map((e) => e.kind), ['overloaded']);
});

test('the OpenAI-compatible adapter throws an overload that outlasts its tries, and asks again a broken stream', async (t) => {
  quickOverloads(t);
  const out = await run(compat(), {}, [compatOverloaded], compatModel);
  assert.equal(out.sent, OVERLOAD_ATTEMPTS);
  assert.equal(out.thrown?.code, 'overloaded');
  const drop = await run(compat(), {}, [broken, compatOk], compatModel);
  assert.equal(drop.thrown, null);
  assert.equal(drop.sent, 2);
  assert.equal(text(drop.events), 'ok');
});
