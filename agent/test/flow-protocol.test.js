import test from 'node:test';
import assert from 'node:assert/strict';
import { aidaResultPrompt, parseAidaCall } from '../src/flow/protocol.js';

test('aida_call accepts one strict JSON payload', () => {
  assert.deepEqual(
    parseAidaCall([
      '```aida_call',
      '{"id":"disk-1","command":"Get-PSDrive C","purpose":"Check free space"}',
      '```',
    ].join('\n')),
    {
      id: 'disk-1',
      command: 'Get-PSDrive C',
      purpose: 'Check free space',
    },
  );
});

test('ordinary assistant replies are ignored', () => {
  assert.equal(parseAidaCall('No PowerShell is needed for this answer.'), null);
});

test('ChatGPT rendered code-block text is parsed without literal backticks', () => {
  assert.deepEqual(
    parseAidaCall(
      'aida_call\n{"id":"rendered-1","command":"Write-Output live","purpose":"Live test"}',
    ),
    {
      id: 'rendered-1',
      command: 'Write-Output live',
      purpose: 'Live test',
    },
  );
  assert.equal(parseAidaCall('Discussion of an aida_call\n{"id":"x","command":"Get-Date"}'), null);
});

test('aida_call rejects extra authority and multiple calls', () => {
  assert.throws(
    () => parseAidaCall('```aida_call\n{"id":"x","command":"Get-Date","mode":"auto"}\n```'),
    { code: 'unknown_call_fields' },
  );
  assert.throws(
    () => parseAidaCall([
      '```aida_call\n{"id":"x","command":"Get-Date"}\n```',
      '```aida_call\n{"id":"y","command":"Get-Date"}\n```',
    ].join('\n')),
    { code: 'multiple_calls' },
  );
});

test('aida_result is machine-readable and preserves output', () => {
  const prompt = aidaResultPrompt({
    callId: 'x',
    status: 'ok',
    exitCode: 0,
    output: 'hello\n',
    truncated: false,
  });
  assert.match(prompt, /```aida_result/);
  assert.match(prompt, /"output":"hello\\n"/);
});
