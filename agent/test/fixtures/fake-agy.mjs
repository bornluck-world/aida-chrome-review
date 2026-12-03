#!/usr/bin/env node
// A stand-in for Google's `agy`, for the agent's tests (D512–D517). Run with
// the agent's own Node (`agy/cli.js` runs a `.mjs` path that way). It answers
// as `agy` 1.5.21 did when measured on 2026-12-02, and does what a test says
// through a JSON file named by FAKE_AGY_STATE:
//
//   { "signedOut": true }        every command says "authentication required"
//   { "models": [[id, label]] }  what `agy models` lists
//   { "log": "<path>" }          each run's argv appended, one JSON line each
//   { "update": { version, fail } } `agy update`: writes that version beside
//                                this file, or fails with `fail`'s words (D519)
//
// Nothing here reaches a network or a real account.
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
let state = {};
try {
  if (process.env.FAKE_AGY_STATE) state = JSON.parse(readFileSync(process.env.FAKE_AGY_STATE, 'utf8'));
} catch { /* no state: the defaults */ }
if (state.log) appendFileSync(state.log, `${JSON.stringify({ args, cwd: process.cwd() })}\n`);

const MODELS = state.models ?? [
  ['gemini-4-neon-high', 'Gemini 4 Neon (High)'],
  ['gemini-4-hydrogen-low', 'Gemini 4 Hydrogen (Low)'],
  ['gemini-4-hydrogen-medium', 'Gemini 4 Hydrogen (Medium)'],
  ['claude-opus-5-5-low', 'Claude Opus 5.5 (Low)'],
  // Two of the default ticks (D533); Neon at xhigh is left out on purpose.
  ['gemini-4-hydrogen-xhigh', 'Gemini 4 Hydrogen (XHigh)'],
  ['gemini-4-carbon-high', 'Gemini 4 Carbon (High)'],
];

function signedOut() {
  process.stderr.write('Error: authentication required. Run `agy` to sign in.\n');
  process.exit(1);
}

if (args[0] === 'models') {
  if (state.signedOut) signedOut();
  process.stdout.write('Fetching available models...\n');
  for (const [id, label] of MODELS) process.stdout.write(`${id}\t${label}\n`);
  process.exit(0);
}

// `agy update` (D519): the updater writes the new version beside the binary.
if (args[0] === 'update') {
  const asked = state.update ?? {};
  if (asked.fail) {
    process.stderr.write(`${asked.fail}\n`);
    process.exit(1);
  }
  if (asked.version) {
    writeFileSync(join(dirname(fileURLToPath(import.meta.url)), 'agy.version.json'), JSON.stringify({ schemaVersion: 1, version: asked.version }));
    process.stdout.write(`Updated agy to ${asked.version}.\n`);
  } else {
    process.stdout.write('agy is up to date.\n');
  }
  process.exit(0);
}

// `agy conversations compact --yes <id>`: shrinks it on disk (logged above).
if (args[0] === 'conversations' && args[1] === 'compact') {
  process.stdout.write(`Compacted 1 conversation (${args[3]}); originals kept as backups.\n`);
  process.exit(0);
}

// `agy -p /usage --output-format json`: the report as data, at no cost, as
// 1.5.21 answered it. `state.usage` replaces the groups; `state.usageBroken`
// answers as a model would have.
if (args[0] === '-p' && args[1] === '/usage') {
  if (state.signedOut) signedOut();
  if (state.usageBroken) {
    process.stdout.write(JSON.stringify({ conversation_id: 'c-1', status: 'ERROR', response: '', error: 'quota service unavailable' }));
    process.exit(1);
  }
  const groups = state.usage ?? [
    { name: 'Gemini Models', description: 'Models within this group: Gemini 4 Neon, Gemini 4 Carbon, Gemini 4 Hydrogen',
      buckets: [
        { id: 'gemini-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 0.9887683987617493, reset_time: '2026-12-08T09:32:25Z' },
        { id: 'gemini-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: 0.9909665584564209, reset_time: '2026-12-01T23:15:55Z' },
      ] },
    { name: 'Claude and GPT models', description: 'Models within this group: Claude Opus 5.5, Claude Sonnet 5.5',
      buckets: [
        { id: '3p-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 0.9060916304588318, reset_time: '2026-12-03T10:51:57Z' },
        { id: '3p-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' },
      ] },
  ];
  process.stdout.write(JSON.stringify({
    conversation_id: '', status: 'SUCCESS', response: 'Gemini Models\tWeekly Limit Remaining\t99%\n', duration_seconds: 0, num_turns: 0,
    usage: { input_tokens: 0, output_tokens: 0, thinking_tokens: 0, cache_read_tokens: 0, total_tokens: 0 },
    command: { name: 'usage', data: { description: 'Within each group, models share a weekly limit and a 5-hour limit.', groups } },
  }));
  process.exit(0);
}

// A turn: `--input-format stream-json --output-format stream-json`, the
// message on stdin, as 1.5.21 streams it. State:
//   reply       what it answers (default "ok: " and the message's start)
//   thinking    thinking tokens on its step
//   error       answer with an ERROR result carrying this
//   gone        ids that --conversation does not find
//   holdMs      wait this long before answering (for Stop)
//   pidFile     write its pid there
const flag = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
if (flag('--input-format') === 'stream-json') {
  const { randomUUID } = await import('node:crypto');
  const { existsSync, writeFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  if (state.pidFile) writeFileSync(state.pidFile, String(process.pid));
  let input = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) input += chunk;
  // Each stdin line is a turn of its own in this run, as agy does (D558).
  const lines = input.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const contents = lines.map((l) => l?.message?.content ?? '');
  const content = contents[0] ?? '';
  const agentPath = join(process.cwd(), '.agents', 'agents', `${flag('--agent')}.md`);
  const agentText = existsSync(agentPath) ? readFileSync(agentPath, 'utf8') : null;
  const pluginsPath = join(process.cwd(), '.agents', 'plugins.json');
  if (state.log) {
    appendFileSync(state.log, `${JSON.stringify({ turn: true, args, cwd: process.cwd(), content, contents, agent: agentText, plugins: existsSync(pluginsPath) ? JSON.parse(readFileSync(pluginsPath, 'utf8')) : null })}\n`);
  }
  const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
  const asked = flag('--conversation');
  if (state.signedOut) {
    out({ conversation_id: '', status: 'ERROR', response: '', error: 'authentication required' });
    process.stderr.write('error: authentication required\n');
    process.exit(1);
  }
  if (asked && (state.gone ?? []).includes(asked)) {
    out({ conversation_id: asked, status: 'ERROR', response: '', error: `conversation "${asked}" not found`, num_turns: 0 });
    process.stderr.write(`error: conversation "${asked}" not found\n`);
    process.exit(1);
  }
  const id = asked ?? randomUUID();
  out({ event: 'init', conversation_id: id, init: { model: flag('--model'), cwd: process.cwd(), tools: [], permission_mode: 'request-review' } });
  // Every line but the last: its turn, answered "OK" (D558); `state.condenseAt`
  // marks a `checkpoint` after that line, as agy condensing what it read.
  for (let k = 0; k < contents.length - 1; k += 1) {
    out({ event: 'step_update', step_update: { conversation_id: id, step_index: 10 + 3 * k, state: 'DONE', step_type: 'user_input' } });
    out({ event: 'step_update', step_update: { conversation_id: id, step_index: 11 + 3 * k, state: 'DONE', step_type: 'agent_response', text_delta: 'OK' } });
    if (state.condenseAt === k) out({ event: 'step_update', step_update: { conversation_id: id, step_index: 12 + 3 * k, state: 'DONE', step_type: 'checkpoint', text_delta: 'Condensed.' } });
  }
  out({ event: 'step_update', step_update: { conversation_id: id, step_index: 0, state: 'DONE', step_type: 'user_input' } });
  if (state.holdMs) await new Promise((r) => setTimeout(r, state.holdMs));
  if (state.error) {
    out({ event: 'step_update', step_update: { conversation_id: id, step_index: 1, state: 'DONE', step_type: 'error_message', text_delta: state.error } });
    out({ event: 'result', result: { conversation_id: id, status: 'ERROR', response: '', error: state.error, num_turns: 1 } });
    process.exit(1);
  }
  // `state.call`: { name, arguments } — call that tool of MCP server `aida`
  // as agy does: start the server its folder declares, list, call, and
  // refuse a tool `--settings` does not allow. The answer is the tool's text.
  let toolText = null;
  if (state.call) {
    const { spawn } = await import('node:child_process');
    const settings = JSON.parse(flag('--settings') ?? '{}');
    const allowed = settings?.permissions?.allow ?? [];
    const cfgPath = join(process.cwd(), '.agents', 'mcp_config.json');
    const cfg = existsSync(cfgPath) ? JSON.parse(readFileSync(cfgPath, 'utf8')) : { mcpServers: {} };
    const server = cfg.mcpServers?.aida;
    const tool = { name: 'call_mcp_tool', parameters: { ServerName: 'aida', ToolName: state.call.name, Arguments: state.call.arguments ?? {} } };
    out({ event: 'step_update', step_update: { conversation_id: id, step_index: 2, state: 'ACTIVE', step_type: 'tool', tool_info: tool } });
    if (!server) {
      toolText = 'no MCP server aida';
    } else if (!allowed.includes(`mcp(aida/${state.call.name})`)) {
      toolText = `permission check failed for mcp "aida/${state.call.name}": user denied permission`;
    } else {
      const relay = spawn(server.command, server.args, { env: process.env, stdio: ['pipe', 'pipe', 'inherit'] });
      relay.stdout.setEncoding('utf8');
      let buf = '';
      const waiting = new Map();
      relay.stdout.on('data', (d) => {
        buf += d;
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const msg = JSON.parse(buf.slice(0, i));
          buf = buf.slice(i + 1);
          waiting.get(msg.id)?.(msg);
        }
      });
      let n = 0;
      const rpc = (method, params) => new Promise((resolve) => {
        n += 1;
        waiting.set(n, resolve);
        relay.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: n, method, params })}\n`);
      });
      await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fake-agy', version: '0' } });
      relay.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
      const list = await rpc('tools/list', {});
      if (state.log) appendFileSync(state.log, `${JSON.stringify({ listed: list.result?.tools?.map((t) => t.name) ?? [] })}\n`);
      const called = await rpc('tools/call', { name: state.call.name, arguments: state.call.arguments ?? {} });
      relay.kill();
      const blocks = called.result?.content ?? [];
      toolText = blocks.map((b) => (b.type === 'text' ? b.text : `[${b.type} ${b.mimeType ?? ''}]`)).join(' | ');
      if (called.result?.isError) toolText = `ERROR ${toolText}`;
    }
    out({ event: 'step_update', step_update: { conversation_id: id, step_index: 2, state: 'DONE', step_type: 'tool', tool_info: { ...tool, output: toolText } } });
  }
  // `state.draw`: a picture's name — drawn with agy's own generate_image,
  // only when the agent allows it, into brain/<id>/<name>_<ms>.png as 1.5.21
  // saves its pictures.
  let drew = null;
  if (state.draw) {
    const allowedTools = /\ntools: \[([^\]]*)\]/.exec(agentText ?? '')?.[1] ?? '';
    if (allowedTools.includes('generate_image')) {
      const { mkdirSync } = await import('node:fs');
      const { homedir } = await import('node:os');
      const dir = join(homedir(), '.gemini', 'antigravity-cli', 'brain', id);
      mkdirSync(dir, { recursive: true });
      drew = join(dir, `${state.draw}_${Date.now()}.png`);
      const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAYAAAC56t6BAAAAEUlEQVR4nGP8z8Dwn4GBgQEAFxsCAUnVIk0AAAAASUVORK5CYII=', 'base64');
      writeFileSync(drew, png);
      out({ event: 'step_update', step_update: { conversation_id: id, step_index: 2, state: 'DONE', step_type: 'tool', tool_info: { name: 'generate_image', parameters: { ImageName: state.draw } } } });
    }
  }
  // `state.checkpoint`: agy condensing its own context, as a `checkpoint` step.
  if (state.checkpoint) out({ event: 'step_update', step_update: { conversation_id: id, step_index: 3, state: 'DONE', step_type: 'checkpoint', text_delta: state.checkpoint } });
  const reply = state.reply ?? (drew ? `drew ${drew}` : toolText !== null ? `tool said: ${toolText}` : `ok: ${String(content).slice(0, 40)}`);
  const half = Math.ceil(reply.length / 2);
  const usage = { input_tokens: 2000, output_tokens: 30, thinking_tokens: state.thinking ?? 0, cache_read_tokens: asked ? 6000 : 0, total_tokens: 2030 };
  out({ event: 'step_update', step_update: { conversation_id: id, step_index: 1, state: 'ACTIVE', step_type: 'agent_response', text_delta: reply.slice(0, half) } });
  out({ event: 'step_update', step_update: { conversation_id: id, step_index: 1, state: 'DONE', step_type: 'agent_response', text_delta: `${reply.slice(half)}\n`, usage } });
  out({ event: 'some_new_event', x: 1 });
  out({ event: 'result', result: { conversation_id: id, status: 'SUCCESS', response: `${reply}\n`, num_turns: 3, usage: { input_tokens: 99999, output_tokens: 99999 } } });
  // Once what it wrote has gone: a long reply to a pipe is cut short by an exit straight after.
  process.stdout.write('', () => process.exit(0));
}

process.stderr.write(`fake agy: no answer for ${JSON.stringify(args)}\n`);
process.exit(2);
