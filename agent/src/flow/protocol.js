const CALL_FENCE = /```aida_call\s*\r?\n([\s\S]*?)\r?\n```/gi;
const CALL_ID = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;
const ALLOWED_KEYS = new Set(['id', 'command', 'purpose', 'part', 'toDoList']);

/**
 * Bounds on `toDoList`.
 *
 * Generous enough that no real plan hits them, tight enough that the panel
 * cannot be handed a thousand-line list to render. A model that mistakes the
 * field for somewhere to paste a document gets a refusal it can act on rather
 * than a side panel it has quietly ruined.
 */
const TODO_MAX_ITEMS = 100;
const TODO_MAX_TASK = 500;

/**
 * Validate the optional plan attached to a call.
 *
 * Optional throughout: absent is the normal case for a one-off command, and
 * must never cost the model its call. Returns null when there is nothing to
 * show, so callers can treat "no plan" as one value rather than three.
 */
function parseToDoList(value) {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value)) {
    throw new FlowProtocolError('invalid_todo_list', 'toDoList must be an array of {"task","isDone"} objects.');
  }
  if (value.length > TODO_MAX_ITEMS) {
    throw new FlowProtocolError(
      'invalid_todo_list',
      `toDoList may hold at most ${TODO_MAX_ITEMS} items; this one has ${value.length}.`,
    );
  }
  return value.map((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new FlowProtocolError('invalid_todo_list', `toDoList[${index}] must be an object.`);
    }
    if (typeof item.task !== 'string' || !item.task.trim()) {
      throw new FlowProtocolError('invalid_todo_list', `toDoList[${index}].task must be a non-empty string.`);
    }
    if (item.task.length > TODO_MAX_TASK) {
      throw new FlowProtocolError(
        'invalid_todo_list',
        `toDoList[${index}].task must be at most ${TODO_MAX_TASK} characters.`,
      );
    }
    // Strict. A missing or string "false" would render as done and quietly
    // misreport progress, which is worse than refusing the call.
    if (typeof item.isDone !== 'boolean') {
      throw new FlowProtocolError('invalid_todo_list', `toDoList[${index}].isDone must be true or false.`);
    }
    return { task: item.task.trim(), isDone: item.isDone };
  });
}

export class FlowProtocolError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/**
 * Take the first complete JSON object out of a string, and say if it is cut off.
 *
 * The payload used to be "everything after the marker to the end of the
 * message", which made two ordinary things fatal. A sentence of prose *after*
 * the block — which models write constantly — was swallowed into the payload
 * and broke the parse. And a reply truncated by the model's own output limit
 * was reported as though the JSON were malformed, which is the least useful
 * thing to tell someone whose real problem is that their command is too long.
 *
 * Scanning for the matching brace separates the two: an object that never
 * closes is a truncated reply, and one that closes but will not parse is a
 * genuine syntax error. Strings are tracked so a brace inside a PowerShell
 * command cannot end the scan early.
 */
/**
 * Does this message hold an `aida_call` whose payload has not finished arriving?
 *
 * A reply is read from the page while the page is still writing it, and the
 * poll settles a turn after a short window of unchanged text. On a 20,000
 * character call that window is one poll of stillness in a stream lasting many
 * seconds, and a single pause in rendering settles the turn on half a message.
 * Verified against the real thing: call 137 was a complete, valid 20,660
 * character command that parses cleanly today, and it was refused as "cut off"
 * because AIDA read half of it.
 *
 * An unclosed object is therefore not proof of a truncated *reply* — it is
 * evidence the reply is still being written. The caller waits instead of
 * answering, and only treats it as truncation once the text has stopped
 * growing for far longer than an ordinary settle.
 */
export function payloadIncomplete(text) {
  if (typeof text !== 'string') return false;
  const marker = text.match(/(?:^|\n)[ \t]*(?:```)?aida_call[ \t]*\r?\n/i);
  if (!marker) return false;
  const object = firstJsonObject(text.slice(marker.index + marker[0].length));
  return object.found && !object.complete;
}

/**
 * A call payload that is in the message but not where a call may be issued.
 *
 * Silence was the old answer, and silence is a deadlock: the model believes it
 * has issued a call and waits for a result that will never come, while the run
 * sits in `waiting_chatgpt` looking healthy. That is the exact failure this
 * whole area exists to remove.
 *
 * Refusing by name costs one message and ends the wait. It is deliberately hard
 * to trigger — the payload has to parse *and* carry an `id`, so a sentence that
 * merely mentions `aida_call` is still ignored, and nothing here executes.
 */
function misplacedCall(text) {
  const marker = text.match(/(?:^|\n)[ \t]*(?:```)?aida_call[ \t]*\r?\n/i);
  if (!marker) return null;
  const object = firstJsonObject(text.slice(marker.index + marker[0].length));
  if (!object.found || !object.complete) return null;
  let payload;
  try {
    payload = JSON.parse(object.raw);
  } catch {
    return null;
  }
  if (!payload || typeof payload !== 'object' || typeof payload.id !== 'string') return null;
  throw new FlowProtocolError(
    'call_not_first',
    'An aida_call block was found, but not at the start of your message, so it was NOT run. Send the call as a message containing nothing but the block — put any explanation in a separate message before it.',
  );
}

function firstJsonObject(text) {
  const start = text.indexOf('{');
  if (start === -1) return { found: false };

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i += 1) {
    const char = text[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (inString && char === '\\') {
      escaped = true;
      continue;
    }
    if (char === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;
    if (char === '{') depth += 1;
    else if (char === '}' && --depth === 0) {
      return { found: true, complete: true, raw: text.slice(start, i + 1) };
    }
  }
  return { found: true, complete: false, raw: text.slice(start) };
}

/**
 * Parse the only page-authored instruction AIDA accepts.
 *
 * Prose around the fence is tolerated because consumer ChatGPT may add an
 * explanation, but the payload itself is strict JSON with no hidden execution
 * options. In particular the page cannot choose policy, timeouts, or cwd.
 *
 * Returns one of two shapes, tagged by `kind`:
 *
 * - `command` — run this. The original and only executing form.
 * - `part_request` — send part N of an earlier result. Executes **nothing**,
 *   which is why `part` and `command` together are refused rather than merged:
 *   a payload that both runs a command and pages a result would be two requests
 *   wearing one id, and the executing half would ride in on the harmless one.
 *
 * A part request deliberately reuses the original call's `id` — that is what
 * says which result it is paging — so callers must not put it through the
 * duplicate-id check that protects command calls.
 */
export function parseAidaCall(text) {
  if (typeof text !== 'string') return null;
  const matches = [...text.matchAll(CALL_FENCE)];
  if (matches.length > 1) {
    throw new FlowProtocolError('multiple_calls', 'One assistant message may contain only one aida_call block.');
  }

  // ChatGPT's rendered markdown DOM does not retain the literal backticks.
  // A fenced block arrives through innerText as:
  //
  //   aida_call
  //   {"id":"...", ...}
  //
  // Keep this shape just as strict as the source-markdown form: the language
  // label must be first, optional UI text may only be "Copy code".
  //
  // The **start** anchor is a guard, not an accident. Rendered text is how a
  // model discusses a command as easily as how it issues one, and a marker
  // accepted anywhere in a message would make "here is what you could run"
  // executable. It stays anchored; a call payload found further in is refused
  // by name below rather than run, and rather than ignored in silence.
  let body = matches[0]?.[1] ?? null;
  if (body === null) {
    const rendered = text.trim().match(/^aida_call\s*\r?\n(?:Copy code\s*\r?\n)?([\s\S]+)$/i);
    if (!rendered) return misplacedCall(text);
    body = rendered[1];
  }

  const object = firstJsonObject(body);
  // A marker with no object after it is prose that mentioned the word.
  if (!object.found) return null;
  if (!object.complete) {
    throw new FlowProtocolError(
      'invalid_call_json',
      'The aida_call payload is cut off — it ends before the JSON object closes, which means your reply hit its own length limit. Do not resend it unchanged: shorten the command, or write the content in several calls (create the file first, then append with Add-Content).',
    );
  }

  let payload;
  try {
    payload = JSON.parse(object.raw);
  } catch {
    throw new FlowProtocolError(
      'invalid_call_json',
      'The aida_call payload is not valid JSON. The usual cause is a real line break inside a string — every newline in "command" must be written as \\n, and every backslash and double quote must be escaped.',
    );
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new FlowProtocolError('invalid_call', 'The aida_call payload must be a JSON object.');
  }

  const unknown = Object.keys(payload).filter((key) => !ALLOWED_KEYS.has(key));
  if (unknown.length) {
    throw new FlowProtocolError('unknown_call_fields', `Unsupported aida_call fields: ${unknown.join(', ')}.`);
  }
  if (typeof payload.id !== 'string' || !CALL_ID.test(payload.id)) {
    throw new FlowProtocolError('invalid_call_id', 'id must be 1-128 safe identifier characters.');
  }

  if (payload.part !== undefined) {
    if (!Number.isInteger(payload.part) || payload.part < 1) {
      throw new FlowProtocolError('invalid_part', 'part must be a whole number of 1 or more.');
    }
    if (payload.command !== undefined) {
      throw new FlowProtocolError(
        'invalid_part_request',
        'A part request sends part of an earlier result and must not carry a command. Emit them as separate calls.',
      );
    }
    if (payload.purpose !== undefined || payload.toDoList !== undefined) {
      throw new FlowProtocolError(
        'invalid_part_request',
        'A part request takes only id and part.',
      );
    }
    return { kind: 'part_request', id: payload.id, part: payload.part };
  }

  if (typeof payload.command !== 'string' || !payload.command.trim()) {
    throw new FlowProtocolError('invalid_command', 'command must be a non-empty string.');
  }
  // No length cap. A long plan or document arriving as one command is ordinary
  // work, and refusing it made AIDA the thing standing in the way — the body it
  // travels in is no longer capped either (server.js). What still bounds a call
  // is the model's own per-reply output length, which is not ours to raise and
  // shows up as `invalid_call_json` on a truncated reply rather than as a size
  // error.
  if (payload.purpose !== undefined &&
      (typeof payload.purpose !== 'string' || payload.purpose.length > 2_000)) {
    throw new FlowProtocolError('invalid_purpose', 'purpose must be a string of at most 2,000 characters.');
  }

  return {
    kind: 'command',
    id: payload.id,
    command: payload.command,
    purpose: payload.purpose?.trim() || null,
    toDoList: parseToDoList(payload.toDoList),
  };
}

/**
 * Wrap a result for delivery.
 *
 * A part that is not the last one has to say so twice over: in the payload, and
 * in the prose after it. The payload alone is not enough — a model reading
 * `"output"` will act on it, and acting on a third of a directory listing as if
 * it were the whole thing is a wrong answer delivered confidently. So a
 * non-final part states the instruction plainly and gives the exact request that
 * fetches the next one.
 */
export function aidaResultPrompt(result, { siteLabel = 'ChatGPT', shellLabel = 'PowerShell' } = {}) {
  const parts = Number.isInteger(result?.parts) ? result.parts : 1;
  const part = Number.isInteger(result?.part) ? result.part : 1;
  const final = part >= parts;
  // The part-request example has to be written in *this* site's call form.
  //
  // It was a hardcoded ```aida_call fence, on every site, while the setup
  // prompt beside it was already site-aware. On DeepSeek that block is
  // truncated in the DOM and on Gemini its language tag is replaced, so the
  // example told two of the three sites to send something unreadable. Gemini's
  // part chain passed live only because the model followed the setup prompt
  // instead of this instruction — which is luck, not a design.
  const form = CALL_FORMS.get(siteLabel) ?? FENCED_FORM;

  // A timeout has to be spelled out, not left to the payload.
  //
  // On the wire it is a non-zero exit code with partial output, which is
  // exactly what a broken script looks like — so a model reads it as a bug,
  // "fixes" a command that was never wrong, and hits the same wall again. The
  // setup prompt says this too, but that message is far up a long conversation
  // by the time it matters; this one arrives attached to the event.
  const timedOut = result?.error === 'timeout';
  const seconds = Number.isInteger(result?.timeoutMs) ? Math.round(result.timeoutMs / 1000) : null;
  const notice = timedOut
    ? [
      `The command did NOT finish. AIDA stopped it after ${seconds ? `${seconds} seconds` : 'the time limit'}, and the output above is only what it had produced by then.`,
      'This is a time limit, not necessarily a fault in the script. Do not re-send the same command — split the work into steps that each finish well inside the limit, and emit the first step now.',
    ]
    : [];

  // A rejection is not a result, and it must not wear a result's clothes.
  //
  // It travelled the same path as one: the header said "treat this as the
  // result of your requested call" and the tail said "continue the task",
  // about a call that never ran. A model reading that has been told the step
  // is behind it — so it moves on, and the work is silently skipped. Which
  // work, nobody knows: the commonest rejection is a reply cut off mid-JSON,
  // so the command was long, and it is gone from both sides.
  const rejected = result?.status === 'rejected';

  // The output was too long for a message, so it is attached instead. The
  // `output` field still carries a head-and-tail preview — say so plainly, or a
  // model reads the ellipsis as truncated output and starts working around a
  // loss that did not happen.
  const attached = typeof result?.attachedAs === 'string' ? result.attachedAs : null;

  const head = rejected
    ? 'AIDA_REJECTED — your last aida_call was NOT run. Nothing was executed and there is no output.'
    : attached
      ? `AIDA_RESULT — the complete output was too long for a message, so it is ATTACHED to this one as ${attached}.`
      : parts > 1
        ? `AIDA_RESULT — part ${part} of ${parts} of the result of your requested local ${shellLabel} call.`
        : `AIDA_RESULT — treat this as the result of your requested local ${shellLabel} call.`;

  const tail = rejected
    ? [
      'Do not continue as if this step had happened, and do not report it as done.',
      'Read the "error" and "output" fields above, correct the call, and emit it again now.',
    ]
    : attached
    ? [
      `Read the attached file ${attached} for the complete output — all ${result.outputChars} characters of it${
        Number.isInteger(result.outputLines) ? `, ${result.outputLines} lines` : ''}.`,
      'The "output" field above is only the first and last few lines, so that you can see what arrived without opening the file. Nothing was lost and nothing was truncated.',
      `Continue the task using the attachment. Emit another aida_call only if another ${shellLabel} command is required.`,
    ]
    : parts > 1 && !final
    ? [
      `This is NOT the whole output. Do not answer or act as if it were — ${
        parts - part === 1 ? `part ${parts} is` : `parts ${part + 1} to ${parts} are`} still waiting.`,
      'Send exactly this, as your entire next message:',
      ...form.open,
      JSON.stringify({ id: result.callId, part: part + 1 }),
      ...form.close,
      // The last line of the block, which is the line a model weights most, and
      // it used to open with the word "Stop": "Stop requesting parts early only
      // if you already have what the task needs." The intent was permission to
      // stop; the plain reading of the first two words is an order to. Observed
      // live — ChatGPT went silent mid-chain and the run waited on a request it
      // was never going to send.
      //
      // So the imperative is now the behaviour that is actually wanted, the
      // exception is subordinate to it, and silence is ruled out explicitly:
      // stopping early is allowed, disappearing is not.
      'Do not stop here. Keep requesting until the part you receive says it is the final one. If you genuinely have everything the task needs already, say so in your reply instead of going quiet.',
    ]
    : parts > 1
      ? ['That was the final part. You now have the complete output — continue the task.']
      : [`Continue the task using this result. Emit another aida_call only if another ${shellLabel} command is required.`];

  // The notice goes before the tail: "continue the task" is the wrong first
  // instruction to read when the command did not run to completion.
  return [head, '```aida_result', JSON.stringify(result), '```', ...notice, ...tail].join('\n');
}

/**
 * The in-band protocol lesson, sent as the first message of a Flow run.
 *
 * Takes the script directory so the model is told where its command actually
 * ends up. That is not decoration: the command is written to a `.ps1` and run
 * as a script file, which changes what is safe to write — a multi-line script
 * is fine, and anything expecting an interactive prompt is not, because the
 * host runs `-NonInteractive`. Without being told, models emit one-liners
 * chained with `;` and occasionally wait for input that can never arrive.
 *
 * "As a script file" rather than "with -File": the runner invokes the file
 * behind a UTF-8 preamble, because `-File` leaves output on the ANSI code page
 * and mangles anything non-ASCII. Nothing the model needs to know changes, and
 * the wording no longer claims a flag that is not used.
 *
 * It also asks for one call per step on long work. Left alone a model will
 * happily emit a single script for the entire task, which is the worst shape
 * here: the run is opaque until it ends, a failure at the last stage discards
 * everything before it, and the model gets one wall of output to diagnose from
 * instead of a result it can act on between steps.
 *
 * The last block separates the **artifact** from the **generator**. A model
 * writing PowerShell that writes a file has two things in front of it and one
 * set of instructions, so "100 buttons, no for loop" gets applied to the script
 * as well as the page — 100 literal lines instead of a loop that emits 100
 * literal buttons. Both readings satisfy the words; only one satisfies the
 * request. The example is in the prompt deliberately: stated as a bare
 * principle this is the kind of line that gets paraphrased into uselessness.
 *
 * The last block covers the large file. AIDA no longer caps a command at all,
 * so the only limit left is the model's own per-reply output length — the whole
 * payload has to arrive inside one assistant message to be parsed. That one is
 * not ours to raise, and it surfaces as `invalid_call_json` on a truncated
 * reply, which reads like a formatting mistake rather than a size one. So the
 * prompt names it, says to write in one call whenever it fits, and gives
 * create-then-append as the fallback for when it does not.
 *
 * The ordering matters: told only to split, a model splits everything and the
 * removed cap buys nothing.
 */
/**
 * How each site is asked to write a call, because the transcript DOM is not the
 * markdown the model wrote and every site damages it differently.
 *
 * Three forms, one per failure mode, all of which `parseAidaCall` already
 * accepts — `firstJsonObject` scans forward to the first `{`, so a rendered
 * code-block label between the marker and the payload is skipped rather than
 * needing its own rule.
 *
 * **fenced** (ChatGPT, the default) — ```aida_call. Its blocks render in full
 * and keep their language tag, so the marker and the payload travel together.
 *
 * **unfenced** (DeepSeek) — the marker and the JSON both as plain text.
 * DeepSeek truncates a fenced block in the DOM: proven with an A/B inside one
 * message, the same JSON in a ```json fence rendered as
 * `{"id":"probe-1","command":"Get` — 30 characters — while the plain-prose copy
 * beside it arrived complete. The entire `.md-code-block`, banner included, is
 * 46 characters, so nothing recovers the rest. Unfenced costs no capacity:
 * measured at 111, 3,073, 7,577 and 20,079 characters, every payload arrived
 * whole and the largest parsed to a 19,199-character command.
 *
 * **marked** (Gemini) — the marker as plain text, the payload in a ```json
 * block. Gemini needs *both halves* split across the two, because it damages
 * each one in the opposite way:
 *
 * - A fence loses its language tag. ```aida_call arrives as `Code snippet`,
 *   ```json arrives as `JSON`. Put the marker in the fence and there is no
 *   marker left — which reads as a reply containing no call at all, so the run
 *   waits and the model waits.
 * - Plain prose is markdown-processed, and that *rewrites the command*. Live,
 *   Gemini emitted `Write-Output "…$(PSVersionTable.PSVersion)∣Date:(Get-Date)"`
 *   — the pipe had become U+2223 DIVIDES. A command mangled that way is worse
 *   than one that fails to parse, because it can still run.
 *
 * Split across the two, each half lands in the form that survives: the marker
 * as prose (nothing to mangle in `aida_call`), the JSON in a block (verbatim,
 * pipe intact). Verified live — `aida_call\n\nJSON\n{…}` parses unchanged.
 */
const CALL_FORMS = new Map([
  ['DeepSeek', {
    open: ['aida_call'],
    close: [],
    how: 'the word aida_call on its own line, then one line of JSON. Do NOT put it in a code block or use backticks: this site truncates code blocks and the call would arrive cut off.',
  }],
  ['Gemini', {
    open: ['aida_call', '```json'],
    close: ['```'],
    how: 'the word aida_call on its own line as ordinary text, then the JSON in a json code block. Both halves matter: the word must NOT be inside the block, because this site replaces a block\'s language tag with its own label and the word would be lost; and the JSON must be inside one, because this site reformats ordinary text and would rewrite characters in your command.',
  }],
]);

const FENCED_FORM = {
  open: ['```aida_call'],
  close: ['```'],
  how: null,
};

/**
 * What a shell is called in the prompt, and the handful of things the prompt has
 * to say in its own language.
 *
 * The setup prompt is the only place in AIDA that teaches a model to *write* a
 * command rather than merely running one it was given, so every example in it
 * is a claim about syntax. Left as PowerShell on a bash machine the model
 * writes `Write-Output`, the command fails with `command not found`, and it
 * spends the run debugging a language nothing here can run — the same treadmill
 * [D53](../../../SUMMARIZE.md#d53) records for the timeout, arriving from a
 * different direction.
 *
 * Kept to the lines that genuinely differ. Everything about the protocol — the
 * marker, the JSON, one call per step, the plan list — is the same either way
 * and is written once below.
 */
const SHELL_PROMPT = {
  powershell: {
    label: 'PowerShell',
    example: 'Write-Output hello',
    // `-NonInteractive` makes a prompt fail fast rather than hang. Named
    // because a model that assumes a terminal writes `Read-Host` and the step
    // then waits forever against a run that has no way to answer it.
    noInput: 'The script runs -NonInteractive: never use Read-Host, pause, or anything that waits for input.',
    streams: 'Write output to the standard streams (Write-Output, Write-Error). That output is what is returned to you.',
    append: 'Add-Content',
  },
  bash: {
    label: 'Bash',
    example: 'echo hello',
    // No flag to name here — the runner gives the child no stdin at all, so a
    // `read` gets EOF rather than hanging. Said as the consequence rather than
    // as the mechanism, because the consequence is what changes what to write.
    noInput: 'The script runs with no stdin: never use read, or anything that waits for input — it will see end-of-file immediately.',
    streams: 'Write output to the standard streams (echo, printf; errors to >&2). That output is what is returned to you.',
    append: '>>',
  },
};

export function flowSetupPrompt({
  scriptDirectory,
  commandTimeoutMs = 300_000,
  siteLabel = 'ChatGPT',
  shell = null,
} = {}) {
  const where = scriptDirectory || './aida-temp-script';
  const limit = Math.round((commandTimeoutMs || 300_000) / 1000);
  // Defaults to PowerShell so a caller written before there were two shells
  // produces the prompt it always produced.
  const id = shell?.id ?? 'powershell';
  const lang = SHELL_PROMPT[id] ?? SHELL_PROMPT.powershell;
  const extension = shell?.scriptExtension ?? '.ps1';
  // The shape this site is asked for, and why. Naming the actual reason costs
  // one clause and is the difference between an instruction a model follows and
  // one it decides it knows better than.
  const form = CALL_FORMS.get(siteLabel) ?? FENCED_FORM;
  const { open, close } = form;
  return [
    `AIDA Flow is attached to this ${siteLabel} conversation.`,
    form.how
      ? `When a local ${lang.label} command is required, respond with exactly this shape — ${form.how}`
      : `When a local ${lang.label} command is required, respond with exactly one fenced block in this form:`,
    ...open,
    `{"id":"unique-call-id","command":"${lang.example}","purpose":"Why this command is needed","toDoList":[{"task":"What this step does","isDone":false}]}`,
    ...close,
    'Use a new id for every call. The payload must be strict JSON and may contain only id, command, purpose, and toDoList.',
    'Send the block as a message containing nothing else. A block that is not at the start of your message is not run — put any explanation in a separate message before it.',
    'Do not claim the command ran. Wait for the AIDA_RESULT message, then continue the task.',
    `If a ${lang.label} command is not needed, answer normally and do not emit an aida_call block.`,
    '',
    // The shell is stated as a fact about the machine rather than as an option,
    // because it is not one: the run is pinned to it and a command in the other
    // language cannot be executed by asking.
    `Every command in this conversation is ${lang.label}, and only ${lang.label}. This machine runs it; write for it and for nothing else.`,
    `Each approved command is saved as its own ${extension} file under ${where} and executed with`,
    `${lang.label} as a script file, using ${where} as the working directory. So:`,
    '- Multi-line scripts are fine, and are better than chaining with ";". Write each line break as \\n inside the JSON string: a real line break inside a JSON string is invalid JSON and the whole call is rejected. Backslashes and double quotes must be escaped too.',
    `- ${lang.noInput}`,
    `- ${where} is your workspace. Anything the script creates with a relative path -- output files, downloads, a scratch folder -- is written there. Keep work there unless the user names another location, and use an absolute path when they do.`,
    `- ${lang.streams}`,
    `- Each call gets a fresh ${extension} named after its call id. Files you create do persist between calls; the script files themselves are not something to depend on.`,
    '',
    'If the task is long-running or has several distinct stages, split it into steps:',
    '- Emit one aida_call per step or sub-step, and wait for its result before deciding the next one.',
    '- Do not write a single script that performs the whole task from start to finish.',
    '- Prefer steps that finish in about a minute. One long script that fails loses all of its work and returns a single wall of output; a failed step loses only that step, and its output tells you what to change.',
    `- A command is stopped after ${limit} seconds and comes back as "error":"timeout" with only the output it managed to produce. That is a ceiling, not a target: a step that needs most of it is a step to split. Re-sending the same command after a timeout just spends another ${limit} seconds.`,
    '- Carry the plan in toDoList so it stays visible while the run works through it. Send every step, not just the current one, and send the whole list again on each call with isDone updated -- the list you send replaces the one before it. Omit toDoList entirely for a one-off command that is not part of a plan.',
    '- toDoList is optional and nothing is refused for lacking it, but on multi-step work it is the only place the plan is readable outside this conversation.',
    '',
    'A constraint from the user describes the artifact they asked for, not the script that builds it.',
    `- "100 buttons, no for loop" is a rule about the HTML: the page must contain 100 literal buttons and no loop. The ${lang.label} that writes that page may loop, and should.`,
    '- Apply a constraint to the command itself only when the user is talking about the command -- "do not use Invoke-Expression", "keep the script short".',
    '- When the reading is genuinely ambiguous, say which one you used in your prose before the call.',
    '',
    'There is no length limit on a command. A long plan or document may be written in one call:',
    '- Content with any pattern -- repeated elements, sequences, generated markup -- is still best produced by a loop. That stays a short command however large the file gets.',
    '- Irreducible content such as prose or a long plan goes in one call whenever it fits in one reply. Do not split what fits.',
    `- Split only when the content will not fit in a single reply of yours: the first call creates the file, each later call appends with ${lang.append}. Report the final length when it is complete.`,
    '- The limit that binds is your own reply length, not anything AIDA imposes. A reply cut off mid-JSON arrives as invalid_call_json -- if you see that on a large call, split it rather than reformatting it.',
    '',
    'Output too large for one message comes back to you in parts, which you pull one at a time:',
    '- A part carries "part" and "parts" -- for example part 1 of 7. Everything before the last part is incomplete output.',
    '- Ask for the next one with a call carrying only id and part, where id is the ORIGINAL call id:',
    ...open,
    '{"id":"the-original-call-id","part":2}',
    ...close,
    '- A part request must not carry a command. If you also need to run something, emit that as its own separate call.',
    '- Do not answer from a partial result. Keep requesting until the part you receive is the last one, unless you already have what the task needs -- stopping early is allowed and nothing more is sent.',
    `- Every part also carries outputPath, the file holding the complete output. Reading that file with ${lang.label} is often faster than pulling every part, and it stays on disk either way.`,
  ].join('\n');
}
