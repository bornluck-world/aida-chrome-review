import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { saveSub, setSubModels, setSubLimits } from '../src/subs/store.js';
import { createClaudeSubProvider } from '../src/providers/claude.js';
import { createAntigravityProvider } from '../src/providers/antigravity.js';
import { createCodexProvider } from '../src/providers/codex.js';
import { forgetAccess as forgetAntigravity } from '../src/subs/antigravity/auth.js';
import { forgetAccess as forgetClaude, emailFingerprint } from '../src/subs/claude/auth.js';
import { attemptsFor, MAX_ATTEMPTS, ONE_RETRY_STATUSES, OVERLOAD_ATTEMPTS } from '../src/providers/rate-limit.js';

/**
 * One retry rule for the Claude subscription and Antigravity (D279): the
 * shared ladder in `rate-limit.js`. Claude retried a 5xx and a limit and
 * nothing else; Antigravity retried a limit and nothing else; neither
 * retried a dropped connection; Claude's refresh on a 401 never ran; and
 * Claude's fallback to Haiku happened without a word.
 */

function isolated(t) {
  const home = mkdtempSync(join(tmpdir(), 'aida-retry-'));
  const userHome = mkdtempSync(join(tmpdir(), 'aida-retry-user-'));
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

const json = (status, body, headers = {}) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json', ...headers },
});
const sse = (events) => new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(''), {
  status: 200, headers: { 'content-type': 'text/event-stream' },
});

/**
 * Run a turn against a script of answers to the model endpoint. Token and
 * profile calls are answered here and counted apart. Returns what was sent,
 * every event, and the bearer of each model request.
 */
async function run(provider, request, script, { model = /\/v1\/messages|streamGenerateContent/ } = {}) {
  const original = globalThis.fetch;
  const sent = [];
  const bearers = [];
  let refreshes = 0;
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (/oauth\/token|oauth2\.googleapis\.com\/token/.test(u)) {
      refreshes += 1;
      return json(200, { access_token: `fresh-${refreshes}`, refresh_token: 'r-fixture', expires_in: 3600 });
    }
    if (u.includes('/api/oauth/profile')) return json(200, { account: { email: 'fixture@example.test' } });
    if (!model.test(u)) throw new Error(`unexpected fetch ${u}`);
    sent.push(JSON.parse(init.body));
    bearers.push(init.headers?.authorization);
    const step = script[Math.min(sent.length, script.length) - 1];
    return step();
  };
  const events = [];
  try {
    for await (const event of provider.stream({ messages: [{ role: 'user', content: 'hi' }], effort: 'none', ...request })) {
      events.push(event);
    }
  } finally {
    globalThis.fetch = original;
  }
  return { sent, events, bearers, refreshes: () => refreshes };
}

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

const claudeOk = () => sse([
  { type: 'message_start', message: { usage: { input_tokens: 5 } } },
  { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok' } },
  { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } },
  { type: 'message_stop' },
]);
const text = (events) => events.filter((e) => e.type === 'text').map((e) => e.text).join('');

test('Claude retries a 4xx, which it used to give up on at once', async (t) => {
  const claude = claudeSignedIn(t);
  const { sent, events } = await run(claude, {}, [() => json(400, { error: { message: 'odd' } }), claudeOk]);
  assert.equal(sent.length, 2);
  assert.equal(text(events), 'ok');
  assert.ok(events.some((e) => e.type === 'retrying' && e.status === 400));
});

test('Claude retries a dropped connection', async (t) => {
  const claude = claudeSignedIn(t);
  const { sent, events } = await run(claude, {}, [() => { throw new TypeError('fetch failed'); }, claudeOk]);
  assert.equal(sent.length, 2);
  assert.equal(text(events), 'ok');
  const retry = events.find((e) => e.type === 'retrying');
  assert.equal(retry.status, null, 'no status: nothing answered');
  assert.match(retry.message, /fetch failed/);
});

test('Claude refreshes its token on a 401 and sends again at once', async (t) => {
  const claude = claudeSignedIn(t);
  const { sent, bearers, events, refreshes } = await run(claude, {}, [() => json(401, { error: { message: 'expired' } }), claudeOk]);
  assert.equal(refreshes(), 1, 'the refresh ran — it never did before');
  assert.equal(sent.length, 2);
  assert.equal(bearers[0], 'Bearer a-fixture');
  assert.equal(bearers[1], 'Bearer fresh-1', 'with the new token');
  assert.equal(events.some((e) => e.type === 'retrying'), false, 'at once, not after a wait');
  assert.equal(text(events), 'ok');
});

test('Claude falls back to Haiku when its model stays limited, and says so', async (t) => {
  const claude = claudeSignedIn(t);
  // `Retry-After: 0` so the waits are the server's and the test is quick.
  const limited = () => json(429, { error: { message: 'rate limited' } }, { 'retry-after': '0' });
  const { sent, events } = await run(claude, { model: 'claude-opus-5' }, [limited, limited, limited, claudeOk]);
  assert.deepEqual(sent.map((b) => b.model), ['claude-opus-5', 'claude-opus-5', 'claude-opus-5', 'claude-haiku-4-5-20251001']);
  const fell = events.find((e) => e.type === 'model_fallback');
  assert.deepEqual({ from: fell.from, to: fell.to }, { from: 'claude-opus-5', to: 'claude-haiku-4-5-20251001' });
  assert.equal(text(events), 'ok');
});

test("Claude's last word on a limit names the model and no plan", async (t) => {
  const claude = claudeSignedIn(t);
  const limited = () => json(429, { error: { message: 'rate limited' } }, { 'retry-after': '0' });
  const { events } = await run(claude, { model: 'claude-opus-5' }, [limited]);
  const error = events.find((e) => e.type === 'error');
  assert.equal(error.code, 'rate_limited');
  assert.match(error.message, /did not clear after 3 attempts, on Haiku too/);
  assert.doesNotMatch(error.message, /Pro tier/);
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

const geminiOk = () => sse([{
  response: {
    candidates: [{ content: { role: 'model', parts: [{ text: 'ok' }] }, finishReason: 'STOP' }],
    usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 1 },
  },
}]);

test('Antigravity retries a 5xx and a dropped connection, which used to end the turn', async (t) => {
  const ag = antigravitySignedIn(t);
  const { sent, events } = await run(ag, {}, [
    // `Retry-After: 0`: a 503 is an overload now, and waits 5 s unless told otherwise (D457).
    () => json(503, { error: { message: 'unavailable' } }, { 'retry-after': '0' }),
    () => { throw new TypeError('fetch failed'); },
    geminiOk,
  ]);
  assert.equal(sent.length, 3);
  assert.equal(text(events), 'ok');
  assert.deepEqual(events.filter((e) => e.type === 'retrying').map((e) => e.status), [503, null]);
});

test('Antigravity refreshes its token on a 401 and sends again at once', async (t) => {
  const ag = antigravitySignedIn(t);
  const { sent, bearers, events, refreshes } = await run(ag, {}, [() => json(401, { error: { message: 'expired' } }), geminiOk]);
  assert.equal(sent.length, 2);
  assert.equal(refreshes(), 2, 'the first token, then a fresh one');
  assert.notEqual(bearers[1], bearers[0]);
  assert.equal(events.some((e) => e.type === 'retrying'), false);
  assert.equal(text(events), 'ok');
});

test('Antigravity does not wait out an exhausted quota', async (t) => {
  const ag = antigravitySignedIn(t);
  // `Retry-After: 0`, so a turn that did wait it out would fail here fast rather than time out.
  const { sent, events } = await run(ag, {}, [() => json(429, { error: { message: 'Resource has been exhausted (e.g. check quota). Quota exhausted for today.' } }, { 'retry-after': '0' })]);
  assert.equal(sent.length, 1, 'a daily quota is not a window a turn can wait through');
  assert.equal(events.find((e) => e.type === 'error').code, 'rate_limited');
});

/* ---------- the panel ---------- */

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

const codexOk = () => sse([
  { type: 'response.output_text.delta', delta: 'ok' },
  { type: 'response.completed', response: { usage: { input_tokens: 5, output_tokens: 1, total_tokens: 6 } } },
]);
const codexModel = /backend-api\/codex\/responses/;

test('Codex says each retry of a dropped connection, on the shared ladder', async (t) => {
  const codex = codexSignedIn(t);
  const dropped = () => { throw new TypeError('fetch failed'); };
  const { sent, events } = await run(codex, {}, [dropped, dropped, codexOk], { model: codexModel });
  assert.equal(sent.length, 3);
  assert.equal(text(events), 'ok');
  const retries = events.filter((e) => e.type === 'retrying');
  assert.deepEqual(retries.map((e) => [e.status, e.attempt, e.waitMs]), [[null, 1, 400], [null, 2, 2_000]]);
  assert.match(retries[0].message, /fetch failed/);
});

test('Codex gives up after three dropped connections', async (t) => {
  const codex = codexSignedIn(t);
  const { sent, events } = await run(codex, {}, [() => { throw new TypeError('fetch failed'); }], { model: codexModel });
  assert.equal(sent.length, MAX_ATTEMPTS);
  assert.equal(events.filter((e) => e.type === 'retrying').length, MAX_ATTEMPTS - 1);
  assert.equal(events.at(-1).code, 'connection_failed');
});

test('the panel names the model that answered after a fallback, and says why', () => {
  const js = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  const at = js.indexOf("case 'model_fallback': {");
  assert.ok(at > 0, 'the panel handles the event');
  const body = js.slice(at, js.indexOf('break;', at));
  assert.match(body, /turnModel = event\.to \?\? turnModel;/, 'the reply is saved under the model that answered');
  assert.match(body, /stampWho\(target\(\)/);
  assert.match(body, /stayed rate limited — answered by/);
});

/* ---------- 400, 404 and 422: one retry (D281) ---------- */

test('400, 404 and 422 get one retry; 503 and 529 four; everything else keeps the ladder', () => {
  assert.deepEqual([...ONE_RETRY_STATUSES], [400, 404, 422]);
  for (const status of [400, 404, 422]) assert.equal(attemptsFor(status), 2, `${status}: one retry`);
  // An overload passes in seconds: 5 s, 10 s, 15 s (D457).
  for (const status of [503, 529]) assert.equal(attemptsFor(status), OVERLOAD_ATTEMPTS, `${status}: the overload ladder`);
  for (const status of [401, 403, 408, 429, 500, 502, undefined, null]) {
    assert.equal(attemptsFor(status), MAX_ATTEMPTS, `${status}: the whole ladder`);
  }
});

test('Claude asks a 400 twice and stops; a 503 gets four', async (t) => {
  const claude = claudeSignedIn(t);
  const bad = await run(claude, {}, [() => json(400, { error: { message: 'malformed' } })]);
  assert.equal(bad.sent.length, 2, 'the first ask and one retry');
  assert.ok(bad.events.some((e) => e.type === 'error'));
  const down = await run(claudeSignedIn(t), {}, [() => json(503, { error: { message: 'unavailable' } }, { 'retry-after': '0' })]);
  assert.equal(down.sent.length, OVERLOAD_ATTEMPTS);
  assert.equal(down.events.at(-1).code, 'overloaded', 'what the chat\'s fallback moves on');
});

test('Antigravity asks a 404 twice and stops', async (t) => {
  const ag = antigravitySignedIn(t);
  const { sent, events } = await run(ag, {}, [() => json(404, { error: { message: 'no such model' } })]);
  assert.equal(sent.length, 2);
  assert.ok(events.some((e) => e.type === 'error'));
});

test('every adapter on the shared rule decides its last try with attemptsFor', () => {
  for (const file of ['claude', 'antigravity', 'openai-compat', 'anthropic', 'codex']) {
    const src = readFileSync(new URL(`../src/providers/${file}.js`, import.meta.url), 'utf8');
    assert.match(src, /attemptsFor\(/, `${file} uses the shared count`);
    assert.doesNotMatch(src, /const last = attempt >= MAX_ATTEMPTS - 1;/, `${file} no longer counts a status-carrying failure against MAX_ATTEMPTS`);
    assert.doesNotMatch(src, /if \(!wait \|\| attempt >= MAX_ATTEMPTS - 1\)/, `${file}: nor the Codex form of it`);
  }
});
