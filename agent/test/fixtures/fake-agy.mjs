#!/usr/bin/env node
// A stand-in for Google's `agy`, for the agent's tests (D512–D517). Run with
// the agent's own Node (`agy/cli.js` runs a `.mjs` path that way). It answers
// as `agy` 1.5.21 did when measured on 2026-12-02, and does what a test says
// through a JSON file named by FAKE_AGY_STATE:
//
//   { "signedOut": true }        every command says "authentication required"
//   { "models": [[id, label]] }  what `agy models` lists
//   { "log": "<path>" }          each run's argv appended, one JSON line each
//
// Nothing here reaches a network or a real account.
import { appendFileSync, readFileSync } from 'node:fs';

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

process.stderr.write(`fake agy: no answer for ${JSON.stringify(args)}\n`);
process.exit(2);
