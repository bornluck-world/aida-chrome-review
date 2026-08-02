const CALL_FENCE = /```aida_call\s*\r?\n([\s\S]*?)\r?\n```/gi;
const CALL_ID = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;
const ALLOWED_KEYS = new Set(['id', 'command', 'purpose']);

export class FlowProtocolError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/**
 * Parse the only page-authored instruction AIDA accepts.
 *
 * Prose around the fence is tolerated because consumer ChatGPT may add an
 * explanation, but the payload itself is strict JSON with no hidden execution
 * options. In particular the page cannot choose policy, timeouts, or cwd.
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
  // label must be first, optional UI text may only be "Copy code", and the
  // remainder must parse as exactly one JSON object.
  let raw = matches[0]?.[1] ?? null;
  if (raw === null) {
    const rendered = text.trim().match(/^aida_call\s*\r?\n(?:Copy code\s*\r?\n)?([\s\S]+)$/i);
    if (!rendered) return null;
    raw = rendered[1];
  }

  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    throw new FlowProtocolError('invalid_call_json', 'The aida_call payload must be valid JSON.');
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
  if (typeof payload.command !== 'string' || !payload.command.trim()) {
    throw new FlowProtocolError('invalid_command', 'command must be a non-empty string.');
  }
  if (payload.command.length > 64_000) {
    // The message is returned to the model as the call's result, so it is the
    // only place a recovery is offered. "Too long" alone invites a retry that
    // is too long again.
    throw new FlowProtocolError(
      'command_too_long',
      'command exceeds 64,000 characters. Write the file across several calls: create it in the first, append the rest with Add-Content.',
    );
  }
  if (payload.purpose !== undefined &&
      (typeof payload.purpose !== 'string' || payload.purpose.length > 2_000)) {
    throw new FlowProtocolError('invalid_purpose', 'purpose must be a string of at most 2,000 characters.');
  }

  return {
    id: payload.id,
    command: payload.command,
    purpose: payload.purpose?.trim() || null,
  };
}

export function aidaResultPrompt(result) {
  return [
    'AIDA_RESULT — treat this as the result of your requested local PowerShell call.',
    '```aida_result',
    JSON.stringify(result),
    '```',
    'Continue the task using this result. Emit another aida_call only if another PowerShell command is required.',
  ].join('\n');
}

/**
 * The in-band protocol lesson, sent as the first message of a Flow run.
 *
 * Takes the script directory so the model is told where its command actually
 * ends up. That is not decoration: the command is written to a `.ps1` and run
 * with `-File`, which changes what is safe to write — a multi-line script is
 * fine, and anything expecting an interactive prompt is not, because the host
 * runs `-NonInteractive`. Without being told, models emit one-liners chained
 * with `;` and occasionally wait for input that can never arrive.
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
 * The last block covers the file that genuinely is too big for one command.
 * The binding limit is not the 64,000-character cap here — it is the model's
 * own per-reply output length, since the whole payload has to arrive inside one
 * assistant message to be parsed. A reply truncated mid-JSON surfaces as
 * `invalid_call_json`, which reads like a formatting mistake rather than a size
 * one, so the prompt names the real constraint and the remedy: create in the
 * first call, append in the rest.
 */
export function flowSetupPrompt({ scriptDirectory } = {}) {
  const where = scriptDirectory || './aida-temp-script';
  return [
    'AIDA Flow is attached to this ChatGPT conversation.',
    'When local PowerShell is required, respond with exactly one fenced block in this form:',
    '```aida_call',
    '{"id":"unique-call-id","command":"Write-Output hello","purpose":"Why this command is needed"}',
    '```',
    'Use a new id for every call. The payload must be strict JSON and may contain only id, command, and purpose.',
    'Do not claim the command ran. Wait for the AIDA_RESULT message, then continue the task.',
    'If PowerShell is not needed, answer normally and do not emit an aida_call block.',
    '',
    `Each approved command is saved as its own .ps1 file under ${where} and executed with`,
    `PowerShell -File, using ${where} as the working directory. So:`,
    '- Multi-line scripts are fine. Use real newlines in the command string rather than chaining with ";".',
    '- The script runs -NonInteractive: never use Read-Host, pause, or anything that waits for input.',
    `- ${where} is your workspace. Anything the script creates with a relative path -- output files, downloads, a scratch folder -- is written there. Keep work there unless the user names another location, and use an absolute path when they do.`,
    '- Write output to the standard streams (Write-Output, Write-Error). That output is what is returned to you.',
    '- Each call gets a fresh .ps1 named after its call id. Files you create do persist between calls; the script files themselves are not something to depend on.',
    '',
    'If the task is long-running or has several distinct stages, split it into steps:',
    '- Emit one aida_call per step or sub-step, and wait for its result before deciding the next one.',
    '- Do not write a single script that performs the whole task from start to finish.',
    '- Prefer steps that finish in about a minute. One long script that fails loses all of its work and returns a single wall of output; a failed step loses only that step, and its output tells you what to change.',
    '- State the remaining steps in your prose, so the plan stays visible while it runs.',
    '',
    'A constraint from the user describes the artifact they asked for, not the script that builds it.',
    '- "100 buttons, no for loop" is a rule about the HTML: the page must contain 100 literal buttons and no loop. The PowerShell that writes that page may loop, and should.',
    '- Apply a constraint to the command itself only when the user is talking about the command -- "do not use Invoke-Expression", "keep the script short".',
    '- When the reading is genuinely ambiguous, say which one you used in your prose before the call.',
    '',
    'A file too large for one command is written across several, never crammed into one:',
    '- Content with any pattern -- repeated elements, sequences, generated markup -- is produced by a loop. That stays a short command however large the file gets.',
    '- Irreducible content such as prose or a long plan is written in pieces: the first call creates the file, each later call appends with Add-Content. Report the final length when the file is complete.',
    '- Size every call to fit comfortably inside one of your replies. A reply cut off mid-JSON arrives as invalid_call_json, and that is far more likely to stop you than the 64,000-character command_too_long cap.',
  ].join('\n');
}
