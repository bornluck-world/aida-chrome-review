import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { startTestAgent } from './helpers.js';
import { mcpResult, mcpTool, serveTurnTools, toolsGuide } from '../src/agy/tools.js';
import { RELAY } from '../src/agy/workspace.js';
import { createAgyProvider } from '../src/agy/provider.js';
import { saveSignedInElsewhere, setSubModels } from '../src/subs/store.js';

/**
 * D515: AIDA's tools for an `agy` turn, through a server of that turn's own
 * and the relay `agy` starts as MCP server `aida`. The fake `agy` calls them
 * as the real one does (start the declared server, list, call; refuse what
 * `--settings` does not allow).
 */
const FAKE = fileURLToPath(new URL('./fixtures/fake-agy.mjs', import.meta.url));
const userHome = mkdtempSync(join(tmpdir(), 'aida-agy-tools-user-'));
const stateFile = join(userHome, 'state.json');
const logFile = join(userHome, 'runs.jsonl');
const prior = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME, FAKE_AGY_STATE: process.env.FAKE_AGY_STATE };
process.env.USERPROFILE = userHome;
process.env.HOME = userHome;
process.env.FAKE_AGY_STATE = stateFile;
after(() => {
  for (const [key, value] of Object.entries(prior)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(userHome, { recursive: true, force: true });
});
const setState = (s = {}) => { writeFileSync(stateFile, JSON.stringify({ log: logFile, ...s })); writeFileSync(logFile, ''); };
const logged = () => readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));

function tempDir(t, prefix = 'aida-agy-tools-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('AIDA tools as MCP lists them, and results with their pictures', () => {
  assert.deepEqual(mcpTool({ name: 'add_memory', description: 'Add a line', input_schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } }), {
    name: 'add_memory', description: 'Add a line\n\nArguments, by these exact names: text (string, required).', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
  }, 'its arguments named, which agy\'s model otherwise guessed (D518)');
  assert.equal(toolsGuide([]), '');
  assert.equal(toolsGuide([{ name: 'schedule_task', input_schema: { type: 'object', properties: { kind: { enum: ['prompt', 'ping'] }, at: { type: 'string' } }, required: ['kind'] } }]),
    "# AIDA's tools\nCall these through call_mcp_tool with ServerName \"aida\", the ToolName below, and Arguments named exactly as listed:\n"
    + '- schedule_task: Arguments, by these exact names: kind ("prompt" | "ping", required); at (string).\n'
    + '- check_tool: Arguments, by these exact names: id (string, required).');
  assert.deepEqual(mcpTool({ name: 'x' }).inputSchema, { type: 'object', properties: {} });
  assert.deepEqual(mcpResult({ content: 'done' }), { content: [{ type: 'text', text: 'done' }], isError: false });
  assert.deepEqual(mcpResult({ content: [{ type: 'text', text: 'a' }, { type: 'image', mediaType: 'image/png', data: 'AAA' }], isError: true }), {
    content: [{ type: 'text', text: 'a' }, { type: 'image', data: 'AAA', mimeType: 'image/png' }], isError: true,
  });
  assert.deepEqual(mcpResult({ content: '{"status":"sent"}', images: [{ path: 'p.png', mediaType: 'image/jpeg', data: 'BBB' }] }).content, [
    { type: 'text', text: '{"status":"sent"}' }, { type: 'image', data: 'BBB', mimeType: 'image/jpeg' },
  ], 'ready_images: the pictures reach the model (measured: agy passes an MCP image on)');
  assert.deepEqual(mcpResult(null).content, [{ type: 'text', text: '' }]);
});

test("a turn's tool server answers only its token, only its tools, and closes with the turn", async () => {
  const calls = [];
  const served = await serveTurnTools({
    tools: [{ name: 'current_time', description: 'now', input_schema: { type: 'object', properties: {} } }],
    executeTool: async (call) => { calls.push(call); return { content: 'It is noon.' }; },
  });
  assert.match(served.url, /^http:\/\/127\.0\.0\.1:\d+$/);
  const post = (path, body, token = served.token) => fetch(`${served.url}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-aida-agy-turn': token }, body: JSON.stringify(body ?? {}) });
  assert.equal((await post('/tools', {}, 'wrong')).status, 403);
  assert.equal((await fetch(`${served.url}/tools`)).status, 403, 'GET, no token');
  assert.deepEqual((await (await post('/tools')).json()).tools.map((t) => t.name), ['current_time', 'check_tool'], 'its tools, and check_tool for a slow one');
  assert.deepEqual(await (await post('/call', { name: 'current_time', arguments: { tz: 'x' } })).json(), { content: [{ type: 'text', text: 'It is noon.' }], isError: false });
  assert.deepEqual(calls, [{ name: 'current_time', input: { tz: 'x' } }]);
  const unknown = await (await post('/call', { name: 'run_shell' })).json();
  assert.equal(unknown.isError, true, 'a tool this turn was not offered');
  assert.equal(calls.length, 1, 'and nothing ran');
  await served.close();
  await assert.rejects(post('/tools'), 'closed with the turn');
});

test('the provider: agy calls an AIDA tool through the relay; it runs in the turn, and is allowed by name for that run only', async (t) => {
  const home = tempDir(t);
  const workdir = join(tempDir(t, 'aida-agy-work-'), 'c');
  saveSignedInElsewhere('agy', { signedInBy: 'agy' }, { home });
  setSubModels('agy', ['gemini-4-hydrogen-low'], { home });
  const provider = createAgyProvider({ name: 'agy', config: { home, agentConfig: { agy: { path: FAKE } } } });
  const ran = [];
  const tools = [
    { name: 'add_memory', description: 'Add a memory line', input_schema: { type: 'object', properties: { text: { type: 'string' } } } },
    { name: 'current_time', description: 'now', input_schema: { type: 'object', properties: {} } },
  ];
  const ask = async () => {
    const events = [];
    for await (const e of provider.stream({
      model: 'gemini-4-hydrogen-low', system: 'S', messages: [{ role: 'user', content: 'remember tea' }], sessionId: 'c-mta0aq10-mzdj', trajectoryId: null, workdir,
      tools, executeTool: async (call) => { ran.push(call); return { content: `saved #lmf2: ${call.input.text}` }; },
    })) events.push(e);
    return events.filter((e) => e.type === 'text').map((e) => e.text).join('');
  };

  setState({ call: { name: 'add_memory', arguments: { text: 'likes tea' } } });
  assert.equal(await ask(), 'tool said: saved #lmf2: likes tea\n');
  assert.deepEqual(ran, [{ name: 'add_memory', input: { text: 'likes tea' } }]);
  const [run, listed] = logged().filter((r) => r.turn || r.listed);
  assert.deepEqual(listed.listed, ['add_memory', 'current_time', 'check_tool'], 'the turn\'s own tools, and check_tool');
  const settings = JSON.parse(run.args[run.args.indexOf('--settings') + 1]);
  assert.deepEqual(settings, { permissions: { allow: ['mcp(aida/add_memory)', 'mcp(aida/current_time)', 'mcp(aida/check_tool)'] } });
  const cfg = JSON.parse(readFileSync(join(workdir, '.agents', 'mcp_config.json'), 'utf8'));
  assert.deepEqual(cfg, { mcpServers: { aida: { command: process.execPath, args: [RELAY] } } }, 'the relay on the agent\'s own Node; no token, no address');
  assert.doesNotMatch(readFileSync(join(workdir, '.agents', 'mcp_config.json'), 'utf8'), /127\.0\.0\.1|token/i);
  assert.match(run.agent, /\n# AIDA's tools\n[\s\S]*- add_memory: Arguments, by these exact names: text \(string\)\.\n- current_time: Arguments: none\./, 'the guide in the agent\'s prompt');

  setState({ call: { name: 'run_shell', arguments: { command: 'dir' } } });
  assert.match(await ask(), /permission check failed for mcp "aida\/run_shell"/, 'a tool the turn did not offer is refused by agy');
  assert.equal(ran.length, 1);

  // A turn with no tools declares no server.
  setState({});
  for await (const e of provider.stream({ model: 'gemini-4-hydrogen-low', system: 'S', messages: [{ role: 'user', content: 'x' }], sessionId: 'c-mta0aq10-mzdj', trajectoryId: null, workdir, tools: [] })) void e;
  assert.throws(() => readFileSync(join(workdir, '.agents', 'mcp_config.json')), { code: 'ENOENT' });
  const [bare] = logged().filter((r) => r.turn);
  assert.ok(!bare.args.includes('--settings'));
});

test('through /chat: agy uses an AIDA house tool, which runs and shows in the turn as any model\'s', async (t) => {
  const home = tempDir(t);
  saveSignedInElsewhere('agy', { signedInBy: 'agy' }, { home });
  setSubModels('agy', ['gemini-4-hydrogen-low'], { home });
  const agent = await startTestAgent({ home, agy: { path: FAKE } });
  t.after(() => agent.close());
  const session = agent.ctx.sessions.create({ title: 'agy tools' });
  agent.ctx.sessions.update(session.id, { provider: 'agy', model: 'gemini-4-hydrogen-low' });
  setState({ call: { name: 'add_memory', arguments: { text: 'The user likes green tea.', scope: 'short' } } });
  const res = await agent.fetch('/chat', {
    method: 'POST',
    headers: { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: session.id, provider: 'agy', model: 'gemini-4-hydrogen-low', messageId: 'm-r1', question: { id: 'm-q1', content: 'remember: green tea' }, messages: [{ role: 'user', content: 'remember: green tea' }] }),
  });
  const events = (await res.text()).split('\n').filter((l) => l.startsWith('data:')).map((l) => JSON.parse(l.slice(5)));
  const start = events.find((e) => e.type === 'start');
  assert.ok(start.tools.includes('add_memory'), 'offered to agy as to any model');
  assert.ok(events.some((e) => e.type === 'tool_started'), 'the call shows in the turn');
  assert.ok(events.some((e) => e.type === 'tool_finished'));
  const text = events.filter((e) => e.type === 'text').map((e) => e.text).join('');
  assert.match(text, /^tool said: /);
  const memory = JSON.stringify(agent.ctx.sessions.get(session.id));
  assert.match(memory, /green tea/, 'the line is in the conversation\'s memory');
});

test('a call slower than agy waits answers "still running", and check_tool fetches it when it is done', async () => {
  let finish;
  const served = await serveTurnTools({
    tools: [{ name: 'ask_agent', description: 'ask', input_schema: { type: 'object', properties: {} } }],
    executeTool: () => new Promise((resolve) => { finish = resolve; }),
    waitMs: 60,
  });
  const post = (path, body) => fetch(`${served.url}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-aida-agy-turn': served.token }, body: JSON.stringify(body) }).then((r) => r.json());
  try {
    const first = await post('/call', { name: 'ask_agent', arguments: {} });
    assert.equal(first.isError, false);
    assert.match(first.content[0].text, /^ask_agent is still running in AIDA \(id t1\)\. Call check_tool with this id/);
    const again = await post('/call', { name: 'check_tool', arguments: { id: 't1' } });
    assert.match(again.content[0].text, /still running/, 'waited again, still not done');
    setTimeout(() => finish({ content: 'The agent answered.' }), 20);
    const done = await post('/call', { name: 'check_tool', arguments: { id: 't1' } });
    assert.deepEqual(done, { content: [{ type: 'text', text: 'The agent answered.' }], isError: false });
    const gone = await post('/call', { name: 'check_tool', arguments: { id: 't1' } });
    assert.equal(gone.isError, true, 'given once');
    const none = await serveTurnTools({ tools: [], executeTool: async () => ({}) });
    assert.deepEqual(none.names, [], 'no tools, no check_tool');
    await none.close();
  } finally {
    await served.close();
  }
});
