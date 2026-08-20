import test from 'node:test';
import assert from 'node:assert/strict';
import { aidaResultPrompt, flowSetupPrompt, parseAidaCall, payloadIncomplete } from '../src/flow/protocol.js';
import { SHELLS } from '../src/shell/shells.js';

test('aida_call accepts one strict JSON payload', () => {
  assert.deepEqual(
    parseAidaCall([
      '```aida_call',
      '{"id":"disk-1","command":"Get-PSDrive C","purpose":"Check free space"}',
      '```',
    ].join('\n')),
    {
      kind: 'command',
      id: 'disk-1',
      command: 'Get-PSDrive C',
      purpose: 'Check free space',
      // Absent is the normal case for a one-off command, and reports as null
      // rather than being missing so callers have one shape to handle.
      toDoList: null,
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
      kind: 'command',
      id: 'rendered-1',
      command: 'Write-Output live',
      purpose: 'Live test',
      toDoList: null,
    },
  );
  assert.equal(parseAidaCall('Discussion of an aida_call\n{"id":"x","command":"Get-Date"}'), null);
});

test('aida_call carries the model\'s plan when it sends one', () => {
  const call = parseAidaCall([
    '```aida_call',
    '{"id":"plan-1","command":"Get-Date","toDoList":[',
    '{"task":"  Read the config  ","isDone":true},',
    '{"task":"Write the report","isDone":false}]}',
    '```',
  ].join('\n'));

  assert.deepEqual(call.toDoList, [
    // Trimmed like `purpose` is — leading space would indent one bullet and
    // not its neighbours, which reads as a rendering bug.
    { task: 'Read the config', isDone: true },
    { task: 'Write the report', isDone: false },
  ]);
});

test('a malformed plan is refused by name rather than half-rendered', () => {
  // Every one of these would otherwise reach the panel. A missing `isDone` is
  // the dangerous one: falsy reads as "not done", so a finished step would
  // silently show as outstanding.
  const bad = [
    '{"id":"x","command":"Get-Date","toDoList":"read the config"}',
    '{"id":"x","command":"Get-Date","toDoList":[{"task":"a"}]}',
    '{"id":"x","command":"Get-Date","toDoList":[{"task":"a","isDone":"yes"}]}',
    '{"id":"x","command":"Get-Date","toDoList":[{"task":"","isDone":false}]}',
    '{"id":"x","command":"Get-Date","toDoList":[{"isDone":false}]}',
    `{"id":"x","command":"Get-Date","toDoList":[{"task":"${'a'.repeat(501)}","isDone":false}]}`,
  ];
  for (const payload of bad) {
    assert.throws(
      () => parseAidaCall(`\`\`\`aida_call\n${payload}\n\`\`\``),
      { code: 'invalid_todo_list' },
      `should have been refused: ${payload.slice(0, 60)}`,
    );
  }
});

test('a plan longer than the cap is refused rather than rendered', () => {
  const items = Array.from({ length: 101 }, (_, i) => `{"task":"step ${i}","isDone":false}`);
  assert.throws(
    () => parseAidaCall(`\`\`\`aida_call\n{"id":"x","command":"Get-Date","toDoList":[${items.join(',')}]}\n\`\`\``),
    { code: 'invalid_todo_list' },
  );
});

test('a part request carries no plan', () => {
  // Same rule as `purpose`: a part request takes only id and part. Letting a
  // plan ride along would let a paging call quietly rewrite the one on screen.
  assert.throws(
    () => parseAidaCall('```aida_call\n{"id":"x","part":2,"toDoList":[{"task":"a","isDone":false}]}\n```'),
    { code: 'invalid_part_request' },
  );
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
  // "as a script file", not "-File": the runner invokes the file behind a UTF-8
  // preamble, because -File leaves output on the ANSI code page. What the model
  // needs to know is unchanged — it is a file, not an inline one-liner.
  assert.match(prompt, /script file/i);
  assert.doesNotMatch(prompt, /-File/, 'the prompt must not name a flag that is not used');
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
  assert.match(prompt, /only id, command, purpose, and toDoList/);
  // The shape is shown, not just described — a model copies the example far
  // more reliably than it follows a sentence about the example.
  assert.match(prompt, /"toDoList":\[\{"task":/);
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

});

test('a part request is parsed as a request, not a command', () => {
  const request = parseAidaCall('```aida_call\n{"id":"tree-1","part":2}\n```');
  assert.deepEqual(request, { kind: 'part_request', id: 'tree-1', part: 2 });

  // The id is deliberately the *original* call's, which is what names the
  // result being paged. Callers must not put this through the duplicate-id
  // guard, or every request after the first answers `duplicate_call_id`.
  assert.equal(request.id, 'tree-1');
});

test('a part request may not smuggle a command', () => {
  // Two requests wearing one id, where the executing half rides in on the
  // harmless one. Refused rather than merged or silently ignored.
  assert.throws(
    () => parseAidaCall('```aida_call\n{"id":"x","part":2,"command":"Remove-Item -Recurse ."}\n```'),
    (err) => err.code === 'invalid_part_request',
  );
  assert.throws(
    () => parseAidaCall('```aida_call\n{"id":"x","part":2,"purpose":"page it"}\n```'),
    (err) => err.code === 'invalid_part_request',
  );
});

test('a part index must be a whole number of at least one', () => {
  for (const part of ['2', 2.5, 0, -1, null]) {
    assert.throws(
      () => parseAidaCall(`\`\`\`aida_call\n{"id":"x","part":${JSON.stringify(part)}}\n\`\`\``),
      (err) => err.code === 'invalid_part',
      `part ${JSON.stringify(part)} must be refused`,
    );
  }
});

test('a non-final part says it is incomplete and how to get the next one', () => {
  const prompt = aidaResultPrompt({ callId: 'tree-1', status: 'ok', output: 'x', part: 2, parts: 7 });

  assert.match(prompt, /part 2 of 7/i);
  // The payload alone is not enough. A model reading `output` will act on it,
  // and acting on a third of a directory listing as if it were the whole thing
  // is a wrong answer delivered confidently.
  assert.match(prompt, /NOT the whole output/);
  assert.match(prompt, /Do not answer or act as if it were/i);
  // The exact request, so the model copies rather than invents it.
  assert.match(prompt, /\{"id":"tree-1","part":3\}/);
  // Stopping early is still permitted — see the last-line test below for why
  // the permission may not be phrased as an imperative to stop.
  assert.match(prompt, /have everything the task needs already/i);
});

test('the final part says the output is complete', () => {
  const prompt = aidaResultPrompt({ callId: 'tree-1', status: 'ok', output: 'x', part: 7, parts: 7 });
  assert.match(prompt, /part 7 of 7/i);
  assert.match(prompt, /final part/i);
  assert.doesNotMatch(prompt, /NOT the whole output/);
  assert.doesNotMatch(prompt, /"part":8/, 'there is no next part to ask for');
});

test('an unparted result is unchanged', () => {
  // The common case must not grow part scaffolding it does not need.
  const prompt = aidaResultPrompt({ callId: 'disk-1', status: 'ok', output: 'free' });
  assert.match(prompt, /treat this as the result/i);
  assert.doesNotMatch(prompt, /part/i);
});

test('a long plan arrives in one call, uncapped', () => {
  // The case this exists for: a plan or document that does not fit in 64,000
  // characters is ordinary work, and AIDA refusing it made AIDA the obstacle.
  // Well past the old cap and past the old 1mb body limit it travelled in.
  for (const size of [64_001, 250_000, 2_000_000]) {
    const payload = JSON.stringify({ id: `big-${size}`, command: 'x'.repeat(size) });
    const call = parseAidaCall(['```aida_call', payload, '```'].join('\n'));
    assert.equal(call.command.length, size, `a ${size}-character command must be accepted`);
  }
});

test('the setup prompt says to use one call when it fits, and split only when it does not', () => {
  const prompt = flowSetupPrompt({ scriptDirectory: './aida-temp-script' });

  // Told only to split, a model splits everything and the removed cap buys
  // nothing. "Do not split what fits" is the line that makes it usable.
  assert.match(prompt, /no length limit on a command/i);
  assert.match(prompt, /Do not split what fits/i);

  // Splitting survives as the fallback, with the mechanics intact.
  assert.match(prompt, /Add-Content/);
  assert.match(prompt, /creates the file/i);

  // The only remaining ceiling is the model's own reply length. Naming it
  // matters because it does not present as a size error — a truncated reply is
  // invalid JSON, which invites reformatting instead of splitting.
  assert.match(prompt, /your own reply length/i);
  assert.match(prompt, /invalid_call_json/);
  assert.match(prompt, /split it rather than reformatting it/i);
});

test('the setup prompt falls back to the documented default directory', () => {
  assert.match(flowSetupPrompt(), /\.\/aida-temp-script/);
  assert.match(flowSetupPrompt({}), /\.\/aida-temp-script/);
});

test('a timeout is spelled out, not left as a non-zero exit code', () => {
  // On the wire a timeout is an error status with partial output — exactly
  // what a broken script looks like. Left to the payload, a model reads it as a
  // bug, "fixes" a command that was never wrong, and spends the whole limit
  // again reaching the same place.
  const prompt = aidaResultPrompt({
    callId: 'build-1',
    status: 'error',
    exitCode: 1,
    error: 'timeout',
    timeoutMs: 300_000,
    output: 'Restoring packages...',
  });

  assert.match(prompt, /did NOT finish/);
  assert.match(prompt, /300 seconds/);
  assert.match(prompt, /Do not re-send the same command/);
  assert.match(prompt, /split the work into steps/i);

  // Before "continue the task", which is the wrong first instruction to read
  // when the command never completed.
  assert.ok(
    prompt.indexOf('did NOT finish') < prompt.indexOf('Continue the task'),
    'the notice must come before the generic tail',
  );
});

test('an ordinary result says nothing about timeouts', () => {
  const prompt = aidaResultPrompt({ callId: 'ok-1', status: 'ok', exitCode: 0, output: 'done' });
  assert.doesNotMatch(prompt, /did NOT finish/);
  assert.match(prompt, /Continue the task/);
});

test('the setup prompt names the limit a command is stopped at', () => {
  // The model cannot see config.json, so a ceiling it is never told about is
  // one it can only discover by hitting it.
  const prompt = flowSetupPrompt({ scriptDirectory: 'C:\work', commandTimeoutMs: 300_000 });
  assert.match(prompt, /stopped after 300 seconds/);
  assert.match(prompt, /"error":"timeout"/);
  assert.match(prompt, /ceiling, not a target/);
});

test('a sentence after the block no longer poisons the payload', () => {
  // The commonest shape a model actually emits, and it used to be fatal: the
  // payload was "everything after the marker", so one line of explanation was
  // swallowed into it and the whole call was rejected as bad JSON.
  assert.deepEqual(
    parseAidaCall([
      'aida_call',
      '{"id":"tail-1","command":"Get-Date"}',
      'This will print the current date.',
    ].join('\n')),
    { kind: 'command', id: 'tail-1', command: 'Get-Date', purpose: null, toDoList: null },
  );
});

test('a brace inside the command does not end the payload early', () => {
  const call = parseAidaCall(
    'aida_call\n{"id":"brace-1","command":"Get-Process | ForEach-Object { $_.Name }"}',
  );
  assert.equal(call.command, 'Get-Process | ForEach-Object { $_.Name }');
});

test('a reply cut off mid-JSON says so, instead of blaming the JSON', () => {
  // This is what a model hitting its own output limit produces, and it is the
  // single commonest rejection. "must be valid JSON" sends it looking for a
  // syntax error it will not find, and it re-sends the same oversized command.
  assert.throws(
    () => parseAidaCall('aida_call\n{"id":"cut-1","command":"Set-Content big.txt \'aaaa'),
    (err) => err.code === 'invalid_call_json' && /cut off/.test(err.message)
      && /length limit/.test(err.message) && /Add-Content/.test(err.message),
  );
});

test('a real line break inside a string is named as the likely cause', () => {
  // Directly invited by the setup prompt until this was fixed: it said to use
  // "real newlines in the command string", which is invalid JSON.
  assert.throws(
    () => parseAidaCall('aida_call\n{"id":"nl-1","command":"Write-Output a\nWrite-Output b"}'),
    (err) => err.code === 'invalid_call_json' && /line break/.test(err.message)
      && /\\n/.test(err.message),
  );
});

test('a call that is not at the start of the message is refused, not ignored', () => {
  // Silence here is a deadlock: the model believes it issued a call and waits
  // for a result forever, while the run sits in waiting_chatgpt looking fine.
  assert.throws(
    () => parseAidaCall('Here is the command:\naida_call\n{"id":"late-1","command":"Get-Date"}'),
    (err) => err.code === 'call_not_first' && /NOT run/.test(err.message),
  );

  // But the guard it protects is untouched: a message merely discussing a call
  // must never execute, and must not raise either — mid-line text is prose.
  assert.equal(parseAidaCall('Discussion of an aida_call\n{"id":"x","command":"Get-Date"}'), null);
  assert.equal(parseAidaCall('I will emit an aida_call\nshortly.'), null);
});

test('a rejection is not dressed up as a result', () => {
  // It travelled the result path, so the header said "treat this as the result
  // of your requested call" and the tail said "continue the task" — about a
  // call that never ran. The model takes that as permission to move on, and the
  // step is silently skipped.
  const prompt = aidaResultPrompt({
    callId: null,
    status: 'rejected',
    error: 'invalid_call_json',
    output: 'The aida_call payload is cut off.',
  });

  assert.match(prompt, /AIDA_REJECTED/);
  assert.match(prompt, /was NOT run/);
  assert.match(prompt, /Nothing was executed/);
  assert.match(prompt, /Do not continue as if this step had happened/);
  assert.match(prompt, /emit it again/);
  assert.doesNotMatch(prompt, /treat this as the result/);
  assert.doesNotMatch(prompt, /Continue the task using this result/);
});

test('the setup prompt does not ask for real newlines inside JSON', () => {
  // The prompt used to say "use real newlines in the command string", which is
  // invalid JSON — so the instruction itself produced invalid_call_json.
  const prompt = flowSetupPrompt({ scriptDirectory: 'C:\work' });
  assert.doesNotMatch(prompt, /real newlines/);
  assert.match(prompt, /line break as \\n inside the JSON string/);
  assert.match(prompt, /nothing else/, 'and says the block must stand alone');
});

test('the last line of a part tells the model to keep going, not to stop', () => {
  // It used to read "Stop requesting parts early only if you already have what
  // the task needs." The intent was permission; the first two words are an
  // order. It was also the final line of the block, which is the line a model
  // weights most — and ChatGPT went silent mid-chain on it, leaving the run
  // waiting for a request that was never coming.
  const lines = aidaResultPrompt({ callId: 'x', status: 'ok', output: 'a', part: 6, parts: 7 })
    .trim().split(/\r?\n/);
  const last = lines[lines.length - 1];

  assert.doesNotMatch(last, /^Stop/);
  assert.match(last, /Do not stop here/);
  assert.match(last, /Keep requesting/);
  // Stopping early stays allowed — it is disappearing that is ruled out.
  assert.match(last, /say so in your reply instead of going quiet/);
});

test('a single remaining part is not announced as a range', () => {
  const one = aidaResultPrompt({ callId: 'x', status: 'ok', output: 'a', part: 6, parts: 7 });
  assert.match(one, /part 7 is still waiting/);
  assert.doesNotMatch(one, /parts 7 to 7/);

  const many = aidaResultPrompt({ callId: 'x', status: 'ok', output: 'a', part: 2, parts: 7 });
  assert.match(many, /parts 3 to 7 are still waiting/);
});

test('a payload still arriving is told apart from one that was truncated', () => {
  // The distinction the settle logic rests on. An unclosed object usually means
  // the page is still writing the message, not that the reply was cut short —
  // verified against the real call 137, a complete 20,660-character command
  // that was refused as "cut off" because AIDA read half of it.
  const head = 'aida_call\n{"id":"x","command":"Set-Content a.txt \'aaa';
  assert.equal(payloadIncomplete(head), true);

  // Closed, so nothing is outstanding — including with prose after it.
  assert.equal(payloadIncomplete('aida_call\n{"id":"x","command":"Get-Date"}'), false);
  assert.equal(payloadIncomplete('aida_call\n{"id":"x","command":"Get-Date"}\nDone.'), false);

  // A brace inside the command must not read as the end of the object.
  assert.equal(
    payloadIncomplete('aida_call\n{"id":"x","command":"ForEach-Object { $_.Name }"'),
    true,
  );

  // Ordinary prose has nothing outstanding either, or every reply would hold.
  assert.equal(payloadIncomplete('No PowerShell needed here.'), false);
  assert.equal(payloadIncomplete('I will emit an aida_call\nshortly.'), false);
});

test('a site that truncates code blocks is asked for an unfenced call', () => {
  // Measured on the live page: the same JSON inside a ```json fence rendered as
  // `{"id":"probe-1","command":"Get` — 30 characters — while the plain-prose
  // copy in the same message arrived whole. The entire .md-code-block, banner
  // included, was 46 characters, so nothing recovers the rest. Unfenced, the
  // call landed complete at 111 characters and parses.
  const deep = flowSetupPrompt({ scriptDirectory: 'C:\work', siteLabel: 'DeepSeek' });
  assert.doesNotMatch(deep, /```/, 'not one backtick may reach a site that truncates them');
  assert.match(deep, /Do NOT put it in a code block/);
  assert.match(deep, /aida_call\n\{"id":"unique-call-id"/);
  // The part-request example has to use the same form, or paging breaks where
  // the first call worked.
  assert.match(deep, /aida_call\n\{"id":"the-original-call-id","part":2\}/);

  // ChatGPT is unchanged: its blocks render in full and a fence is the clearer
  // instruction there.
  const gpt = flowSetupPrompt({ scriptDirectory: 'C:\work', siteLabel: 'ChatGPT' });
  assert.match(gpt, /```aida_call\n\{"id":"unique-call-id"/);
  assert.match(gpt, /```aida_call\n\{"id":"the-original-call-id","part":2\}/);
});

test('the part-request example is written in each site\'s own call form', () => {
  // It was a hardcoded ```aida_call fence on every site, while the setup prompt
  // beside it was already site-aware — so the example told DeepSeek to send a
  // block it truncates, and Gemini to send one whose language tag it replaces.
  // Gemini's part chain passed live only because the model followed the setup
  // prompt instead of this instruction, which is luck rather than design.
  const parted = { callId: 'tree-1', status: 'ok', output: 'x', part: 1, parts: 4 };
  // Only the example is under test. The `aida_result` fence around the payload
  // is a separate thing, it travels in the other direction — AIDA's messages
  // arrive as *user* turns, which render intact on all three — and it has been
  // proven live on every site.
  const example = (label) => {
    const text = aidaResultPrompt(parted, label ? { siteLabel: label } : undefined);
    return text.slice(text.indexOf('Send exactly this, as your entire next message:'));
  };

  assert.match(example('ChatGPT'), /```aida_call\n\{"id":"tree-1","part":2\}\n```/);

  const deep = example('DeepSeek');
  assert.doesNotMatch(deep, /```/, 'not one backtick may reach a site that truncates them');
  assert.match(deep, /aida_call\n\{"id":"tree-1","part":2\}/);

  assert.match(example('Gemini'), /aida_call\n```json\n\{"id":"tree-1","part":2\}\n```/);

  // An unknown label falls back to the fence rather than to nothing.
  assert.match(example(null), /```aida_call/);
});

test('a result delivered as a file says so, and says nothing was lost', () => {
  // The output field carries only a head-and-tail preview here. Left unexplained
  // the ellipsis reads as truncation, and a model starts working around a loss
  // that did not happen.
  const attached = aidaResultPrompt({
    callId: 'tree-1',
    status: 'ok',
    exitCode: 0,
    output: 'first\n...\nlast',
    outputChars: 29012,
    outputLines: 520,
    attachedAs: 'tree-1.txt',
  }, { siteLabel: 'ChatGPT' });

  assert.match(attached, /ATTACHED to this one as tree-1\.txt/);
  assert.match(attached, /all 29012 characters of it, 520 lines/);
  assert.match(attached, /Nothing was lost and nothing was truncated/);
  // It is not a part, so it must not carry the "keep requesting" instruction.
  assert.doesNotMatch(attached, /part \d+ of/i);
  assert.doesNotMatch(attached, /Keep requesting/);
});

test('Gemini is asked to split the marker out of the block, not to drop the block', () => {
  // Gemini damages both forms, in opposite directions, so it gets neither of
  // the other two shapes. A fence loses its language tag — ```aida_call renders
  // as "Code snippet" — leaving no marker, which reads as a reply with no call
  // in it. And plain prose is markdown-processed, which *rewrites the command*:
  // live, Gemini emitted a pipe as U+2223 DIVIDES inside `Write-Output`. A
  // mangled command is worse than an unparseable one, because it can still run.
  const gem = flowSetupPrompt({ scriptDirectory: 'C:\work', siteLabel: 'Gemini' });

  // Marker outside the block, payload inside it.
  assert.match(gem, /aida_call\n```json\n\{"id":"unique-call-id"[^\n]*\n```/);
  assert.match(gem, /aida_call\n```json\n\{"id":"the-original-call-id","part":2\}\n```/);
  assert.match(gem, /must NOT be inside the block/);
  assert.match(gem, /must be inside one/);
  assert.doesNotMatch(gem, /truncates/, "DeepSeek's reason is not Gemini's");

  // The other two forms are unchanged, and each keeps its own reason.
  const deep = flowSetupPrompt({ scriptDirectory: 'C:\work', siteLabel: 'DeepSeek' });
  assert.match(deep, /truncates code blocks/);
  assert.doesNotMatch(deep, /```/, 'not one backtick may reach a site that truncates them');

  const gpt = flowSetupPrompt({ scriptDirectory: 'C:\work', siteLabel: 'ChatGPT' });
  assert.match(gpt, /```aida_call\n\{"id":"unique-call-id"/);
});

test('the shape Gemini actually renders parses, and the shape it must not send does not', () => {
  // Read verbatim off the live page: marker as prose, payload in a json block,
  // which Gemini labels "JSON". The pipe is the point — it survives here and
  // was rewritten to U+2223 when the same command was sent as prose.
  const live = 'aida_call\n\nJSON\n{"id":"probe-fence-1","command":"Get-ChildItem | Select-Object -First 2","purpose":"fence probe"}\n';
  assert.equal(payloadIncomplete(live), false);
  const call = parseAidaCall(live);
  assert.equal(call.kind, 'command');
  assert.equal(call.id, 'probe-fence-1');
  assert.equal(call.command, 'Get-ChildItem | Select-Object -First 2');

  // No parser rule was added for the label: firstJsonObject scans to the first
  // brace, so "JSON" and "Copy code" are skipped the same way. Keep it that way
  // — a rule per site's label would be a rule per site.
  assert.equal(
    parseAidaCall('aida_call\nCode snippet\n{"id":"c-1","command":"Get-Date","purpose":"x"}').id,
    'c-1',
  );

  // And the shape with the marker swallowed by the fence stays inert. There is
  // nothing left to anchor on, and inventing an anchor would make every code
  // block any model writes executable.
  assert.equal(parseAidaCall('Code snippet\n{"id":"probe-ab-1","command":"Get-ChildItem","purpose":"x"}'), null);
});

test('the unfenced form parses exactly as the fenced one does', () => {
  // The shape read off the live DeepSeek page, verbatim.
  const live = 'aida_call\n{"id":"plain-1","command":"Get-Date -Format o","purpose":"prove a plain-text block survives the DOM"}';
  assert.equal(payloadIncomplete(live), false);
  assert.deepEqual(parseAidaCall(live), {
    kind: 'command',
    id: 'plain-1',
    command: 'Get-Date -Format o',
    purpose: 'prove a plain-text block survives the DOM',
    toDoList: null,
  });
});

/* ---------- the setup prompt teaches one shell's language ---------- */

test('the setup prompt is written in the shell the run will actually use', () => {
  // This is the only place in AIDA that teaches a model to *write* a command
  // rather than run one it was handed, so every example in it is a claim about
  // syntax. Left as PowerShell on a bash machine the model writes
  // `Write-Output`, it fails with "command not found", and it spends the run
  // debugging a language nothing here can run.
  const bash = flowSetupPrompt({ scriptDirectory: '/tmp/work', shell: SHELLS.bash });

  assert.match(bash, /command":"echo hello"/, 'the example is bash');
  assert.ok(!bash.includes('Write-Output'), 'and no PowerShell survives in it');
  assert.ok(!bash.includes('Read-Host'));
  assert.ok(!bash.includes('Add-Content'));
  assert.ok(!bash.includes('.ps1'));
  assert.match(bash, /\.sh file under \/tmp\/work/);
  // Stated as a fact about the machine rather than as an option, because it is
  // not one: the run is pinned to it and a command in the other language cannot
  // be executed by asking.
  assert.match(bash, /Every command in this conversation is Bash, and only Bash/);
});

test('the PowerShell prompt is unchanged by the shell becoming a parameter', () => {
  // A caller written before there were two shells must produce the prompt it
  // always produced — this one has been through several live runs and its
  // wording is load-bearing.
  const before = flowSetupPrompt({ scriptDirectory: 'C:\\work' });
  const explicit = flowSetupPrompt({ scriptDirectory: 'C:\\work', shell: SHELLS.powershell });
  assert.equal(before, explicit, 'PowerShell is still the default');
  assert.match(before, /command":"Write-Output hello"/);
  assert.match(before, /Read-Host/);
  assert.match(before, /\.ps1 file under C:\\work/);
});

test('each shell is told how to wait for nothing, in its own terms', () => {
  // PowerShell has a flag to name; bash has none and needs none, because the
  // runner gives the child no stdin at all. Said as the consequence rather than
  // the mechanism, because the consequence is what changes what to write.
  assert.match(flowSetupPrompt({ shell: SHELLS.powershell }), /-NonInteractive: never use Read-Host/);
  assert.match(flowSetupPrompt({ shell: SHELLS.bash }), /no stdin: never use read/);
});

test('a result prompt names the shell the call was run in', () => {
  // A model that asked for one shell and reads output attributed to another has
  // no way to tell from the text.
  const wire = { callId: 'c1', status: 'ok', output: 'hi' };
  assert.match(aidaResultPrompt(wire, { shellLabel: 'Bash' }), /your requested local Bash call/);
  assert.match(aidaResultPrompt(wire, { shellLabel: 'Bash' }), /another Bash command is required/);
  // Default unchanged, for the same reason the setup prompt's is.
  assert.match(aidaResultPrompt(wire), /your requested local PowerShell call/);
});
