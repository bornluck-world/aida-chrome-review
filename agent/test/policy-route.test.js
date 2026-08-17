import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { startTestAgent } from './helpers.js';
import { persistShellMode } from '../src/config.js';

const auth = (agent) => ({
  authorization: `Bearer ${agent.token}`,
  'content-type': 'application/json',
});

const post = (agent, body) => agent.fetch('/policy/shell', {
  method: 'POST',
  headers: auth(agent),
  body: JSON.stringify(body),
});

test('the ceiling can be read, and says what each mode does', async (t) => {
  const agent = await startTestAgent({ shellMode: 'approve', hostedShellMode: 'approve' });
  t.after(() => agent.close());

  const body = await (await agent.fetch('/policy/shell', { headers: auth(agent) })).json();
  assert.deepEqual(body.modes, ['off', 'approve', 'allowlist', 'auto']);
  assert.equal(body.shellMode, 'approve');
  assert.equal(body.notes.auto, 'every command runs unattended');
  assert.deepEqual(body.effective, { local: 'approve', hosted: 'approve' });
});

test('a mode change applies to the next command with no restart', async (t) => {
  // `createPolicy` closes over the config object and reads it at decide time,
  // which is what makes this possible — and is worth pinning, because a
  // snapshot taken at construction would leave the panel changing a number
  // that governs nothing until the agent is restarted.
  const agent = await startTestAgent({ shellMode: 'approve' });
  t.after(() => agent.close());

  assert.equal(agent.ctx.policy.decide('Get-Date', 'local').decision, 'ask');
  const res = await post(agent, { origin: 'local', mode: 'auto' });
  assert.equal(res.status, 200);
  assert.equal(agent.ctx.policy.decide('Get-Date', 'local').decision, 'allow');
});

test('hosted is clamped by local, and the clamp is reported rather than refused', async (t) => {
  const agent = await startTestAgent({ shellMode: 'approve', hostedShellMode: 'approve' });
  t.after(() => agent.close());

  const body = await (await post(agent, { origin: 'hosted', mode: 'auto' })).json();
  // Stored as asked — refusing would make the dropdown silently reject the
  // thing you picked, with no way to see why.
  assert.equal(body.hostedShellMode, 'auto');
  // And still asks, because local is `approve`. This is the number the panel
  // shows: a dropdown reading `auto` beside an approval card would be a lie.
  assert.equal(body.effective.hosted, 'approve');
  assert.equal(agent.ctx.policy.decide('Get-Date', 'hosted').decision, 'ask');

  // Raise local and the hosted setting that was already stored takes effect —
  // no second visit to the hosted dropdown.
  await post(agent, { origin: 'local', mode: 'auto' });
  assert.equal(agent.ctx.policy.decide('Get-Date', 'hosted').decision, 'allow');
});

test('lowering local lowers hosted with it', async (t) => {
  const agent = await startTestAgent({ shellMode: 'auto', hostedShellMode: 'auto' });
  t.after(() => agent.close());
  assert.equal(agent.ctx.policy.decide('Get-Date', 'hosted').decision, 'allow');

  await post(agent, { origin: 'local', mode: 'off' });
  const decision = agent.ctx.policy.decide('Get-Date', 'hosted');
  assert.equal(decision.decision, 'deny');
  assert.equal(decision.reason, 'execution_disabled');
});

test('an unknown origin or mode is refused by name', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());

  for (const body of [
    { origin: 'nowhere', mode: 'auto' },
    { origin: 'local', mode: 'yolo' },
    { origin: 'local' },
    {},
  ]) {
    const res = await post(agent, body);
    assert.equal(res.status, 400, `${JSON.stringify(body)} must be refused`);
    assert.equal((await res.json()).error, 'invalid_request');
  }
  // And nothing moved.
  assert.equal(agent.ctx.config.shellMode, 'off');
});

test('a route persists into its own config file, never the repository one', async (t) => {
  // Found by doing it: these very tests wrote `shellMode: "off"` into the real
  // config.json of a working checkout, because every persister defaults to
  // `configPath()` and the route did not say otherwise. `loadConfig` now
  // records the file it read, and routes pass it.
  const repoConfig = new URL('../../config.json', import.meta.url);
  const before = readFileSync(repoConfig, 'utf8');

  const agent = await startTestAgent({ shellMode: 'approve' });
  t.after(() => agent.close());

  assert.match(agent.ctx.config.configFile, /aida-test-/, 'the test agent has its own config file');
  await post(agent, { origin: 'local', mode: 'auto' });
  await post(agent, { origin: 'hosted', mode: 'auto' });

  assert.equal(readFileSync(repoConfig, 'utf8'), before, 'the repository config must not move');
  assert.equal(JSON.parse(readFileSync(agent.ctx.config.configFile, 'utf8')).shellMode, 'auto');
});

test('the change survives a restart, and unrelated keys survive the write', () => {
  const dir = mkdtempSync(join(tmpdir(), 'aida-policy-'));
  const configFile = join(dir, 'config.json');
  try {
    writeFileSync(configFile, JSON.stringify({
      shellMode: 'approve',
      relay: { sites: { chatgpt: { instance: '19222c' } } },
    }), 'utf8');

    persistShellMode({ field: 'hostedShellMode', mode: 'auto', configFile });

    const written = JSON.parse(readFileSync(configFile, 'utf8'));
    assert.equal(written.hostedShellMode, 'auto');
    assert.equal(written.shellMode, 'approve', 'the other ceiling is untouched');
    // The file is re-read rather than serialised from memory, so a hand-edit
    // made since startup is not silently reverted by a dropdown.
    assert.deepEqual(written.relay, { sites: { chatgpt: { instance: '19222c' } } });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
