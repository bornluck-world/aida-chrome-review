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
