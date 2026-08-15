import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { shouldRestart, supervise } from '../src/supervisor.js';

/**
 * The supervisor exists for one failure: llama.cpp aborting the process.
 *
 * There is no exception to catch when that happens — no `uncaughtException`,
 * no `finally`, the process is simply gone. So the decision logic is what gets
 * tested, plus the spawning through an injected fake.
 */

test('a clean exit is the user stopping the agent', () => {
  assert.deepEqual(shouldRestart({ code: 0, signal: null, recentRestarts: 0 }).restart, false);
  assert.equal(shouldRestart({ code: null, signal: 'SIGINT', recentRestarts: 0 }).restart, false);
  assert.equal(shouldRestart({ code: null, signal: 'SIGTERM', recentRestarts: 0 }).restart, false);
});

test('a crash restarts, and says what happened', () => {
  const abort = shouldRestart({ code: 3221226505, signal: null, recentRestarts: 0 });
  assert.equal(abort.restart, true);
  assert.match(abort.why, /exited with code/);

  const killed = shouldRestart({ code: null, signal: 'SIGABRT', recentRestarts: 1 });
  assert.equal(killed.restart, true);
  assert.match(killed.why, /SIGABRT/);
});

test('a crash loop gives up rather than pegging a core', () => {
  // An agent that cannot start at all — a taken port, a bad config — would
  // otherwise scroll the reason off screen forever.
  const verdict = shouldRestart({ code: 1, signal: null, recentRestarts: 5 });
  assert.equal(verdict.restart, false);
  assert.match(verdict.why, /not restarting again/);
});

test('a crash is respawned; a clean exit is not', async () => {
  const spawned = [];
  const fakes = [];
  const spawnFn = () => {
    const child = new EventEmitter();
    child.kill = () => {};
    spawned.push(child);
    fakes.push(child);
    return child;
  };

  supervise({ entry: 'x.js', spawnFn, now: () => 1_000 });
  assert.equal(spawned.length, 1, 'starts once');

  // Native abort: no signal, non-zero code.
  fakes[0].emit('exit', 3221226505, null);
  await new Promise((r) => setTimeout(r, 700));
  assert.equal(spawned.length, 2, 'and comes back');

  fakes[1].emit('exit', 0, null);
  await new Promise((r) => setTimeout(r, 700));
  assert.equal(spawned.length, 2, 'but a clean exit stays exited');
});
