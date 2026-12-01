import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { startTestAgent } from './helpers.js';
import { quotaFromUsage } from '../src/agy/usage.js';
import { readSub } from '../src/subs/store.js';

/**
 * D513: the agy card's quota bars, from `agy -p /usage --output-format json`,
 * which answers without a model call. The fake `agy` answers as 1.5.21 did.
 */
const FAKE = fileURLToPath(new URL('./fixtures/fake-agy.mjs', import.meta.url));
const userHome = mkdtempSync(join(tmpdir(), 'aida-agy-usage-user-'));
const stateFile = join(userHome, 'state.json');
const logFile = join(userHome, 'runs.jsonl');
const prior = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME, FAKE_AGY_STATE: process.env.FAKE_AGY_STATE };
process.env.USERPROFILE = userHome;
process.env.HOME = userHome;
process.env.FAKE_AGY_STATE = stateFile;
after(() => {
  for (const [key, value] of Object.entries(prior)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(userHome, { recursive: true, force: true });
});
const setState = (s) => writeFileSync(stateFile, JSON.stringify({ log: logFile, ...s }));
mkdirSync(join(userHome, '.gemini'), { recursive: true });
writeFileSync(join(userHome, '.gemini', 'google_accounts.json'), JSON.stringify({ active: 'someone@example.com' }));

test("/usage's groups become the card's windows, a never-used reset is none, and fractions are kept in 0–1", () => {
  const quota = quotaFromUsage({
    status: 'SUCCESS',
    command: { name: 'usage', data: { groups: [
      { name: 'Gemini Models', buckets: [
        { id: 'gemini-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 0.25, reset_time: '2026-12-08T09:32:25Z' },
        { id: 'gemini-5h', window: '5h', remaining_fraction: 1.7, reset_time: '1970-01-01T00:00:00Z' },
      ] },
      { name: 'Claude and GPT models', buckets: [{ id: '3p-5h', name: 'Five Hour Limit Remaining', remaining_fraction: 'x' }] },
      { name: 'Empty', buckets: null },
    ] } },
  });
  assert.deepEqual(quota, {
    windows: [
      { group: 'Gemini Models', name: 'Weekly Limit Remaining', remainingFraction: 0.25, resetTime: '2026-12-08T09:32:25Z' },
      { group: 'Gemini Models', name: '5h', remainingFraction: 1, resetTime: null },
      { group: 'Claude and GPT models', name: 'Five Hour Limit Remaining', remainingFraction: 1, resetTime: null },
    ],
    models: [],
  });
  assert.deepEqual(quotaFromUsage(null), { windows: [], models: [] });
});

test('GET /subs/agy/quota asks agy /usage, and says so when agy is signed out or answers something else', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'aida-agy-usage-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  setState({});
  const agent = await startTestAgent({ home, agy: { path: FAKE } });
  t.after(() => agent.close());
  const auth = { authorization: `Bearer ${agent.token}` };

  const before = await agent.fetch('/subs/agy/quota', { headers: auth });
  assert.equal(before.status, 409, 'not connected yet');

  await agent.fetch('/subs/agy/login', { method: 'POST', headers: auth });
  writeFileSync(logFile, '');
  const res = await agent.fetch('/subs/agy/quota', { headers: auth });
  assert.equal(res.status, 200);
  const quota = await res.json();
  assert.deepEqual(quota.windows.map((w) => [w.group, w.name, Math.round(w.remainingFraction * 100), w.resetTime]), [
    ['Gemini Models', 'Weekly Limit Remaining', 99, '2026-12-08T09:32:25Z'],
    ['Gemini Models', 'Five Hour Limit Remaining', 99, '2026-12-01T23:15:55Z'],
    ['Claude and GPT models', 'Weekly Limit Remaining', 91, '2026-12-03T10:51:57Z'],
    ['Claude and GPT models', 'Five Hour Limit Remaining', 100, null],
  ]);
  assert.deepEqual(quota.models, []);
  const runs = readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(runs.map((r) => r.args), [['-p', '/usage', '--output-format', 'json']], 'one run, these arguments, no model named');

  setState({ usageBroken: true });
  const broken = await agent.fetch('/subs/agy/quota', { headers: auth });
  assert.equal(broken.status, 502);
  assert.match((await broken.json()).detail, /agy \/usage failed: quota service unavailable/);
  assert.ok(readSub('agy', { home }), 'a failed report is not a sign-out');

  setState({ signedOut: true });
  const out = await agent.fetch('/subs/agy/quota', { headers: auth });
  assert.equal(out.status, 409);
  assert.equal(readSub('agy', { home }), null, 'signed out in agy: the card turns signed out');
});
