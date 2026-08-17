import test from 'node:test';
import assert from 'node:assert/strict';
import { createPolicy, effectiveMode, DECISION } from '../src/shell/policy.js';

test('off denies everything, including an allowlisted-looking command', () => {
  const policy = createPolicy({ shellMode: 'off', allowlist: ['Get-Date'] });
  const verdict = policy.decide('Get-Date', 'local');
  assert.equal(verdict.decision, DECISION.DENY);
  assert.equal(verdict.reason, 'execution_disabled');
});

test('approve asks for everything', () => {
  const policy = createPolicy({ shellMode: 'approve', allowlist: ['Get-Date'] });
  assert.equal(policy.decide('Get-Date', 'local').decision, DECISION.ASK);
  assert.equal(policy.decide('Remove-Item -Recurse C:\\', 'local').decision, DECISION.ASK);
});

test('allowlist allows a match and asks for everything else', () => {
  const policy = createPolicy({
    shellMode: 'allowlist',
    allowlist: ['Get-Date', { regex: '^Get-ChildItem\\b' }],
  });
  assert.equal(policy.decide('Get-Date', 'local').decision, DECISION.ALLOW);
  assert.equal(policy.decide('Get-ChildItem C:\\temp', 'local').decision, DECISION.ALLOW);
  assert.equal(policy.decide('Remove-Item x', 'local').decision, DECISION.ASK,
    'a non-match must fall back to asking, never to running');
});

test('a malformed allowlist pattern does not open the gate', () => {
  const policy = createPolicy({ shellMode: 'allowlist', allowlist: [{ regex: '([' }, 42, null] });
  assert.equal(policy.decide('anything', 'local').decision, DECISION.ASK);
});

test('mcp mode is clamped and can never exceed the local mode', () => {
  // The headline rule from §12.4: being comfortable with allowlist locally is
  // not consent for an external agent to run commands unattended.
  assert.equal(effectiveMode({ shellMode: 'off', mcpShellMode: 'allowlist' }, 'mcp'), 'off');
  assert.equal(effectiveMode({ shellMode: 'approve', mcpShellMode: 'allowlist' }, 'mcp'), 'approve');
  assert.equal(effectiveMode({ shellMode: 'allowlist', mcpShellMode: 'approve' }, 'mcp'), 'approve');
  assert.equal(effectiveMode({ shellMode: 'allowlist', mcpShellMode: 'off' }, 'mcp'), 'off');
});

test('mcp defaults to off even when local execution is wide open', () => {
  const policy = createPolicy({ shellMode: 'allowlist', allowlist: ['Get-Date'] });
  assert.equal(policy.decide('Get-Date', 'local').decision, DECISION.ALLOW);
  assert.equal(policy.decide('Get-Date', 'mcp').decision, DECISION.DENY,
    'enabling local execution must not silently enable it for external callers');
});

test('web auto is explicit and clamped by both configured ceilings', () => {
  assert.equal(
    effectiveMode({ shellMode: 'auto', webShellMode: 'auto' }, 'web', 'auto'),
    'auto',
  );
  assert.equal(
    effectiveMode({ shellMode: 'approve', webShellMode: 'auto' }, 'web', 'auto'),
    'approve',
  );
  assert.equal(
    effectiveMode({ shellMode: 'auto', webShellMode: 'approve' }, 'web', 'auto'),
    'approve',
  );
  assert.equal(
    createPolicy({ shellMode: 'auto', webShellMode: 'auto' })
      .decide('Remove-Item anything', 'web', 'auto').decision,
    DECISION.ALLOW,
  );
});

test('a hosted model gets its own ceiling, and does not inherit auto', async () => {
  // The distinction: a local model runs in this process on weights on this
  // disk; a hosted one is a vendor's model composing commands for your machine,
  // and with the browser skill it can reach live signed-in sessions.
  const { effectiveMode } = await import('../src/shell/policy.js');
  const config = { shellMode: 'auto', hostedShellMode: 'approve', webShellMode: 'off', mcpShellMode: 'off' };

  assert.equal(effectiveMode(config, 'local'), 'auto', 'a local model keeps the local mode');
  assert.equal(effectiveMode(config, 'hosted'), 'approve', 'a hosted one does not');
  assert.equal(effectiveMode(config, 'web'), 'off');
  assert.equal(effectiveMode(config, 'mcp'), 'off');
});

test('the hosted ceiling is clamped by the local one, never above it', async () => {
  // Same rule as every other origin: a remote mode can lower the bar and never
  // raise it. Setting hostedShellMode to auto while shellMode is approve must
  // not hand a hosted model more than the user has given themselves.
  const { effectiveMode } = await import('../src/shell/policy.js');
  assert.equal(
    effectiveMode({ shellMode: 'approve', hostedShellMode: 'auto' }, 'hosted'),
    'approve',
  );
  assert.equal(
    effectiveMode({ shellMode: 'off', hostedShellMode: 'auto' }, 'hosted'),
    'off',
    'shellMode off means nothing runs, whoever is asking',
  );
});

test('hostedShellMode defaults to auto, and the clamp is what makes that safe', async () => {
  // Changed from `approve` on 2026-08-17, by request. The reason it is not a
  // hole: `shellMode` is still `off`, and hosted can never exceed local — so
  // out of the box nothing runs, whatever this says. It decides only what
  // happens after someone deliberately turns local execution on.
  const { DEFAULTS } = await import('../src/config.js');
  const { effectiveMode } = await import('../src/shell/policy.js');

  assert.equal(DEFAULTS.hostedShellMode, 'auto');
  assert.equal(DEFAULTS.shellMode, 'off', 'the gate that actually keeps a fresh install quiet');
  assert.equal(effectiveMode(DEFAULTS, 'hosted'), 'off',
    'a fresh install runs nothing for a hosted model');
  assert.equal(effectiveMode({ ...DEFAULTS, shellMode: 'approve' }, 'hosted'), 'approve',
    'and turning local execution part-way on does not hand hosted the full thing');
});
