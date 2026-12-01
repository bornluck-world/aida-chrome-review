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

process.stderr.write(`fake agy: no answer for ${JSON.stringify(args)}\n`);
process.exit(2);
