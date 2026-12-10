import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, statSync, readdirSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { schedulerAgent } from './scheduler-kit.js';
import { loadConfig } from '../src/config.js';
import { PROMPT_LIMIT } from '../src/chat/scheduler.js';

/** `.aida/scheduler.json`, and the limits (chat/scheduler.js). */

test('tasks survive a restart, field for field', async (t) => {
  const kit = await schedulerAgent();
  t.after(() => kit.close());
  const task = kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'keep me', at: kit.clock.t + 60_500 });
  kit.scheduler.sendNow(task.id);
  await kit.drain();
  await kit.scheduler.flush();

  const onDisk = JSON.parse(readFileSync(join(kit.ctx.config.home, 'scheduler.json'), 'utf8'));
  assert.deepEqual(Object.keys(onDisk.tasks[0]).sort(),
    ['armedBy', 'at', 'cacheTtl', 'compactAfter', 'createdAt', 'createdBy', 'cron', 'description', 'effort', 'enabled', 'firedFor', 'id', 'kind', 'lastError', 'lastFiredAt', 'model', 'provider', 'runs', 'sessionId', 'shell', 'showWindow', 'text', 'then', 'updatedAt', 'when']);
  assert.deepEqual(onDisk.tasks[0].runs, [], 'a run over for its chain is not kept (D584)');
  assert.equal(onDisk.tasks[0].state, undefined, 'the live state is never stored');

  const before = kit.scheduler.list(kit.sessionId);
  kit.restart();
  assert.deepEqual(kit.scheduler.list(kit.sessionId), before);
});

test('the file is written for its owner only', { skip: process.platform === 'win32' && 'NTFS ignores the mode bits; the store directory is locked by restrictToOwner instead (D191)' }, async (t) => {
  const kit = await schedulerAgent();
  t.after(() => kit.close());
  kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'private', at: kit.clock.t + 60_500 });
  await kit.scheduler.flush();
  assert.equal(statSync(join(kit.ctx.config.home, 'scheduler.json')).mode & 0o777, 0o600);
});

test('a file that will not parse is set aside, not thrown, and not written over', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'aida-sched-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  writeFileSync(join(home, 'scheduler.json'), '{ not json');
  const kit = await schedulerAgent({ home });
  t.after(() => kit.close());

  assert.deepEqual(kit.scheduler.list(kit.sessionId), []);
  const aside = readdirSync(home).filter((n) => n.startsWith('scheduler.json.unreadable-'));
  assert.equal(aside.length, 1, 'moved aside');
  assert.equal(readFileSync(join(home, aside[0]), 'utf8'), '{ not json', 'with its contents intact');

  kit.scheduler.add({ sessionId: kit.sessionId, prompt: 'fresh', at: kit.clock.t + 60_500 });
  await kit.scheduler.flush();
  assert.ok(existsSync(join(home, 'scheduler.json')));
  assert.equal(readFileSync(join(home, aside[0]), 'utf8'), '{ not json', 'still intact after a save');
});

test('a task that is not one is skipped, and the rest are kept', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'aida-sched-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const good = { id: 't-abc123-0001', sessionId: 'c-x-1', prompt: 'ok', at: 2e12, createdAt: 1e12 };
  writeFileSync(join(home, 'scheduler.json'), JSON.stringify({ tasks: [good, { id: 'nope' }, { ...good, id: 't-abc123-0002', prompt: '' }] }));
  const kit = await schedulerAgent({ home });
  t.after(() => kit.close());
  assert.equal(kit.scheduler.list('c-x-1').length, 1);
});

test('a prompt saved as Prompt only (D363) reads back as a ping (D366)', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'aida-sched-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const base = { sessionId: 'c-x-1', text: 'hello', when: 'at', at: 2e12, createdAt: 1e12 };
  writeFileSync(join(home, 'scheduler.json'), JSON.stringify({ tasks: [
    { ...base, id: 't-abc123-0001', kind: 'prompt', bare: true },
    { ...base, id: 't-abc123-0002', kind: 'prompt', bare: false },
    { ...base, id: 't-abc123-0003', kind: 'command', bare: true },
  ] }));
  const kit = await schedulerAgent({ home });
  t.after(() => kit.close());
  const tasks = kit.scheduler.list('c-x-1');
  assert.deepEqual(tasks.map((x) => x.kind), ['ping', 'prompt', 'command']);
  assert.ok(tasks.every((x) => !('bare' in x)), 'bare is not kept');
});

test('Show window reads back for a command alone; a task saved before it runs in the background (D595)', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'aida-sched-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const base = { sessionId: 'c-x-1', text: 'hello', when: 'at', at: 2e12, createdAt: 1e12 };
  writeFileSync(join(home, 'scheduler.json'), JSON.stringify({ tasks: [
    { ...base, id: 't-abc123-0001', kind: 'command', showWindow: true },
    { ...base, id: 't-abc123-0002', kind: 'command' },
    { ...base, id: 't-abc123-0003', kind: 'prompt', showWindow: true },
    { ...base, id: 't-abc123-0004', kind: 'command', showWindow: 'yes' },
  ] }));
  const kit = await schedulerAgent({ home });
  t.after(() => kit.close());
  assert.deepEqual(kit.scheduler.list('c-x-1').map((x) => x.showWindow), [true, false, false, false]);
});

test('the limits: per conversation and in all', async (t) => {
  const kit = await schedulerAgent({ config: { scheduler: { maxPerConversation: 2, maxTasks: 3 } } });
  t.after(() => kit.close());
  const add = (sessionId) => kit.scheduler.add({ sessionId, prompt: 'p', at: kit.clock.t + 60_500 });
  const first = add(kit.sessionId);
  add(kit.sessionId);
  assert.throws(() => add(kit.sessionId), { code: 'limit_reached', status: 409 });
  assert.throws(() => kit.scheduler.copy(first.id), { code: 'limit_reached' }, 'Copy counts too');
  const other = kit.conversation('Other');
  add(other);
  assert.throws(() => add(kit.conversation('Third')), { code: 'limit_reached' }, 'maxTasks in all');
});

test('a prompt is not empty and no longer than /chat accepts', async (t) => {
  const kit = await schedulerAgent();
  t.after(() => kit.close());
  const add = (prompt) => kit.scheduler.add({ sessionId: kit.sessionId, prompt, at: kit.clock.t + 60_500 });
  assert.throws(() => add('   '), { code: 'empty_prompt' });
  assert.throws(() => add('x'.repeat(PROMPT_LIMIT + 1)), { code: 'prompt_too_long' });
  // The same number as the chat route's ceiling, so the two cannot drift.
  const chat = readFileSync(new URL('../src/routes/chat.js', import.meta.url), 'utf8');
  assert.match(chat, new RegExp(`const MAX_CHARS = ${PROMPT_LIMIT.toLocaleString('en-US').replace(/,/g, '_')};`));
});

test('config refuses a scheduler limit that is not a whole number above 0', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'aida-sched-cfg-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const configFile = join(home, 'config.json');
  writeFileSync(configFile, JSON.stringify({ scheduler: { maxTasks: 0 } }));
  assert.throws(() => loadConfig({ home, configFile }), /scheduler\.maxTasks/);
  writeFileSync(configFile, JSON.stringify({ scheduler: { graceSeconds: 30 } }));
  assert.equal(loadConfig({ home, configFile }).scheduler.graceSeconds, 30);
});
