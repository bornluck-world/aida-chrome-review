import test from 'node:test';
import assert from 'node:assert/strict';
import { keepAwake, restoreKeepAwake } from '../../extension/lib/power.js';

/**
 * The keep-awake hold, which is the one feature here that reaches outside the
 * browser and changes how someone's machine behaves. Its failure mode is not a
 * broken run — it is a laptop that will not sleep, hours after the thing that
 * asked for it stopped existing. So the expiry is the part under test.
 */
function chromeStub({ store = {} } = {}) {
  const calls = [];
  globalThis.chrome = {
    power: {
      requestKeepAwake: (level) => calls.push({ request: level }),
      releaseKeepAwake: () => calls.push({ release: true }),
    },
    storage: {
      local: {
        get: async (key) => (key in store ? { [key]: store[key] } : {}),
        set: async (entries) => Object.assign(store, entries),
        remove: async (key) => { delete store[key]; },
      },
    },
  };
  return { calls, store };
}

test('a hold is taken and recorded so it can outlive the worker', async () => {
  const stub = chromeStub();

  const held = await keepAwake({ level: 'system' });
  assert.equal(held.level, 'system');
  assert.deepEqual(stub.calls, [{ request: 'system' }]);

  // MV3 kills this worker constantly. Module scope would lose the hold on the
  // next termination, and the run would sleep at 3am with nothing to say why.
  assert.equal(stub.store.keepAwake.level, 'system');
  assert.ok(stub.store.keepAwake.until > Date.now());
});

test('releasing drops the hold and forgets it', async () => {
  const stub = chromeStub({ store: { keepAwake: { level: 'system', until: Date.now() + 60_000 } } });

  await keepAwake({ level: null });
  assert.deepEqual(stub.calls, [{ release: true }]);
  assert.equal(stub.store.keepAwake, undefined, 'nothing left for a restore to find');
});

test('a restarted worker re-asserts a hold that is still live', async () => {
  const stub = chromeStub({ store: { keepAwake: { level: 'system', until: Date.now() + 60_000 } } });

  assert.equal(await restoreKeepAwake(), 'system');
  assert.deepEqual(stub.calls, [{ request: 'system' }]);
});

test('a hold nobody refreshed is dropped, not renewed', async () => {
  // The safety valve, and the reason the agent refreshes at all. The agent can
  // be killed outright — a closed window, a reboot — and without this the
  // extension would go on holding the machine awake for a run that ended days
  // ago. Expiry makes the failure self-correcting instead of permanent.
  const stub = chromeStub({ store: { keepAwake: { level: 'system', until: Date.now() - 1 } } });

  assert.equal(await restoreKeepAwake(), null);
  assert.deepEqual(stub.calls, [{ release: true }]);
  assert.equal(stub.store.keepAwake, undefined);
});

test('nothing is asserted when no hold was wanted', async () => {
  const stub = chromeStub();
  assert.equal(await restoreKeepAwake(), null);
  assert.deepEqual(stub.calls, [], 'a restore must not invent a hold');
});
