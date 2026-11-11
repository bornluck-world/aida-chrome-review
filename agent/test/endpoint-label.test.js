import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startTestAgent } from './helpers.js';
import {
  endpointIdFrom, cleanLabel, parseHeaders, HEADERS_MAX, LABEL_MAX,
} from '../src/providers/endpoints.js';
import { API_CATALOG } from '../src/providers/api-catalog.js';

/**
 * An endpoint's name and its custom headers (D377).
 *
 * The name is a label, free to change; the id is made from it once, at Add,
 * and is what the key file, the ticks and everything bound to the endpoint go
 * by. Custom headers are added to every request, and one named like AIDA's own
 * replaces it. No real endpoint is named anywhere in this file.
 */

const KEY = 'test-key-0000';
const MODEL = 'Some-Model-7B';
const json = { 'content-type': 'application/json' };
const SECRET = 'tenant-secret-value-1234';

/** An OpenAI-compatible fake that answers anyone and keeps every request's headers. */
async function fakeGateway(t) {
  const seen = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      seen.push({ path: req.url, headers: req.headers, raw: req.rawHeaders });
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const frame = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`);
      frame({ choices: [{ index: 0, delta: { role: 'assistant', content: 'ok' } }] });
      frame({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => server.close(r)));
  return { base: `http://127.0.0.1:${server.address().port}/v1`, seen };
}

async function agentIn(t) {
  const previous = process.env.AIDA_HOME;
  const home = mkdtempSync(join(tmpdir(), 'aida-endpoint-label-'));
  process.env.AIDA_HOME = home;
  const agent = await startTestAgent({ home });
  t.after(async () => {
    await agent.close();
    if (previous === undefined) delete process.env.AIDA_HOME;
    else process.env.AIDA_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  });
  return { agent, home };
}

const bearer = (agent) => ({ authorization: `Bearer ${agent.token}` });
const call = (agent, method, path, body) => agent.fetch(path, {
  method, headers: { ...json, ...bearer(agent) }, body: JSON.stringify(body),
});
const providers = async (agent) => (await (await agent.fetch('/providers', { headers: bearer(agent) })).json()).providers;
const stored = (home) => JSON.parse(readFileSync(join(home, 'endpoints.json'), 'utf8')).endpoints;
const ticks = (home) => JSON.parse(readFileSync(join(home, 'models.json'), 'utf8'));

/* ---------- the id ---------- */

test('the id is the name in lower case with dashes, cut at 40', () => {
  assert.equal(endpointIdFrom('Company GPT 5'), 'company-gpt-5');
  assert.equal(endpointIdFrom('My Gateway (prod)'), 'my-gateway-prod');
  assert.equal(endpointIdFrom('  --Ünïcödé--  '), 'unicode');
  const long = endpointIdFrom('a'.repeat(30) + ' ' + 'b'.repeat(30));
  assert.equal(long.length, 40);
  assert.match(long, /^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
});

test('a taken id gets -2, -3; a catalogue name counts as taken; nothing usable is endpoint-N', () => {
  assert.equal(endpointIdFrom('gw', new Set(['gw'])), 'gw-2');
  assert.equal(endpointIdFrom('gw', new Set(['gw', 'gw-2'])), 'gw-3');
  const preset = Object.keys(API_CATALOG)[0];
  assert.equal(endpointIdFrom(preset), `${preset}-2`);
  assert.equal(endpointIdFrom('公司模型'), 'endpoint-1');
  assert.equal(endpointIdFrom('!!!', new Set(['endpoint-1'])), 'endpoint-2');
  const full = 'x'.repeat(40);
  assert.equal(endpointIdFrom(full, new Set([full])), `${'x'.repeat(38)}-2`, 'the suffix fits inside 40');
});

test('the panel previews the same id the agent makes', () => {
  const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  const at = panelJs.indexOf('function endpointIdPreview(');
  assert.ok(at >= 0);
  const preview = new Function(`${panelJs.slice(at, panelJs.indexOf('\n}\n', at) + 2)}\nreturn endpointIdPreview;`)();
  const catalog = Object.keys(API_CATALOG);
  const cases = [
    ['Company GPT 5', []], ['gw', ['gw', 'gw-2']], ['公司模型', ['endpoint-1']], ['Ünïcödé', []],
    ['x'.repeat(40), ['x'.repeat(40)]], [catalog[0], []], ['a--b__c', []], ['', []],
  ];
  for (const [label, taken] of cases) {
    assert.equal(preview(label, new Set([...taken, ...catalog])), endpointIdFrom(label, new Set(taken)), label);
  }
});

/* ---------- the name ---------- */

test('a name is trimmed text up to 60 on one line; empty is none', () => {
  assert.equal(cleanLabel('  Company GPT  '), 'Company GPT');
  assert.equal(cleanLabel('   '), null);
  assert.equal(cleanLabel(undefined), null);
  assert.equal(cleanLabel('公司模型'), '公司模型');
  assert.throws(() => cleanLabel('x'.repeat(LABEL_MAX + 1)), { code: 'invalid_label' });
  assert.throws(() => cleanLabel('two\nlines'), { code: 'invalid_label' });
  assert.throws(() => cleanLabel(5), { code: 'invalid_label' });
});

/* ---------- custom headers ---------- */

test('custom headers: a JSON object of text, numbers kept as text, empty is none', () => {
  assert.deepEqual(parseHeaders('{"X-Tenant": "acme", "X-Version": 2}'), { 'X-Tenant': 'acme', 'X-Version': '2' });
  assert.deepEqual(parseHeaders({ Authorization: 'Basic abc' }), { Authorization: 'Basic abc' });
  assert.equal(parseHeaders(''), null);
  assert.equal(parseHeaders('  '), null);
  assert.equal(parseHeaders('{}'), null);
  assert.equal(parseHeaders(null), null);
});

test('custom headers: each thing that cannot go in a request is refused, by name', () => {
  const refused = (raw, pattern) => assert.throws(() => parseHeaders(raw), (err) => {
    assert.equal(err.code, 'invalid_headers');
    assert.match(err.message, pattern);
    return true;
  });
  refused('[1]', /a JSON object/);
  refused('"x"', /a JSON object/);
  refused('{"Bad Name": "x"}', /"Bad Name" is not a header name/);
  refused('{"Host": "x"}', /Host is set by the connection/);
  refused('{"Content-Length": "1"}', /Content-Length is set by the connection/);
  refused('{"X-A": "a", "x-a": "b"}', /x-a appears twice/);
  refused('{"X-A": {"b": 1}}', /X-A must be text/);
  refused('{"X-A": true}', /X-A must be text/);
  refused('{"X-A": "a\\r\\nX-B: b"}', /X-A must be printable ASCII on one line/);
  refused('{"X-A": "ü"}', /X-A must be printable ASCII/);
  refused(JSON.stringify(Object.fromEntries(Array.from({ length: HEADERS_MAX + 1 }, (_, i) => [`X-${i}`, 'v']))), /at most 20/);
  refused(JSON.stringify({ 'X-Big': 'v'.repeat(9000) }), /at most 8 KB/);
});

test('bad JSON is said without repeating what was typed, which can be a token', () => {
  assert.throws(() => parseHeaders(`{"X-Tenant": ${SECRET}}`), (err) => {
    assert.equal(err.message, 'Custom headers: not valid JSON.');
    assert.ok(!err.message.includes(SECRET));
    return true;
  });
});

/* ---------- through the routes ---------- */

test('Add makes the id from the name; the key, the tick and the provider all go by the id', async (t) => {
  const gw = await fakeGateway(t);
  const { agent, home } = await agentIn(t);
  const res = await call(agent, 'POST', '/endpoints', { label: 'Company GPT', baseUrl: gw.base, key: KEY, model: MODEL });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).name, 'company-gpt');
  assert.deepEqual(Object.keys(stored(home)), ['company-gpt']);
  assert.equal(stored(home)['company-gpt'].label, 'Company GPT');
  assert.ok(existsSync(join(home, 'keys', 'company-gpt')));
  assert.ok(JSON.stringify(ticks(home)).includes('company-gpt'));
  const row = (await providers(agent)).find((p) => p.name === 'company-gpt');
  assert.equal(row.label, 'Company GPT');

  const again = await call(agent, 'POST', '/endpoints', { label: 'Company GPT 2', baseUrl: gw.base, key: KEY, model: MODEL });
  assert.equal((await again.json()).name, 'company-gpt-2');
});

test('an older client that sends a name and no label adds as before, shown by its id', async (t) => {
  const gw = await fakeGateway(t);
  const { agent, home } = await agentIn(t);
  const res = await call(agent, 'POST', '/endpoints', { name: 'gw', baseUrl: gw.base, key: KEY, model: MODEL });
  assert.equal((await res.json()).name, 'gw');
  assert.equal('label' in stored(home).gw, false);
  assert.equal('label' in (await providers(agent)).find((p) => p.name === 'gw'), false);
});

test('a name another endpoint is shown by is refused, in any case, and nothing is saved', async (t) => {
  const gw = await fakeGateway(t);
  const { agent, home } = await agentIn(t);
  await call(agent, 'POST', '/endpoints', { label: 'Company GPT', baseUrl: gw.base, key: KEY, model: MODEL });
  await call(agent, 'POST', '/endpoints', { name: 'plain', baseUrl: gw.base, key: KEY, model: MODEL });

  for (const label of ['company gpt', 'PLAIN']) {
    const res = await call(agent, 'POST', '/endpoints', { label, baseUrl: gw.base, key: KEY, model: MODEL });
    assert.equal(res.status, 400, label);
    assert.equal((await res.json()).error, 'label_taken');
  }
  assert.deepEqual(Object.keys(stored(home)).sort(), ['company-gpt', 'plain']);
  const empty = await call(agent, 'POST', '/endpoints', { label: '  ', baseUrl: gw.base, key: KEY, model: MODEL });
  assert.equal((await empty.json()).error, 'invalid_label');
});

test('renaming changes only the name: the id, key, tick and binding stay', async (t) => {
  const gw = await fakeGateway(t);
  const { agent, home } = await agentIn(t);
  await call(agent, 'POST', '/endpoints', { label: 'Company GPT', baseUrl: gw.base, key: KEY, model: MODEL });
  await call(agent, 'POST', '/endpoints', { label: 'Other', baseUrl: gw.base, key: KEY, model: MODEL });
  const keyBefore = readFileSync(join(home, 'keys', 'company-gpt'), 'utf8');
  const ticksBefore = ticks(home);

  const res = await call(agent, 'PUT', '/endpoints/company-gpt', {
    label: 'Prod GPT', baseUrl: gw.base, model: MODEL, headers: '',
  });
  assert.equal(res.status, 200);
  assert.equal(stored(home)['company-gpt'].label, 'Prod GPT');
  assert.equal(readFileSync(join(home, 'keys', 'company-gpt'), 'utf8'), keyBefore);
  assert.deepEqual(ticks(home), ticksBefore);
  assert.equal((await providers(agent)).find((p) => p.name === 'company-gpt').label, 'Prod GPT');
  assert.ok(agent.ctx.providers.resolve('company-gpt'), 'still answers under its id');

  const clash = await call(agent, 'PUT', '/endpoints/company-gpt', { label: 'other', baseUrl: gw.base, model: MODEL });
  assert.equal((await clash.json()).error, 'label_taken');
  const own = await call(agent, 'PUT', '/endpoints/company-gpt', { label: 'PROD GPT', baseUrl: gw.base, model: MODEL });
  assert.equal(own.status, 200, 'its own name, in another case, is not a clash');

  const cleared = await call(agent, 'PUT', '/endpoints/company-gpt', { label: '', baseUrl: gw.base, model: MODEL });
  assert.equal(cleared.status, 200);
  assert.equal('label' in stored(home)['company-gpt'], false, 'shown by its id again');
});

test('an edit from an older client, with no name or headers, keeps both', async (t) => {
  const gw = await fakeGateway(t);
  const { agent, home } = await agentIn(t);
  await call(agent, 'POST', '/endpoints', {
    label: 'Company GPT', baseUrl: gw.base, key: KEY, model: MODEL, headers: '{"X-Tenant": "acme"}',
  });
  const res = await call(agent, 'PUT', '/endpoints/company-gpt', { name: 'company-gpt', baseUrl: gw.base, model: 'Other-Model' });
  assert.equal(res.status, 200);
  const record = stored(home)['company-gpt'];
  assert.equal(record.label, 'Company GPT');
  assert.deepEqual(record.headers, { 'X-Tenant': 'acme' });
  assert.equal(record.model, 'Other-Model');
});

test('the edit form reads the name and headers back; the list says only how many headers', async (t) => {
  const gw = await fakeGateway(t);
  const { agent } = await agentIn(t);
  await call(agent, 'POST', '/endpoints', {
    label: 'Company GPT', baseUrl: gw.base, key: KEY, model: MODEL, headers: `{"X-Tenant": "${SECRET}", "X-B": "b"}`,
  });
  const form = await (await agent.fetch('/endpoints/company-gpt', { headers: bearer(agent) })).json();
  assert.equal(form.label, 'Company GPT');
  assert.deepEqual(form.headers, { 'X-Tenant': SECRET, 'X-B': 'b' });

  const list = await providers(agent);
  assert.equal(list.find((p) => p.name === 'company-gpt').endpoint.headers, 2);
  assert.ok(!JSON.stringify(list).includes(SECRET), 'never in /providers');
});

test('bad headers on Add are refused with the reason, and nothing is saved', async (t) => {
  const gw = await fakeGateway(t);
  const { agent, home } = await agentIn(t);
  const res = await call(agent, 'POST', '/endpoints', {
    label: 'Company GPT', baseUrl: gw.base, key: KEY, model: MODEL, headers: '{"Host": "x"}',
  });
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.error, 'invalid_headers');
  assert.match(body.detail, /Host/);
  assert.equal(existsSync(join(home, 'endpoints.json')), false);
});

test('custom headers reach the endpoint on Test and on a chat turn', async (t) => {
  const gw = await fakeGateway(t);
  const { agent } = await agentIn(t);
  const headers = `{"X-Tenant": "${SECRET}", "X-Version": 2}`;

  const tested = await call(agent, 'POST', '/endpoints/test', { label: 'Company GPT', baseUrl: gw.base, key: KEY, model: MODEL, headers });
  assert.equal((await tested.json()).ok, true);
  assert.equal(gw.seen.at(-1).headers['x-tenant'], SECRET);
  assert.equal(gw.seen.at(-1).headers['x-version'], '2');
  assert.equal(gw.seen.at(-1).headers.authorization, `Bearer ${KEY}`, 'and the key, as before');

  await call(agent, 'POST', '/endpoints', { label: 'Company GPT', baseUrl: gw.base, key: KEY, model: MODEL, headers });
  const provider = agent.ctx.providers.resolve('company-gpt');
  for await (const e of provider.stream({ messages: [{ role: 'user', content: 'hello' }] })) {
    if (e.type === 'error') assert.fail(e.message);
  }
  assert.equal(gw.seen.at(-1).headers['x-tenant'], SECRET);
});

test('a custom header named like AIDA\'s own replaces it, in any case, and is sent once', async (t) => {
  const gw = await fakeGateway(t);
  const { agent } = await agentIn(t);
  await call(agent, 'POST', '/endpoints', {
    label: 'Company GPT', baseUrl: gw.base, key: KEY, model: MODEL,
    headers: '{"Authorization": "Basic dXNlcjpwYXNz", "Content-Type": "application/json; charset=utf-8"}',
  });
  const provider = agent.ctx.providers.resolve('company-gpt');
  for await (const e of provider.stream({ messages: [{ role: 'user', content: 'hello' }] })) {
    if (e.type === 'error') assert.fail(e.message);
  }
  const seen = gw.seen.at(-1);
  assert.equal(seen.headers.authorization, 'Basic dXNlcjpwYXNz');
  assert.equal(seen.headers['content-type'], 'application/json; charset=utf-8');
  const named = (n) => seen.raw.filter((h, i) => i % 2 === 0 && h.toLowerCase() === n).length;
  assert.equal(named('authorization'), 1);
  assert.equal(named('content-type'), 1);
});

/* ---------- the panel ---------- */

const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
const source = (name) => {
  let at = panelJs.indexOf(`\nfunction ${name}(`);
  if (at < 0) at = panelJs.indexOf(`\nasync function ${name}(`);
  assert.ok(at >= 0, `${name} is in panel.js`);
  return panelJs.slice(at + 1, panelJs.indexOf('\n}\n', at) + 2);
};
// The keys' set too (D380): `chatChoices` reads it for a key's kind.
const SUB_TYPES = [/^const SUB_TYPES = .*$/m, /^const KEY_TYPES = .*$/m].map((re) => panelJs.match(re)[0]).join('\n');

const CACHE = [
  { name: 'company-gpt', label: 'Prod GPT', type: 'openai-compat', model: MODEL, models: [{ id: MODEL }], selected: [MODEL], endpoint: { host: 'h', headers: 2 } },
  { name: 'plain', type: 'openai-compat', model: MODEL, models: [{ id: MODEL }], selected: [MODEL], endpoint: { host: 'h', headers: 0 } },
];

test('an endpoint is shown by its name in the picker, a saved choice and a reply\'s line; by its id with none', () => {
  const lifted = new Function('providerCache', `${SUB_TYPES}
${['subTypeOf', 'subProviderName', 'vendorModel', 'chatChoices', 'displayChoiceLabel', 'providerShown', 'stampWho'].map(source).join('\n')}
return { chatChoices, displayChoiceLabel, providerShown, stampWho };`)(CACHE);

  assert.equal(lifted.providerShown('company-gpt'), 'Prod GPT');
  assert.equal(lifted.providerShown('plain'), 'plain');
  assert.equal(lifted.providerShown('removed-one'), 'removed-one', 'a removed endpoint is its id again');

  const choices = lifted.chatChoices(CACHE);
  assert.deepEqual(choices.map((c) => [c.provider, c.label]), [
    ['company-gpt', `api · Prod GPT · ${MODEL}`],
    ['plain', `api · plain · ${MODEL}`],
  ], 'the value is still the id; only the words change');
  assert.equal(lifted.displayChoiceLabel(`company-gpt::${MODEL}`), `Prod GPT · ${MODEL}`);

  const cell = () => ({ textContent: '' });
  const t = { who: cell(), provider: cell(), model: cell(), effort: cell() };
  lifted.stampWho(t, { provider: 'company-gpt', model: MODEL });
  assert.equal(t.provider.textContent, 'Prod GPT');
  assert.equal(t.who.title, `Prod GPT · ${MODEL}`);
});

/** A small stand-in for the elements the endpoint form touches. */
function formScope() {
  const els = {};
  for (const id of ['endpointTitle', 'endpointCaption', 'endpointKeyRow', 'endpointSave', 'endpointName', 'endpointUrl',
    'endpointModel', 'endpointMaxTokens', 'endpointContext', 'endpointTools', 'endpointHeaders', 'endpointIdPreview',
    'endpointForm', 'endpointModal', 'endpointState']) {
    els[id] = {
      id, value: '', textContent: '', hidden: true, checked: false, className: '', focused: 0,
      replaceChildren() {}, reset() {}, focus() { this.focused += 1; },
    };
  }
  return els;
}

function liftForm(els, reply) {
  return new Function('el', 'document', 'send', 'MSG', 'notice', 'explainReply', 'providerCache', `
let endpointEditing = null;
${['endpointMode', 'endpointIdPreview', 'paintEndpointId', 'endpointState', 'providerShown', 'openEndpointDialog', 'openEndpointEditor'].map(source).join('\n')}
return { openEndpointDialog, openEndpointEditor, paintEndpointId };`)(
    (id) => els[id], { createElement: () => ({}) }, async () => reply, { ENDPOINT_GET: 'get' },
    () => {}, () => '', CACHE,
  );
}

test('adding previews the id under the name as it is typed, against the names already listed', () => {
  const els = formScope();
  const form = liftForm(els);
  form.openEndpointDialog();
  assert.equal(els.endpointIdPreview.textContent, '', 'nothing typed, nothing to preview');
  els.endpointName.value = 'Company GPT';
  form.paintEndpointId();
  assert.equal(els.endpointIdPreview.textContent, 'id: company-gpt-2', 'company-gpt is listed already');
  assert.equal(els.endpointKeyRow.hidden, false);
});

test('editing fills the name, or the id when it has none, and the headers; the id is shown fixed', async () => {
  const els = formScope();
  const form = liftForm(els, {
    ok: true,
    data: { name: 'company-gpt', label: 'Prod GPT', baseUrl: 'u', model: MODEL, headers: { 'X-Tenant': 'acme' } },
  });
  await form.openEndpointEditor('company-gpt');
  assert.equal(els.endpointName.value, 'Prod GPT');
  assert.equal(els.endpointTitle.textContent, 'Edit Prod GPT');
  assert.equal(els.endpointHeaders.value, '{\n  "X-Tenant": "acme"\n}');
  assert.equal(els.endpointIdPreview.textContent, 'id: company-gpt · fixed');
  assert.equal(els.endpointKeyRow.hidden, true);
  assert.equal(els.endpointName.focused, 1, 'the name is what an edit is likeliest to be for');

  const plain = formScope();
  await liftForm(plain, { ok: true, data: { name: 'plain', label: null, baseUrl: 'u', model: MODEL, headers: null } })
    .openEndpointEditor('plain');
  assert.equal(plain.endpointName.value, 'plain');
  assert.equal(plain.endpointHeaders.value, '');
});

test('the Models row says how many custom headers, never which', () => {
  const made = [];
  const document = {
    createElement: (tag) => {
      const n = { tag, textContent: '', title: '', className: '', classList: { add() {}, remove() {} }, append() {}, addEventListener() {} };
      made.push(n);
      return n;
    },
  };
  const endpointRow = new Function('document', 'send', 'MSG', 'showError', 'explainReply', 'loadProviders',
    `${source('endpointRow')}\nreturn endpointRow;`)(document, async () => ({}), {}, () => {}, () => '', () => {});
  endpointRow('company-gpt', CACHE[0]);
  assert.equal(made[1].textContent, 'Endpoint · h · 2 custom headers');
  assert.equal(made[2].title, 'Remove Prod GPT, its key and its URL');
  made.length = 0;
  endpointRow('plain', CACHE[1]);
  assert.equal(made[1].textContent, 'Endpoint · h');
});
