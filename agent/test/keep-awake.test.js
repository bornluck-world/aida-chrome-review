import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';

import { createKeepAwake, WINDOWS_SCRIPT, windowsScript } from '../src/desktop/awake.js';

/**
 * The agent's own hold on the machine.
 *
 * Driven against a fake spawn rather than the real one — a suite that actually
 * held a laptop awake for the length of a test run would be a poor trade, and
 * the contract worth checking is the counting and the honesty about failure,
 * neither of which needs a real process.
 */

/** A spawn that records what it was asked for and hands back a killable stub. */
function fakeSpawn({ failWith = null } = {}) {
  const calls = [];
  const children = [];
  const fn = (command, args, options) => {
    calls.push({ command, args, options });
    const child = new EventEmitter();
    child.killed = false;
    child.kill = () => { child.killed = true; child.emit('exit', 0); };
    child.unref = () => {};
    children.push(child);
    if (failWith) queueMicrotask(() => child.emit('error', new Error(failWith)));
    return child;
  };
  return { fn, calls, children };
}

test('each platform is held by a living process, not a flag', () => {
  // The property that makes this safe: kill the agent and the child goes with
  // it, so nothing can leak a permanent hold on somebody's machine.
  for (const [platform, command] of [
    ['darwin', 'caffeinate'],
    ['linux', 'systemd-inhibit'],
    ['win32', 'powershell'],
  ]) {
    const spawned = fakeSpawn();
    const awake = createKeepAwake({ platform, spawnFn: spawned.fn });
    awake.hold('n-1');
    assert.equal(spawned.calls.length, 1, `${platform} takes a hold`);
    assert.equal(spawned.calls[0].command, command);
    assert.equal(awake.status().held, true);
  }
});

test('system by default; display keeps the screen on too (D302)', () => {
  const mac = fakeSpawn();
  createKeepAwake({ platform: 'darwin', spawnFn: mac.fn }).hold('n-1');
  assert.deepEqual(mac.calls[0].args, ['-s'], 'caffeinate -s, not -d, unless asked');
  const macDisplay = fakeSpawn();
  createKeepAwake({ platform: 'darwin', spawnFn: macDisplay.fn }).hold('n-1', 'display');
  assert.deepEqual(macDisplay.calls[0].args, ['-d', '-s']);

  const linux = fakeSpawn();
  createKeepAwake({ platform: 'linux', spawnFn: linux.fn }).hold('n-1', 'display');
  assert.match(linux.calls[0].args.join(' '), /--what=idle:sleep/);

  const win = fakeSpawn();
  createKeepAwake({ platform: 'win32', spawnFn: win.fn }).hold('n-1', 'display');
  // ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED.
  assert.match(win.calls[0].args.at(-1), /SetThreadExecutionState\(2147483651\)/);
  assert.equal(windowsScript('system'), WINDOWS_SCRIPT);
});

test('held at the strongest level anyone wants, and back down when they let go', () => {
  const spawned = fakeSpawn();
  const awake = createKeepAwake({ platform: 'darwin', spawnFn: spawned.fn });
  awake.hold('flow', 'system');
  assert.equal(awake.status().level, 'system');
  awake.hold('n-1', 'display');
  assert.equal(spawned.calls.length, 2, 'started over at the new level');
  assert.deepEqual(spawned.calls[1].args, ['-d', '-s']);
  assert.equal(spawned.children[0].killed, true, 'the old hold is given back');
  assert.equal(awake.status().held, true, 'replacing is not losing it');
  assert.equal(awake.status().level, 'display');
  // Same level again: nothing restarts.
  awake.hold('task:1', 'display');
  assert.equal(spawned.calls.length, 2);
  awake.release('n-1');
  assert.equal(spawned.calls.length, 2, 'the task still wants the screen');
  awake.release('task:1');
  assert.deepEqual(spawned.calls.at(-1).args, ['-s'], 'down to system for the one left');
  assert.equal(awake.status().level, 'system');
  awake.release('flow');
  assert.equal(awake.status().held, false);
});

test('a replaced hold exiting late is not the new hold lost', async () => {
  // A real process exits after `kill()` returns, by signal (code null). The new
  // level's process is already running by then, and must not be forgotten.
  const children = [];
  const spawnFn = () => {
    const child = new EventEmitter();
    child.kill = () => setImmediate(() => child.emit('exit', null));
    child.unref = () => {};
    children.push(child);
    return child;
  };
  const awake = createKeepAwake({ platform: 'darwin', spawnFn });
  awake.hold('flow', 'system');
  awake.hold('n-1', 'display');
  await new Promise((r) => setImmediate(r));
  assert.equal(children.length, 2);
  assert.deepEqual([awake.status().held, awake.status().level], [true, 'display']);
  awake.release('n-1');
  await new Promise((r) => setImmediate(r));
  assert.deepEqual([awake.status().held, awake.status().level], [true, 'system']);
});

test('a running turn holds the screen on; parked on an unread approval, only the machine', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { createTurns } = await import('../src/chat/turns.js');
  const spawned = fakeSpawn();
  const awake = createKeepAwake({ platform: 'darwin', spawnFn: spawned.fn });
  const jobs = { pauseApproval: () => true, resumeApproval: () => {} };
  const turns = createTurns({ awake, jobs });
  const turn = turns.create({ provider: 'p', model: 'm' });
  t.mock.timers.tick(15_000);
  assert.equal(awake.status().level, 'display', 'held at display once it is not a quick one');

  turn.runs.set('j-1', { jobId: 'j-1', state: 'awaiting_approval', request: {} });
  turns.attach(turn);
  turns.detach(turn);
  assert.equal(turn.state, 'paused');
  assert.equal(awake.status().level, 'system', 'nobody there to answer: the screen may sleep');
  turns.attach(turn);
  assert.equal(turn.state, 'running');
  assert.equal(awake.status().level, 'display', 'back when someone is');
  turns.finish(turn, turns.STATE.DONE);
  assert.equal(awake.status().held, false);
});

test('the hold is counted, so one turn finishing does not free it under another', () => {
  const spawned = fakeSpawn();
  const awake = createKeepAwake({ platform: 'darwin', spawnFn: spawned.fn });

  awake.hold('n-1');
  awake.hold('n-2');
  assert.equal(spawned.calls.length, 1, 'one process however many holders');
  assert.equal(awake.status().holders, 2);

  awake.release('n-1');
  assert.equal(awake.status().held, true, 'still wanted by the other turn');
  assert.equal(spawned.children[0].killed, false);

  awake.release('n-2');
  assert.equal(awake.status().held, false);
  assert.equal(spawned.children[0].killed, true, 'the last one out frees the machine');
});

test('the same holder asking twice is still one holder', () => {
  // `hold` is called from a loop that refreshes, so it has to be idempotent or
  // the count never returns to zero and the machine is held forever.
  const spawned = fakeSpawn();
  const awake = createKeepAwake({ platform: 'darwin', spawnFn: spawned.fn });
  awake.hold('n-1');
  awake.hold('n-1');
  awake.release('n-1');
  assert.equal(awake.status().held, false);
});

test('a refused hold says so, with a reason', async () => {
  /*
   * The Windows case this exists for. There is no non-P/Invoke way to reach
   * `SetThreadExecutionState`, and P/Invoke in a PowerShell script is what
   * D135 had to strip out of `capture.ps1` after Defender matched it. That was
   * a screenshot signature and this is not a screenshot — but the honest
   * answer when it is refused is a reason on the record, not a silent failure.
   */
  const spawned = fakeSpawn({ failWith: 'blocked by policy' });
  const awake = createKeepAwake({ platform: 'win32', spawnFn: spawned.fn });
  awake.hold('n-1');
  await new Promise((r) => setTimeout(r, 5));

  const status = awake.status();
  assert.equal(status.held, false);
  assert.match(status.why, /blocked by policy/, 'the reason travels with the answer');
});

test('an unknown platform is unavailable rather than a crash', () => {
  const spawned = fakeSpawn();
  const awake = createKeepAwake({ platform: 'aix', spawnFn: spawned.fn });
  awake.hold('n-1');
  assert.equal(spawned.calls.length, 0);
  assert.match(awake.status().why, /no keep-awake mechanism/);
});

test('the Windows script fails loudly rather than pretending to hold', () => {
  /*
   * `SetThreadExecutionState` returns 0 on failure and there is no exception,
   * so without this guard the script would sit in its sleep loop having held
   * nothing — the parent would see a live process and report `held: true`.
   * That is the exact shape of silent failure this file exists to avoid.
   *
   * It also makes the live check meaningful: run it, and a process still alive
   * after five seconds is one whose call succeeded. Verified 2026-08-25 on
   * Windows 10 with Defender real-time protection on — it is not matched, so
   * D135's `capture.ps1` signature does not extend to this.
   */
  assert.match(WINDOWS_SCRIPT, /-eq 0\) \{ exit 1 \}/, 'a failed call exits non-zero');
  // ES_CONTINUOUS | ES_SYSTEM_REQUIRED, and deliberately not ES_DISPLAY_REQUIRED.
  assert.match(WINDOWS_SCRIPT, /SetThreadExecutionState\(2147483649\)/);
  assert.ok(!/0x00000002|ES_DISPLAY/.test(WINDOWS_SCRIPT), 'the screen is never held on');
  // Held for as long as the process lives, which is what makes it impossible
  // to leak: the agent dying takes the hold with it.
  assert.match(WINDOWS_SCRIPT, /while \(\$true\)/);
});

test('a finished turn does not read as still holding the machine', async () => {
  // Found while verifying live: the snapshot kept the value from when the hold
  // was taken, so a turn that had correctly released still reported
  // `held: true`. The process was fine; the record was not, and a record that
  // says the wrong thing is what sends somebody hunting a leak that is not
  // there.
  const { createTurns } = await import('../src/chat/turns.js');
  const spawned = fakeSpawn();
  const awake = createKeepAwake({ platform: 'darwin', spawnFn: spawned.fn });
  const turns = createTurns({ awake });

  const turn = turns.create({ provider: 'p', model: 'm' });
  // Take the hold as the timer would, without waiting fifteen seconds for it.
  turn.keepAwake = awake.hold(turn.id);
  turn.holding = true;
  assert.equal(turns.snapshot(turn).keepAwake.held, true);

  turns.finish(turn, turns.STATE.DONE);
  assert.equal(turns.snapshot(turn).keepAwake.held, false, 'the record follows the release');
  assert.equal(awake.status().held, false, 'and the machine is actually free');
});
