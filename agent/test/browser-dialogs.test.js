import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The visibility check every attach starts with (bringToFront): a page in front says so. */
const shown = (method, params) => method === 'Runtime.evaluate' && params?.expression === 'document.visibilityState';
const SHOWN = { result: { value: 'visible', type: 'string' } };

import {
  attachToPage,
  answerDialogs,
  dialogReply,
  dialogLine,
  setDialogPolicy,
  currentDialogPolicy,
  evaluateIn,
  uploadFiles,
  guardDialogs,
  guardFiles,
  runGuard,
  takeGuardLog,
  pageActivity,
  busiestRenderer,
  blockedMessage,
  GUARD_MS,
} from '../../cdp/cdp.mjs';

/**
 * A page's alert, confirm, prompt or "Leave site?" opened by AIDA's own CDP
 * command is answered by AIDA (D333), during the command and, through the
 * guard, for a while after it.
 *
 * The fake follows what Chrome 155 did when measured: the dialog event comes
 * on the *page's* session (a frame's too), `Page.handleJavaScriptDialog`
 * closes it, and a page already held by a dialog never answers `Page.enable`.
 */
function fakeSession({ blocked = false, noPage = false, targets, cpu = null } = {}) {
  let reading = 0;
  const handlers = new Map();
  const sent = [];
  const session = {
    sent,
    closed: false,
    close() { this.closed = true; },
    on(method, fn) {
      if (!handlers.has(method)) handlers.set(method, []);
      handlers.get(method).push(fn);
    },
    off(method, fn) {
      const list = handlers.get(method) ?? [];
      const at = list.indexOf(fn);
      if (at !== -1) list.splice(at, 1);
    },
    listeners(method) { return (handlers.get(method) ?? []).length; },
    emit(method, params, sessionId) { [...(handlers.get(method) ?? [])].forEach((fn) => fn(params, sessionId)); },
    onEvaluate: null,
    async send(method, params = {}, sessionId, options) {
      if (shown(method, params)) return SHOWN;
      sent.push({ method, params, sessionId, options });
      if (method === 'Target.getTargets') {
        return { targetInfos: targets ?? [{ targetId: 'T1', type: 'page', url: 'https://example.com/form', title: 'form' }] };
      }
      if (method === 'Target.attachToTarget') return { sessionId: `s-${params.targetId}` };
      if (method === 'Page.enable') {
        if (noPage) throw new Error("'Page.enable' wasn't found (-32601)");
        if (blocked) throw new Error('Page.enable timed out');
        return {};
      }
      if (method === 'Runtime.evaluate') return (await session.onEvaluate?.(params, sessionId)) ?? { result: { value: 'done', type: 'string' } };
      // Each reading adds `cpu` seconds to the second renderer: 1 for a page
      // running a script, 0 for one held by a dialog. None: the browser says nothing.
      if (method === 'SystemInfo.getProcessInfo') {
        if (cpu === null) throw new Error('SystemInfo.getProcessInfo timed out');
        reading += 1;
        return { processInfo: [{ type: 'browser', id: 1, cpuTime: 9 }, { type: 'renderer', id: 7, cpuTime: 2 }, { type: 'renderer', id: 8, cpuTime: 5 + cpu * reading }] };
      }
      return {};
    },
  };
  return session;
}

const tick = () => new Promise((r) => setImmediate(r));
const answered = (session) => session.sent.filter((c) => c.method === 'Page.handleJavaScriptDialog');

/* ---------- which button ---------- */

test('the button pressed: OK, or Leave; Cancel or Stay when asked; an alert only ever OK', () => {
  const alert = { type: 'alert', message: 'Saved' };
  const confirm = { type: 'confirm', message: 'Delete it?' };
  const prompt = { type: 'prompt', message: 'Name?', defaultPrompt: 'Ann' };
  const leave = { type: 'beforeunload', message: '' };

  assert.deepEqual(dialogReply(alert), { accept: true });
  assert.deepEqual(dialogReply(alert, { answer: 'dismiss' }), { accept: true }, 'an alert has no Cancel');
  assert.deepEqual(dialogReply(confirm), { accept: true });
  assert.deepEqual(dialogReply(confirm, { answer: 'dismiss' }), { accept: false });
  assert.deepEqual(dialogReply(prompt), { accept: true, promptText: 'Ann' }, 'OK without typing keeps the default');
  assert.deepEqual(dialogReply(prompt, { promptText: 'Bo' }), { accept: true, promptText: 'Bo' });
  assert.deepEqual(dialogReply(prompt, { answer: 'dismiss', promptText: 'Bo' }), { accept: false });
  assert.deepEqual(dialogReply({ type: 'prompt', message: 'x' }), { accept: true, promptText: '' });
  assert.deepEqual(dialogReply(leave), { accept: true });

  assert.equal(dialogLine(alert, { accept: true }), 'alert "Saved" — pressed OK');
  assert.equal(dialogLine(confirm, { accept: false }), 'confirm "Delete it?" — pressed Cancel');
  assert.equal(dialogLine(prompt, { accept: true, promptText: 'Ann' }), 'prompt "Name?" — pressed OK, answering "Ann"');
  assert.equal(dialogLine(leave, { accept: true }), 'beforeunload — pressed Leave');
  assert.equal(dialogLine(leave, { accept: false }), 'beforeunload — pressed Stay');
  const long = dialogLine({ type: 'alert', message: `a\n${'x'.repeat(400)}` }, { accept: true });
  assert.ok(long.length < 240 && long.includes('…') && !long.includes('\n'));
});

test('--dialog takes accept or dismiss and nothing else', () => {
  const before = currentDialogPolicy();
  try {
    assert.deepEqual(setDialogPolicy({ answer: 'dismiss', promptText: 'x' }), { answer: 'dismiss', promptText: 'x' });
    assert.throws(() => setDialogPolicy({ answer: 'cancel' }), /--dialog takes accept or dismiss/);
  } finally {
    setDialogPolicy(before);
  }
});

/* ---------- answering while attached ---------- */

test('every attach answers the page\'s dialogs, on the session that raised them, and says what it pressed', async () => {
  const session = fakeSession();
  const said = [];
  const stop = await answerDialogs(session, 's-T1', { answer: 'accept', promptText: null }, { onAnswer: (line) => said.push(line) });
  const enable = session.sent.find((c) => c.method === 'Page.enable');
  assert.equal(enable.sessionId, 's-T1');
  assert.equal(enable.options.timeoutMs, 15_000, 'a slow page is waited on for fifteen seconds in all, not taken for a dialog at three (D554)');

  session.emit('Page.javascriptDialogOpening', { type: 'confirm', message: 'Sure?' }, 's-T1');
  await tick();
  assert.deepEqual(answered(session).map((c) => [c.params, c.sessionId]), [[{ accept: true }, 's-T1']]);
  assert.deepEqual(said, ['confirm "Sure?" — pressed OK']);

  session.emit('Page.javascriptDialogOpening', { type: 'alert', message: 'theirs' }, 's-OTHER');
  await tick();
  assert.equal(answered(session).length, 1, 'another page\'s dialog is not this one\'s to answer');

  stop();
  assert.equal(session.listeners('Page.javascriptDialogOpening'), 0);
});

test('attachToPage turns answering on by default, before the file chooser, and a worker still attaches', async () => {
  const session = fakeSession();
  await attachToPage(session, 'T1');
  const order = session.sent.map((c) => c.method);
  assert.ok(order.indexOf('Page.enable') < order.indexOf('Page.setInterceptFileChooserDialog'), 'the bounded call first');
  assert.equal(session.listeners('Page.javascriptDialogOpening'), 1);

  const off = fakeSession();
  await attachToPage(off, 'T1', { dialogs: null });
  assert.equal(off.listeners('Page.javascriptDialogOpening'), 0, 'off when asked');

  const worker = fakeSession({ noPage: true });
  assert.equal(await attachToPage(worker, 'W1'), 's-W1');
  assert.equal(worker.listeners('Page.javascriptDialogOpening'), 0);
});

// D554: not answering is not taken to mean a dialog. The renderers' CPU says
// which: a page running a script keeps a core busy, a page held by a dialog
// leaves every renderer idle (both measured on Chrome 155 in a window).
test('a page that does not answer and is idle is named as most likely a dialog, with what to do', async () => {
  const session = fakeSession({ blocked: true, cpu: 0 });
  await assert.rejects(attachToPage(session, 'T1'), (err) => {
    assert.equal(err.code, 'page_blocked');
    assert.equal(err.cause, 'idle');
    assert.match(err.message, /did not answer for \d+ seconds and is not busy — most likely a dialog/);
    assert.match(err.message, /ask the user to look at that tab and close what is on it/);
    return true;
  });
  assert.equal(session.listeners('Page.javascriptDialogOpening'), 0);
  assert.ok(!session.sent.some((c) => c.method === 'Page.setInterceptFileChooserDialog'), 'not waited on a second time');
  assert.ok(session.sent.filter((c) => c.method === 'SystemInfo.getProcessInfo').every((c) => c.sessionId === undefined), 'asked of the browser, not the page');
});

test('a page that does not answer while a script keeps a core busy is named busy, not a dialog', async () => {
  const session = fakeSession({ blocked: true, cpu: 1 });
  await assert.rejects(attachToPage(session, 'T1'), (err) => {
    assert.equal(err.code, 'page_blocked');
    assert.equal(err.cause, 'busy');
    assert.match(err.message, /it is busy .*not held by a dialog\. Try again in a little while/);
    assert.doesNotMatch(err.message, /most likely a dialog/);
    return true;
  });
});

test('when the browser gives no reading, neither cause is claimed', async () => {
  const session = fakeSession({ blocked: true });
  await assert.rejects(attachToPage(session, 'T1'), (err) => {
    assert.equal(err.cause, 'unknown');
    assert.match(err.message, /may be busy, still loading, or held by a dialog/);
    assert.match(err.message, /Try again in a little while/);
    return true;
  });
});

test('a slow page is waited on, said on stderr, and attached when it answers', async () => {
  const session = fakeSession({ cpu: 1 });
  const plain = session.send;
  session.send = (method, params, sessionId, options) => (method === 'Page.enable'
    ? (session.sent.push({ method, params, sessionId, options }), new Promise((r) => setTimeout(() => r({}), 60)))
    : plain(method, params, sessionId, options));
  const said = [];
  const stop = await answerDialogs(session, 's-T1', undefined, { enableMs: 10, waitMs: 5_000, onWait: (line) => said.push(line) });
  assert.equal(typeof stop, 'function');
  assert.equal(session.listeners('Page.javascriptDialogOpening'), 1, 'still answering dialogs');
  assert.equal(session.sent.find((c) => c.method === 'Page.enable').options.timeoutMs, 5_000, 'one Page.enable, given the whole wait');
  assert.equal(said.length, 2);
  assert.match(said[0], /has not answered in 0 s; waiting up to 5 s — a busy or loading page answers late, a dialog not at all/);
  assert.match(said[1], /answered after \d+ s: it was busy, not held by a dialog/);
});

test('the busiest renderer is read between two readings, and nothing is claimed without both', () => {
  const at = (ms, pairs) => ({ at: ms, cpu: new Map(pairs) });
  assert.equal(busiestRenderer(at(0, [[1, 1], [2, 4]]), at(2_000, [[1, 1.2], [2, 6]])), 1);
  assert.equal(busiestRenderer(at(0, [[1, 1]]), at(1_000, [[1, 1]])), 0);
  assert.equal(busiestRenderer(null, at(1_000, [[1, 1]])), null);
  assert.equal(busiestRenderer(at(0, [[1, 1]]), null), null);
  assert.equal(busiestRenderer(at(0, [[1, 1]]), at(1_000, [[3, 9]])), null, 'a renderer seen only once says nothing');
  assert.match(blockedMessage('idle', 15), /^the page did not answer for 15 seconds and is not busy/);
});

test('a tab held by a dialog does not hold up choosing between tabs', async () => {
  const session = fakeSession();
  await pageActivity(session, [{ targetId: 'T1' }]);
  const probe = session.sent.find((c) => c.method === 'Runtime.evaluate');
  assert.equal(probe.options.timeoutMs, 1_500);
});

/* ---------- eval and upload ---------- */

test('eval answers the dialog its click opens, then hands the page to the guard before it lets go', async () => {
  const session = fakeSession();
  const order = [];
  session.onEvaluate = async (_params, sessionId) => {
    session.emit('Page.javascriptDialogOpening', { type: 'alert', message: 'Fill in a name' }, sessionId);
    await tick();
    order.push('evaluated');
    return { result: { value: 'clicked', type: 'string' } };
  };
  const guarded = [];
  const value = await evaluateIn('example.com', 'document.querySelector("#go").click(); "clicked"', {
    connect: async () => session,
    guard: async (targetId) => { order.push(session.closed ? 'guard after close' : 'guard'); guarded.push(targetId); },
  });
  assert.equal(value, 'clicked');
  assert.deepEqual(answered(session).map((c) => c.params), [{ accept: true }]);
  assert.deepEqual(guarded, ['T1']);
  assert.deepEqual(order, ['evaluated', 'guard'], 'still attached while the guard starts');
  assert.ok(session.closed);
});

test('no guard is left on a page eval could not attach to', async () => {
  const session = fakeSession({ blocked: true });
  const guarded = [];
  await assert.rejects(
    evaluateIn('example.com', '1', { connect: async () => session, guard: async (id) => guarded.push(id) }),
    { code: 'page_blocked' },
  );
  assert.deepEqual(guarded, []);
});

test('upload leaves a guard too', async () => {
  const session = fakeSession();
  const guarded = [];
  const plain = session.send;
  session.send = async (method, params, sessionId, options) => {
    if (method === 'DOM.getDocument') return { root: { nodeId: 1 } };
    if (method === 'DOM.querySelector') return { nodeId: 5 };
    return plain(method, params, sessionId, options);
  };
  await uploadFiles('example.com', [fileURLToPath(import.meta.url)], {
    selector: '#file', connect: async () => session, guard: async (id) => guarded.push(id),
  });
  assert.deepEqual(guarded, ['T1']);
});

/* ---------- the guard ---------- */

function guardHome(t) {
  const dir = mkdtempSync(join(tmpdir(), 'aida-guard-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('one guard per page: the first command starts it and waits until it is attached; the next moves its time on', async (t) => {
  const dir = guardHome(t);
  let clock = 1_000_000;
  const now = () => clock;
  const started = [];
  const start = (targetId, policy) => {
    started.push([targetId, policy.answer]);
    // The guard says it is attached a moment later, as the real one does.
    setTimeout(() => {
      const { lease } = guardFiles(targetId, { dir });
      writeFileSync(lease, JSON.stringify({ ...JSON.parse(readFileSync(lease, 'utf8')), ready: true }));
    }, 20);
    return 4242;
  };
  const policy = { answer: 'accept', promptText: null };

  assert.equal(await guardDialogs('T1', { dir, now: Date.now, start, isAlive: () => true, policy }), 'started');
  assert.deepEqual(started, [['T1', 'accept']]);
  const { lease } = guardFiles('T1', { dir });
  assert.equal(JSON.parse(readFileSync(lease, 'utf8')).pid, 4242);

  writeFileSync(lease, JSON.stringify({ pid: 4242, until: clock + 5_000, ready: true }));
  assert.equal(await guardDialogs('T1', { dir, now, start, isAlive: () => true, policy }), 'extended');
  assert.equal(JSON.parse(readFileSync(lease, 'utf8')).until, clock + GUARD_MS);
  assert.equal(started.length, 1, 'not a second guard');

  assert.equal(await guardDialogs('T1', { dir, now, start, isAlive: () => false, policy, readyMs: 100 }), 'started', 'a dead guard is replaced');
  assert.equal(started.length, 2);

  clock += 10 * GUARD_MS;
  assert.equal(await guardDialogs('T1', { dir, now: () => clock, start: () => null, isAlive: () => true, policy }), 'failed', 'an expired lease is not extended');
  assert.equal(await guardDialogs('T1', { dir, start, policy: null }), 'off');
});

test('a lease is named by the browser\'s port and the page, and nothing else reaches the name', () => {
  const { lease, log } = guardFiles('../../etc/AB12', { port: 19222, dir: '/g' });
  assert.equal(lease, join('/g', '19222-etcAB12.json'));
  assert.equal(log, join('/g', '19222-etcAB12.log'));
  assert.throws(() => guardFiles('../', { dir: '/g' }), /no target/);
});

test('the guard answers while its lease runs, writes what it pressed for the next command, and leaves when it ends', async (t) => {
  const dir = guardHome(t);
  const { lease } = guardFiles('T1', { dir });
  let clock = 0;
  writeFileSync(lease, JSON.stringify({ pid: process.pid, until: 1_000, ready: false }));
  const session = fakeSession();
  const run = runGuard('T1', { connect: async () => session, dir, now: () => clock, pollMs: 5, policy: { answer: 'accept', promptText: null } });

  while (!JSON.parse(readFileSync(lease, 'utf8')).ready) await new Promise((r) => setTimeout(r, 5));
  session.emit('Page.javascriptDialogOpening', { type: 'alert', message: 'Saved!' }, 's-T1');
  await tick();
  assert.deepEqual(answered(session).map((c) => c.sessionId), ['s-T1']);

  clock = 2_000;
  await run;
  assert.ok(!existsSync(lease), 'its lease goes with it');
  assert.ok(session.closed);
  assert.deepEqual(takeGuardLog('T1', { dir }), ['alert "Saved!" — pressed OK']);
  assert.deepEqual(takeGuardLog('T1', { dir }), [], 'read once');
});

test('the guard leaves when the page closes, and leaves a newer guard\'s lease alone', async (t) => {
  const dir = guardHome(t);
  const { lease } = guardFiles('T1', { dir });
  writeFileSync(lease, JSON.stringify({ pid: process.pid, until: Date.now() + 60_000 }));
  const session = fakeSession();
  const run = runGuard('T1', { connect: async () => session, dir, pollMs: 5 });
  while (!JSON.parse(readFileSync(lease, 'utf8')).ready) await new Promise((r) => setTimeout(r, 5));
  session.emit('Target.targetDestroyed', { targetId: 'T1' });
  // Its lease runs a minute more: only the page going can end it this soon.
  const late = new Promise((r) => { setTimeout(() => r('still running'), 1_000).unref(); });
  assert.equal(await Promise.race([run.then(() => 'left'), late]), 'left');
  assert.ok(!existsSync(lease));

  writeFileSync(lease, JSON.stringify({ pid: process.pid, until: Date.now() + 60_000 }));
  const second = fakeSession();
  const again = runGuard('T1', { connect: async () => second, dir, pollMs: 5 });
  while (!JSON.parse(readFileSync(lease, 'utf8')).ready) await new Promise((r) => setTimeout(r, 5));
  writeFileSync(lease, JSON.stringify({ pid: process.pid + 1, until: Date.now() + 60_000 }));
  await again;
  assert.equal(JSON.parse(readFileSync(lease, 'utf8')).pid, process.pid + 1, 'not its lease to remove');
  assert.deepEqual(readdirSync(dir).filter((f) => f.endsWith('.tmp')), []);
});
