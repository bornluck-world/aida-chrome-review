import test from 'node:test';
import assert from 'node:assert/strict';
import { createLoopGuard, roundKey, stuckMessage, REPEAT_LIMIT } from '../src/tools/loop-guard.js';

test('a long run of different calls is never stopped', () => {
  // The old cap was eight, which killed a model working through a directory a
  // file at a time. Twenty distinct rounds is work, not a loop.
  const guard = createLoopGuard();
  for (let i = 0; i < 20; i++) {
    const seen = guard.saw([{ name: 'run_powershell', input: { command: `ls dir${i}` } }]);
    assert.equal(seen.stuck, false, `round ${i + 1} is progress`);
  }
  assert.equal(guard.rounds, 20);
});

test('the same call three times running is a deadlock', () => {
  const guard = createLoopGuard();
  const call = [{ name: 'run_powershell', input: { command: 'pwd' } }];
  assert.equal(guard.saw(call).stuck, false);
  assert.equal(guard.saw(call).stuck, false);
  const third = guard.saw(call);
  assert.equal(third.stuck, true);
  assert.equal(third.repeats, REPEAT_LIMIT);
});

test('a repeat that is broken by progress starts over', () => {
  // Two identical calls, something else, then two identical again — nobody is
  // stuck, and a counter that never reset would stop this at the fourth round.
  const guard = createLoopGuard();
  const a = [{ name: 'run_powershell', input: { command: 'pwd' } }];
  const b = [{ name: 'run_powershell', input: { command: 'ls' } }];
  guard.saw(a); guard.saw(a);
  assert.equal(guard.saw(b).stuck, false);
  assert.equal(guard.saw(a).stuck, false);
  assert.equal(guard.saw(a).stuck, false);
});

test('arguments are compared by value, not by spelling', () => {
  // One dialect hands over an object, the other a JSON string, and a model can
  // re-emit the same call with the keys reordered. None of that is a different
  // request.
  assert.equal(
    roundKey([{ name: 't', input: { a: 1, b: 2 } }]),
    roundKey([{ name: 't', arguments: '{"b": 2, "a": 1}' }]),
  );
  // Two calls in one round are the same round whichever order they arrive in.
  assert.equal(
    roundKey([{ name: 'a', input: {} }, { name: 'b', input: {} }]),
    roundKey([{ name: 'b', input: {} }, { name: 'a', input: {} }]),
  );
  // Genuinely different arguments stay different.
  assert.notEqual(roundKey([{ name: 't', input: { a: 1 } }]), roundKey([{ name: 't', input: { a: 2 } }]));
});

test('arguments that are not JSON are compared as themselves', () => {
  // A model that emits a broken argument string twice is repeating itself, and
  // a parse failure must not read as "no arguments" and collapse every broken
  // call into the same key.
  assert.equal(roundKey([{ name: 't', arguments: 'not json' }]), roundKey([{ name: 't', arguments: 'not json' }]));
  assert.notEqual(roundKey([{ name: 't', arguments: 'not json' }]), roundKey([{ name: 't', arguments: 'also not' }]));
});

test('the message names the call that got stuck', () => {
  // "Stopped after 8 tool calls" told you a number. The tool that repeated is
  // the thing you can act on.
  const text = stuckMessage([{ name: 'run_powershell' }, { name: 'run_powershell' }]);
  assert.match(text, /run_powershell/);
  assert.ok(!/run_powershell, run_powershell/.test(text), 'one name, not one per call');
  assert.match(text, /same arguments/);
});
