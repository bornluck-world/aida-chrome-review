import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startTestAgent } from './helpers.js';
import {
  normalizeBaseUrl, validateEndpoint, MIN_MAX_TOKENS, DEFAULT_MAX_TOKENS,
} from '../src/providers/endpoints.js';

/**
 * Endpoints added from Models → API (D251): any OpenAI-compatible
 * `/chat/completions` with a Bearer key, named and added from the panel.
 *
 * Against a fake that behaves the way such a gateway was described: it checks
 * the key, it streams `reasoning` before `content`, and a `max_tokens` too
 * small for its reasoning ends in `length` with nothing said. No real endpoint
 * is named anywhere in this file.
 */

const KEY = 'test-key-0000';
const MODEL = 'Some-Model-7B';
const json = { 'content-type': 'application/json' };

/** A minimal OpenAI-compatible server. Needs 300 tokens to think before it answers. */
async function fakeGateway(t) {
  const seen = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : null;
      seen.push({ path: req.url, auth: req.headers.authorization ?? null, body });
      if (req.headers.authorization !== `Bearer ${KEY}`) {
        res.writeHead(401, json);
        return res.end(JSON.stringify({ error: { message: 'invalid api key' } }));
      }
      if (req.url !== '/gw/v1/chat/completions') {
        res.writeHead(404, json);
        return res.end(JSON.stringify({ error: { message: `no route ${req.url}` } }));
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const frame = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`);
      frame({ choices: [{ index: 0, delta: { role: 'assistant', reasoning: 'The user wants a confirmation.' } }] });
      if ((body?.max_tokens ?? 0) < 300) {
        frame({ choices: [{ index: 0, delta: {}, finish_reason: 'length' }] });
      } else {
        frame({ choices: [{ index: 0, delta: { content: 'Received, loud and clear.' } }] });
        frame({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 12, completion_tokens: 20 } });
      }
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => server.close(r)));
  const base = `http://127.0.0.1:${server.address().port}/gw/v1`;
  return { base, seen };
}

/** An agent whose keys, endpoints and ticks all live in one throwaway home. */
async function agentIn(t, home) {
  const previous = process.env.AIDA_HOME;
  const own = home ?? mkdtempSync(join(tmpdir(), 'aida-endpoints-'));
  process.env.AIDA_HOME = own;
  const agent = await startTestAgent({ home: own });
  t.after(async () => {
    await agent.close();
    if (previous === undefined) delete process.env.AIDA_HOME;
    else process.env.AIDA_HOME = previous;
    if (!home) rmSync(own, { recursive: true, force: true });
  });
  return { agent, home: own };
}

const bearer = (agent) => ({ authorization: `Bearer ${agent.token}` });
const post = (agent, path, body) => agent.fetch(path, {
  method: 'POST', headers: { ...json, ...bearer(agent) }, body: JSON.stringify(body),
});
const providers = async (agent) => (await (await agent.fetch('/providers', { headers: bearer(agent) })).json()).providers;

/* ---------- what a person types ---------- */

test('a pasted URL is reduced to the base the adapter appends to', () => {
  assert.equal(normalizeBaseUrl('https://gw.example/model/v1/'), 'https://gw.example/model/v1');
  assert.equal(normalizeBaseUrl(' https://gw.example/model/v1/chat/completions '), 'https://gw.example/model/v1');
  assert.equal(normalizeBaseUrl('https://gw.example/v1/chat/completions/?x=1#y'), 'https://gw.example/v1');
  assert.throws(() => normalizeBaseUrl('gw.example/v1'), { code: 'invalid_url' });
  assert.throws(() => normalizeBaseUrl('ftp://gw.example/v1'), { code: 'invalid_url' });
  assert.throws(() => normalizeBaseUrl('https://user:secret@gw.example/v1'), { code: 'invalid_url' },
    'a key typed into the URL is refused rather than stored in the clear');
});

test('the form is checked the way the handover describes the backend', () => {
  const ok = validateEndpoint({ name: 'My-GW', baseUrl: 'https://gw.example/v1', model: MODEL });
  assert.equal(ok.name, 'my-gw');
  assert.equal(ok.record.maxTokens, DEFAULT_MAX_TOKENS, 'the 16,384 default when left empty');
  assert.equal(ok.record.contextTokens, undefined);

  assert.throws(() => validateEndpoint({ name: 'gw', baseUrl: 'https://gw.example', model: MODEL, maxTokens: MIN_MAX_TOKENS - 1 }),
    { code: 'invalid_max_tokens' }, 'below 256 a reasoning model is cut off before it answers');
  assert.throws(() => validateEndpoint({ name: 'gw', baseUrl: 'https://gw.example', model: MODEL, maxTokens: 4096, contextTokens: 2048 }),
    { code: 'invalid_context' });
  assert.throws(() => validateEndpoint({ name: 'has space', baseUrl: 'https://gw.example', model: MODEL }), { code: 'invalid_name' });
  assert.throws(() => validateEndpoint({ name: 'gw', baseUrl: 'https://gw.example', model: 'two words' }), { code: 'invalid_model' });
  assert.throws(() => validateEndpoint({ name: 'openrouter', baseUrl: 'https://gw.example', model: MODEL }), { code: 'name_taken' },
    'a catalogue name would be resolved to the catalogue\'s URL instead');
  assert.throws(() => validateEndpoint({ name: 'mine', baseUrl: 'https://gw.example', model: MODEL }, { taken: new Set(['mine']) }),
    { code: 'name_taken' });
});

/* ---------- Test ---------- */

test('Test sends a real message and shows the reply, reasoning included', async (t) => {
  const gw = await fakeGateway(t);
  const { agent, home } = await agentIn(t);

  const res = await post(agent, '/endpoints/test', {
    baseUrl: `${gw.base}/chat/completions`, key: KEY, model: MODEL,
  });
  const body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.equal(body.ok, true);
  assert.equal(body.reply, 'Received, loud and clear.');
  assert.equal(body.reasoned, true, 'the reasoning field was read, not dropped');
  assert.equal(body.truncated, false);

  const sent = gw.seen.at(-1);
  assert.equal(sent.path, '/gw/v1/chat/completions', 'a pasted full path is not doubled');
  assert.equal(sent.auth, `Bearer ${KEY}`);
  assert.equal(sent.body.model, MODEL);
  assert.ok(sent.body.max_tokens >= MIN_MAX_TOKENS && sent.body.max_tokens <= 1024, `max_tokens ${sent.body.max_tokens}`);

  assert.equal(existsSync(join(home, 'endpoints.json')), false, 'a test saves nothing');
  assert.equal(existsSync(join(home, 'keys', 'endpoint-test')), false);
});

test('Test says so when the model ran out of tokens before answering', async (t) => {
  const gw = await fakeGateway(t);
  const { agent } = await agentIn(t);
  // 256 passes the form, and this fake needs 300 to think: the test request is
  // capped at the endpoint's own max, so it stops mid-thought with nothing said
  // — a 200 that a bare "ok" would have called working.
  const res = await post(agent, '/endpoints/test', { baseUrl: gw.base, key: KEY, model: MODEL, maxTokens: 256 });
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(gw.seen.at(-1).body.max_tokens, 256);
  assert.equal(body.ok, true);
  assert.equal(body.reply, '');
  assert.equal(body.reasoned, true);
  assert.equal(body.truncated, true, 'cut off is told apart from answered');

  const refused = await post(agent, '/endpoints/test', { baseUrl: gw.base, key: KEY, model: MODEL, maxTokens: 100 });
  assert.equal(refused.status, 400, 'below the floor is refused before anything is sent');
});

test('a wrong key fails Test with the endpoint\'s reason and saves nothing', async (t) => {
  const gw = await fakeGateway(t);
  const { agent, home } = await agentIn(t);
  const res = await post(agent, '/endpoints/test', { baseUrl: gw.base, key: 'wrong', model: MODEL });
  const body = await res.json();
  assert.equal(res.status, 502);
  assert.equal(body.ok, false);
  assert.match(body.detail, /invalid api key|401/i);
  assert.equal(existsSync(join(home, 'endpoints.json')), false);
});

/* ---------- Add ---------- */

test('adding stores the URL in .aida, the key 0600 beside the others, and never touches config.json', async (t) => {
  const gw = await fakeGateway(t);
  const { agent, home } = await agentIn(t);
  const configBefore = existsSync(agent.ctx.config.configFile) ? readFileSync(agent.ctx.config.configFile, 'utf8') : null;

  const res = await post(agent, '/endpoints', { name: 'gw', baseUrl: gw.base, key: KEY, model: MODEL, maxTokens: 8192 });
  const body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.equal(body.usable, true);

  const stored = JSON.parse(readFileSync(join(home, 'endpoints.json'), 'utf8'));
  assert.equal(stored.endpoints.gw.baseUrl, gw.base);
  assert.equal(stored.endpoints.gw.maxTokens, 8192);
  assert.ok(!JSON.stringify(stored).includes(KEY), 'the key is not in the endpoints file');
  assert.equal(readFileSync(join(home, 'keys', 'gw'), 'utf8').trim(), KEY);
  // NTFS ignores the mode bits; on Windows the directory is locked by restrictToOwner instead (D191).
  if (process.platform !== 'win32') {
    assert.equal(statSync(join(home, 'endpoints.json')).mode & 0o777, 0o600);
    assert.equal(statSync(join(home, 'keys', 'gw')).mode & 0o777, 0o600);
  }

  const configAfter = existsSync(agent.ctx.config.configFile) ? readFileSync(agent.ctx.config.configFile, 'utf8') : null;
  assert.equal(configAfter, configBefore, 'config.json is tracked in git; the URL must never reach it');

  const row = (await providers(agent)).find((p) => p.name === 'gw');
  assert.equal(row.ok, true);
  assert.equal(row.type, 'openai-compat');
  assert.deepEqual(row.selected, [MODEL], 'offered in Chat at once — it was added for this model');
  assert.equal(row.endpoint.host, new URL(gw.base).host);
  assert.equal(row.endpoint.maxTokens, 8192);
  assert.equal(row.baseUrl, undefined, 'the path stays in .aida; the list shows the host only');
  assert.deepEqual(row.key, { present: true, source: 'file' });
  assert.ok(!JSON.stringify(row).includes(KEY));
});

test('a chat turn through an added endpoint streams its answer at the stated max_tokens', async (t) => {
  const gw = await fakeGateway(t);
  const { agent } = await agentIn(t);
  await post(agent, '/endpoints', { name: 'gw', baseUrl: gw.base, key: KEY, model: MODEL });

  const provider = agent.ctx.providers.resolve('gw');
  let text = '';
  let thinking = '';
  for await (const e of provider.stream({ messages: [{ role: 'user', content: 'hello' }] })) {
    if (e.type === 'text') text += e.text;
    if (e.type === 'thinking') thinking += e.text;
    if (e.type === 'error') assert.fail(e.message);
  }
  assert.equal(text, 'Received, loud and clear.');
  assert.equal(thinking, 'The user wants a confirmation.');
  assert.equal(gw.seen.at(-1).body.max_tokens, DEFAULT_MAX_TOKENS,
    'the output cap is the one typed, not the adapter\'s 4,096 fallback');
});

test('an added endpoint is still there after a restart', async (t) => {
  const gw = await fakeGateway(t);
  const home = mkdtempSync(join(tmpdir(), 'aida-endpoints-restart-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));

  const first = await agentIn(t, home);
  await post(first.agent, '/endpoints', { name: 'gw', baseUrl: gw.base, key: KEY, model: MODEL });

  const second = await agentIn(t, home);
  const row = (await providers(second.agent)).find((p) => p.name === 'gw');
  assert.equal(row?.ok, true, 'read back from .aida/endpoints.json by a fresh process');
});

test('an endpoint cannot take a name already in use', async (t) => {
  const gw = await fakeGateway(t);
  const { agent } = await agentIn(t);
  assert.equal((await post(agent, '/endpoints', { name: 'gw', baseUrl: gw.base, key: KEY, model: MODEL })).status, 200);

  const again = await post(agent, '/endpoints', { name: 'gw', baseUrl: gw.base, key: KEY, model: MODEL });
  assert.equal(again.status, 400);
  assert.equal((await again.json()).error, 'name_taken');

  for (const name of ['openrouter', 'claude']) {
    const res = await post(agent, '/endpoints', { name, baseUrl: gw.base, key: KEY, model: MODEL });
    assert.equal(res.status, 400, name);
  }
  assert.equal((await post(agent, '/endpoints', { name: 'nokey', baseUrl: gw.base, key: '', model: MODEL })).status, 400);
});

test('choosing an endpoint\'s model does not write it into config.json', async (t) => {
  const gw = await fakeGateway(t);
  const { agent } = await agentIn(t);
  await post(agent, '/endpoints', { name: 'gw', baseUrl: gw.base, key: KEY, model: MODEL });
  const before = existsSync(agent.ctx.config.configFile) ? readFileSync(agent.ctx.config.configFile, 'utf8') : null;

  const res = await post(agent, '/providers/gw/model', { model: MODEL });
  assert.equal(res.status, 200);
  const after = existsSync(agent.ctx.config.configFile) ? readFileSync(agent.ctx.config.configFile, 'utf8') : null;
  assert.equal(after, before,
    'an entry with no baseUrl there would shadow the stored endpoint and break it on the next start');
});

/* ---------- Remove ---------- */

test('removing an endpoint takes its record, its key and its tick with it', async (t) => {
  const gw = await fakeGateway(t);
  const { agent, home } = await agentIn(t);
  await post(agent, '/endpoints', { name: 'gw', baseUrl: gw.base, key: KEY, model: MODEL });

  const res = await agent.fetch('/endpoints/gw', { method: 'DELETE', headers: bearer(agent) });
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(readFileSync(join(home, 'endpoints.json'), 'utf8')).endpoints, {});
  assert.equal(existsSync(join(home, 'keys', 'gw')), false);
  assert.equal((await providers(agent)).some((p) => p.name === 'gw'), false, 'gone, not left as a broken row');
  assert.throws(() => agent.ctx.providers.resolve('gw'));
});

test('only an endpoint can be removed this way', async (t) => {
  const { agent } = await agentIn(t);
  const res = await agent.fetch('/endpoints/openrouter', { method: 'DELETE', headers: bearer(agent) });
  assert.equal(res.status, 404);
  assert.equal((await res.json()).error, 'not_an_endpoint');
  assert.ok((await providers(agent)).some((p) => p.name === 'openrouter'), 'a catalogued provider is untouched');
});

test('the endpoint routes need the bearer token', async (t) => {
  const { agent } = await agentIn(t);
  const res = await agent.fetch('/endpoints', { method: 'POST', headers: json, body: '{}' });
  assert.equal(res.status, 401);
});

/* ---------- the extension's half ---------- */

/**
 * The real client, against the real agent: `agent-client.js` imported as the
 * worker imports it, with only `chrome.storage` stood in for — so the paths,
 * methods and field names the panel sends are the ones the routes read.
 */
async function clientFor(agent) {
  const port = Number(new URL(agent.base).port);
  const stored = { port: String(port), token: agent.token };
  globalThis.chrome = {
    storage: { local: {
      get: async (keys) => Object.fromEntries((keys ?? Object.keys(stored)).filter((k) => k in stored).map((k) => [k, stored[k]])),
      set: async (patch) => { Object.assign(stored, patch); },
      remove: async (k) => { delete stored[k]; },
    } },
    runtime: { id: 'test' },
  };
  return import('../../extension/lib/agent-client.js');
}

test('the extension client tests, adds and removes an endpoint through the real routes', async (t) => {
  const gw = await fakeGateway(t);
  const { agent, home } = await agentIn(t);
  const client = await clientFor(agent);
  t.after(() => { delete globalThis.chrome; });

  const form = { name: 'gw', baseUrl: gw.base, key: KEY, model: MODEL, maxTokens: undefined, contextTokens: 131_072 };
  const tested = await client.testEndpoint({ ...form, somethingElse: 'not sent' });
  assert.equal(tested.ok, true);
  assert.equal(tested.reply, 'Received, loud and clear.');
  assert.equal('somethingElse' in gw.seen.at(-1).body, false);

  const added = await client.addEndpoint(form);
  assert.equal(added.usable, true);
  assert.equal(JSON.parse(readFileSync(join(home, 'endpoints.json'), 'utf8')).endpoints.gw.contextTokens, 131_072);

  await assert.rejects(client.addEndpoint(form), (err) => err.code === 'name_taken' || /name_taken/.test(err.message));

  await client.removeEndpoint('gw');
  assert.equal(existsSync(join(home, 'keys', 'gw')), false);
});

/**
 * The panel's form helpers, lifted and run (D139): `panel.js` cannot be
 * imported, so each function is cut out by name and executed.
 */
function lift(name, scope) {
  const source = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  const at = source.indexOf(`function ${name}(`);
  assert.ok(at >= 0, `${name} is in panel.js`);
  const end = source.indexOf('\n}\n', at) + 2;
  return new Function(...Object.keys(scope), `${source.slice(at, end)}\nreturn ${name};`)(...Object.values(scope));
}

test('the form sends empty numbers as absent, so the agent\'s defaults apply', () => {
  const values = {
    endpointName: ' Company GPT ', endpointUrl: ' https://gw.example/v1 ', endpointKey: ' k ', endpointModel: ' M ',
    endpointMaxTokens: '', endpointContext: '128000', endpointHeaders: ' {"X-Tenant": "acme"} ',
  };
  const el = (id) => (id === 'endpointTools' ? { checked: false } : { value: values[id] });
  const endpointFields = lift('endpointFields', { el });
  assert.deepEqual(endpointFields(), {
    label: 'Company GPT', baseUrl: 'https://gw.example/v1', key: 'k', model: 'M', maxTokens: undefined, contextTokens: 128000,
    tools: false, headers: '{"X-Tenant": "acme"}',
  });
});

test('the form names what is missing before it sends anything', () => {
  const endpointMissing = lift('endpointMissing', {});
  assert.equal(endpointMissing({ label: 'gw', baseUrl: 'u', key: 'k', model: 'm' }), null);
  assert.equal(endpointMissing({ label: 'gw', baseUrl: '', key: '', model: 'm' }), 'Enter the API URL, the API key.');
  assert.equal(endpointMissing({ label: '', baseUrl: 'u', key: 'k', model: 'm' }), 'Enter a name.');
  assert.equal(endpointMissing({ label: 'gw', baseUrl: 'u', key: '', model: 'm' }, true), null,
    'an edit has no key field; the stored key is used');
  assert.equal(endpointMissing({ label: 'gw', baseUrl: '', key: '', model: 'm' }, true), 'Enter the API URL.');
});

/* ---------- Edit (D253) ---------- */

const put = (agent, path, body) => agent.fetch(path, {
  method: 'PUT', headers: { ...json, ...bearer(agent) }, body: JSON.stringify(body),
});

test('tool calls are on for an added endpoint unless unticked', async (t) => {
  const gw = await fakeGateway(t);
  const { agent } = await agentIn(t);
  await post(agent, '/endpoints', { name: 'on', baseUrl: gw.base, key: KEY, model: MODEL });
  await post(agent, '/endpoints', { name: 'off', baseUrl: gw.base, key: KEY, model: MODEL, tools: false });
  assert.equal(agent.ctx.providers.resolve('on').supportsTools, true);
  assert.equal(agent.ctx.providers.resolve('off').supportsTools, false);
  const rows = await providers(agent);
  assert.equal(rows.find((p) => p.name === 'on').endpoint.tools, true);
  assert.equal(rows.find((p) => p.name === 'off').endpoint.tools, false);
});

test('an endpoint stored before tool calls were recorded has them on', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'aida-endpoints-old-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const { writeFileSync } = await import('node:fs');
  writeFileSync(join(home, 'endpoints.json'), JSON.stringify({
    v: 1, endpoints: { old: { baseUrl: 'https://gw.example/v1', model: MODEL, maxTokens: 4096 } },
  }));
  const { agent } = await agentIn(t, home);
  assert.equal(agent.ctx.config.providers.old.models[0].tools, true);
});

test('the edit form reads an endpoint back whole, without its key', async (t) => {
  const gw = await fakeGateway(t);
  const { agent } = await agentIn(t);
  await post(agent, '/endpoints', { name: 'gw', baseUrl: gw.base, key: KEY, model: MODEL, maxTokens: 8192, contextTokens: 131_072 });

  const res = await agent.fetch('/endpoints/gw', { headers: bearer(agent) });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body, {
    name: 'gw', label: null, baseUrl: gw.base, model: MODEL, maxTokens: 8192, contextTokens: 131_072, tools: true,
    headers: null,
  });
  assert.ok(!JSON.stringify(body).includes(KEY));

  const limits = await agent.fetch('/endpoints/limits', { headers: bearer(agent) });
  assert.equal((await limits.json()).minMaxTokens, MIN_MAX_TOKENS, 'not swallowed as an endpoint name');
  assert.equal((await agent.fetch('/endpoints/openrouter', { headers: bearer(agent) })).status, 404);
  assert.equal((await agent.fetch('/endpoints/gw')).status, 401, 'the full URL needs the token');
});

test('editing changes the URL, model, limits and tool calls, and never the key', async (t) => {
  const gw = await fakeGateway(t);
  const { agent, home } = await agentIn(t);
  await post(agent, '/endpoints', { name: 'gw', baseUrl: 'https://wrong.example/v1', key: KEY, model: 'old-model' });
  const configBefore = existsSync(agent.ctx.config.configFile) ? readFileSync(agent.ctx.config.configFile, 'utf8') : null;

  const res = await put(agent, '/endpoints/gw', {
    baseUrl: `${gw.base}/chat/completions`, model: MODEL, maxTokens: 2048, contextTokens: 65_536, tools: false,
    key: 'a-key-sent-here-is-ignored',
  });
  const body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.equal(body.usable, true);

  const stored = JSON.parse(readFileSync(join(home, 'endpoints.json'), 'utf8')).endpoints.gw;
  assert.equal(stored.baseUrl, gw.base, 'normalised as an add is');
  assert.equal(stored.model, MODEL);
  assert.equal(stored.maxTokens, 2048);
  assert.equal(stored.contextTokens, 65_536);
  assert.equal(stored.tools, false);
  assert.ok(stored.addedAt, 'still the endpoint that was added, not a new one');
  assert.equal(readFileSync(join(home, 'keys', 'gw'), 'utf8').trim(), KEY, 'the key is changed from its own dialog');

  const row = (await providers(agent)).find((p) => p.name === 'gw');
  assert.deepEqual(row.selected, [MODEL], 'the tick follows the renamed model');
  assert.equal(agent.ctx.providers.resolve('gw').supportsTools, false);

  // The edited endpoint is the one Chat now talks to.
  let text = '';
  for await (const e of agent.ctx.providers.resolve('gw').stream({ messages: [{ role: 'user', content: 'hi' }] })) {
    if (e.type === 'text') text += e.text;
  }
  assert.equal(text, 'Received, loud and clear.');
  assert.equal(gw.seen.at(-1).body.max_tokens, 2048);
  assert.equal(gw.seen.at(-1).auth, `Bearer ${KEY}`);

  const configAfter = existsSync(agent.ctx.config.configFile) ? readFileSync(agent.ctx.config.configFile, 'utf8') : null;
  assert.equal(configAfter, configBefore);
});

test('an edit is checked as an add is, and only an endpoint can be edited', async (t) => {
  const gw = await fakeGateway(t);
  const { agent, home } = await agentIn(t);
  await post(agent, '/endpoints', { name: 'gw', baseUrl: gw.base, key: KEY, model: MODEL });

  const bad = await put(agent, '/endpoints/gw', { baseUrl: gw.base, model: MODEL, maxTokens: 10 });
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).error, 'invalid_max_tokens');
  assert.equal(JSON.parse(readFileSync(join(home, 'endpoints.json'), 'utf8')).endpoints.gw.maxTokens, DEFAULT_MAX_TOKENS,
    'a refused edit changes nothing');

  const same = await put(agent, '/endpoints/gw', { baseUrl: gw.base, model: MODEL });
  assert.equal(same.status, 200, 'its own name is not "taken"');

  const other = await put(agent, '/endpoints/openrouter', { baseUrl: gw.base, model: MODEL });
  assert.equal(other.status, 404);
  assert.equal((await other.json()).error, 'not_an_endpoint');
});

test('Test on the edit form uses the stored key', async (t) => {
  const gw = await fakeGateway(t);
  const { agent, home } = await agentIn(t);
  await post(agent, '/endpoints', { name: 'gw', baseUrl: gw.base, key: KEY, model: MODEL });

  const res = await post(agent, '/endpoints/test', { name: 'gw', baseUrl: gw.base, model: MODEL });
  const body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.equal(gw.seen.at(-1).auth, `Bearer ${KEY}`);

  // A catalogued provider with a key of its own, which must not be lent out:
  // this route would send it to whatever URL the form holds.
  const { mkdirSync, writeFileSync } = await import('node:fs');
  mkdirSync(join(home, 'keys'), { recursive: true });
  writeFileSync(join(home, 'keys', 'openrouter'), KEY);
  const stranger = await post(agent, '/endpoints/test', { name: 'openrouter', baseUrl: gw.base, model: MODEL });
  assert.equal(stranger.status, 400, 'only an added endpoint lends its key to a test');
  assert.equal((await stranger.json()).error, 'invalid_key');
});

test('the extension client reads and edits an endpoint through the real routes, sending no key', async (t) => {
  const gw = await fakeGateway(t);
  const { agent, home } = await agentIn(t);
  const client = await clientFor(agent);
  t.after(() => { delete globalThis.chrome; });
  await client.addEndpoint({ name: 'gw', baseUrl: gw.base, key: KEY, model: MODEL });

  const got = await client.getEndpoint('gw');
  assert.equal(got.baseUrl, gw.base);

  const updated = await client.updateEndpoint({ ...got, maxTokens: 4096, tools: false, key: 'not sent' });
  assert.equal(updated.usable, true);
  const stored = JSON.parse(readFileSync(join(home, 'endpoints.json'), 'utf8')).endpoints.gw;
  assert.equal(stored.maxTokens, 4096);
  assert.equal(stored.tools, false);
  assert.equal(readFileSync(join(home, 'keys', 'gw'), 'utf8').trim(), KEY);
});
