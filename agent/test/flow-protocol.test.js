import test from 'node:test';
import assert from 'node:assert/strict';
import { aidaResultPrompt, flowSetupPrompt, parseAidaCall } from '../src/flow/protocol.js';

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

test('the setup prompt tells the model where its command actually runs', () => {
  const prompt = flowSetupPrompt({ scriptDirectory: 'C:\AIDA\aida-temp-script' });

  // The path is named, so the model can refer to it rather than guess.
  assert.match(prompt, /C:\AIDA\aida-temp-script/);

  // Each of these changes what the model may safely emit. The command becomes a
  // .ps1 run with -File and -NonInteractive, so one-liner chaining is
  // unnecessary and anything waiting on input can never return.
  assert.match(prompt, /-File/);
  assert.match(prompt, /[Mm]ulti-line/);
  assert.match(prompt, /-NonInteractive/);
  assert.match(prompt, /Read-Host/);

  // The directory is the workspace, not just where the .ps1 lands: a relative
  // path in a model-authored command writes there.
  assert.match(prompt, /working directory/i);
  assert.match(prompt, /relative path/i);
  assert.match(prompt, /unless the user names another location/i);

  // The protocol itself must survive the additions.
  assert.match(prompt, /```aida_call/);
  assert.match(prompt, /only id, command, and purpose/);
});

test('the setup prompt asks for one call per step on long work', () => {
  const prompt = flowSetupPrompt({ scriptDirectory: './aida-temp-script' });

  // Without this a model emits one script for the whole task, which makes the
  // run opaque until it ends and throws away every earlier stage when the last
  // one fails.
  assert.match(prompt, /long-running/i);
  assert.match(prompt, /one aida_call per step/i);
  assert.match(prompt, /wait for its result before deciding the next one/i);
  assert.match(prompt, /not write a single script that performs the whole task/i);
});

test('the setup prompt separates the artifact from the script that builds it', () => {
  const prompt = flowSetupPrompt({ scriptDirectory: './aida-temp-script' });

  // "100 buttons, no for loop" is a rule about the page. A model writing
  // PowerShell that writes HTML has two artifacts and one instruction, and
  // applies the constraint to both — unrolling a loop it was never asked to
  // remove.
  assert.match(prompt, /artifact they asked for, not the script that builds it/i);
  assert.match(prompt, /no for loop/i);

  // The example is asserted, not just the principle: stated abstractly this is
  // the line that gets paraphrased away in a later edit and silently stops
  // working, and nothing else in the suite would notice.
  assert.match(prompt, /100 literal buttons/i);
  assert.match(prompt, /may loop, and should/i);

  // The opposite failure — ignoring a constraint that really is about the
  // command — must stay covered, since those are the safety-shaped ones.
  assert.match(prompt, /Invoke-Expression/);

  // And the mechanical reason, so the rule is not purely stylistic. Matches the
  // limit parseAidaCall actually enforces.
  assert.match(prompt, /command_too_long/);
  assert.match(prompt, /64,000/);
});

test('the setup prompt says how to write a file bigger than one command', () => {
  const prompt = flowSetupPrompt({ scriptDirectory: './aida-temp-script' });

  // Rejecting the case is not an option — a long plan or document is ordinary
  // work. It is written across calls instead.
  assert.match(prompt, /too large for one command is written across several/i);
  assert.match(prompt, /Add-Content/);
  assert.match(prompt, /creates the file/i);

  // The real ceiling is the model's own reply length, not AIDA's cap: the
  // payload has to arrive inside one assistant message to parse at all. Naming
  // the wrong limit would have the model sizing chunks against 64,000 and
  // getting truncated replies it reads as a formatting mistake.
  assert.match(prompt, /one of your replies/i);
  assert.match(prompt, /invalid_call_json/);
});

test('command_too_long tells the model how to recover', () => {
  // The message is handed back as the call's result, so it is the only place a
  // remedy can be offered. "Too long" alone invites an equally long retry.
  const oversized = JSON.stringify({ id: 'big-1', command: 'x'.repeat(64_001) });
  assert.throws(
    () => parseAidaCall(['```aida_call', oversized, '```'].join('\n')),
    (err) => {
      assert.equal(err.code, 'command_too_long');
      assert.match(err.message, /Add-Content/);
      assert.match(err.message, /across several calls/i);
      return true;
    },
  );

  // Still accepted right up to the cap — the limit did not move.
  const atLimit = JSON.stringify({ id: 'big-2', command: 'x'.repeat(64_000) });
  assert.equal(parseAidaCall(['```aida_call', atLimit, '```'].join('\n')).id, 'big-2');
});

test('the setup prompt falls back to the documented default directory', () => {
  assert.match(flowSetupPrompt(), /\.\/aida-temp-script/);
  assert.match(flowSetupPrompt({}), /\.\/aida-temp-script/);
});
