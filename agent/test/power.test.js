import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { keepAwake, panelAwake, restoreKeepAwake, keepDisplayOn, setKeepDisplayOn } from '../../extension/lib/power.js';

/**
 * The keep-awake hold, which is the one feature here that reaches outside the
 * browser and changes how someone's machine behaves. Its failure mode is not a
 * broken run — it is a laptop that will not sleep, hours after the thing that
 * asked for it stopped existing. So the expiry is the part under test.
 */
function chromeStub({ store: given = {}, untouched = false } = {}) {
  // "Always keep the display on" is on unless unticked (D304). These tests are
  // about the other holds, so it starts unticked unless a test says otherwise.
  const store = untouched ? given : { keepDisplayOn: false, ...given };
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

test('an open panel keeps the screen on, over a run\'s system hold', async () => {
  const stub = chromeStub({ store: { keepAwake: { level: 'system', until: Date.now() + 60_000 } } });
  assert.equal(await panelAwake({ open: true }), 'display');
  assert.deepEqual(stub.calls, [{ request: 'display' }]);
  assert.ok(stub.store.panelAwake.until > Date.now(), 'recorded, so a restarted worker re-asserts it');
  // A run refreshing its hold must not dim a screen someone is reading.
  await keepAwake({ level: 'system' });
  assert.deepEqual(stub.calls.at(-1), { request: 'display' });
  assert.equal(await restoreKeepAwake(), 'display');
});

test('closing the panel falls back to the run\'s hold, or to none', async () => {
  const withRun = chromeStub({ store: { keepAwake: { level: 'system', until: Date.now() + 60_000 } } });
  await panelAwake({ open: true });
  assert.equal(await panelAwake({ open: false }), 'system');
  assert.deepEqual(withRun.calls.at(-1), { request: 'system' });
  assert.equal(withRun.store.panelAwake, undefined);

  const alone = chromeStub();
  await panelAwake({ open: true });
  assert.equal(await panelAwake({ open: false }), null);
  assert.deepEqual(alone.calls, [{ request: 'display' }, { release: true }]);
});

test('a run letting go leaves an open panel\'s display in place', async () => {
  const stub = chromeStub({ store: { panelAwake: { until: Date.now() + 60_000 } } });
  await keepAwake({ level: 'system' });
  await keepAwake({ level: null });
  assert.deepEqual(stub.calls, [{ request: 'display' }, { request: 'display' }]);
  assert.equal(stub.store.keepAwake, undefined);
});

test('a panel hold nobody refreshed — a worker killed with the panel open — is dropped', async () => {
  const run = chromeStub({ store: { panelAwake: { until: Date.now() - 1 }, keepAwake: { level: 'system', until: Date.now() + 60_000 } } });
  assert.equal(await restoreKeepAwake(), 'system');
  assert.deepEqual(run.calls, [{ request: 'system' }]);
  assert.equal(run.store.panelAwake, undefined);

  const alone = chromeStub({ store: { panelAwake: { until: Date.now() - 1 } } });
  assert.equal(await restoreKeepAwake(), null);
  assert.deepEqual(alone.calls, [{ release: true }]);
});

test('the panel holds it over its own port; the worker counts panels and lets go after the last', () => {
  const bg = readFileSync(new URL('../../extension/background.js', import.meta.url), 'utf8');
  assert.match(bg, /if \(port\.name === PORT_AWAKE\) return serveAwake\(port\);/);
  assert.match(bg, /awakePanels\.delete\(port\);\n\s+if \(awakePanels\.size === 0\) panelHold\(false\);/);
  const panel = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  assert.match(panel, /chrome\.runtime\.connect\(\{ name: PORT_AWAKE \}\)/);
  assert.match(panel, /\nholdScreenAwake\(\);\n/, 'taken as the panel opens');
});

test('"Always keep the display on": display whatever else holds, until it is unticked (D302)', async () => {
  const stub = chromeStub({ store: { keepAwake: { level: 'system', until: Date.now() + 60_000 } } });
  assert.equal(await keepDisplayOn(), false);
  assert.equal(await setKeepDisplayOn(true), 'display');
  assert.equal(await keepDisplayOn(), true);
  // A run refreshing, the panel closing: neither dims it.
  await keepAwake({ level: 'system' });
  assert.equal(await panelAwake({ open: false }), 'display');
  // A worker that restarts asks again — a setting has no expiry.
  assert.equal(await restoreKeepAwake(), 'display');
  // Unticked: back to the run's hold, and the choice kept.
  assert.equal(await setKeepDisplayOn(false), 'system');
  assert.deepEqual(stub.calls.at(-1), { request: 'system' });
  assert.equal(stub.store.keepDisplayOn, false);
});

test('on by default: nothing chosen yet keeps the display on, and unticking is remembered (D304)', async () => {
  const stub = chromeStub({ untouched: true });
  assert.equal(await keepDisplayOn(), true);
  assert.equal(await restoreKeepAwake(), 'display', 'a fresh install holds it from the first worker start');
  assert.deepEqual(stub.calls, [{ request: 'display' }]);
  await setKeepDisplayOn(false);
  assert.equal(await keepDisplayOn(), false);
  assert.equal(await restoreKeepAwake(), null, 'unticked and nothing else: no hold, and nothing said to Chrome');
  assert.deepEqual(stub.calls.at(-1), { release: true });
});

test('the setting alone holds, and unticking it with nothing else running releases', async () => {
  const stub = chromeStub();
  await setKeepDisplayOn(true);
  assert.equal(await restoreKeepAwake(), 'display', 'restored with no run and no panel');
  await setKeepDisplayOn(false);
  assert.deepEqual(stub.calls.at(-1), { release: true });
  assert.equal(await restoreKeepAwake(), null);
});

test('the Setup page has the box, and applies it itself', () => {
  const page = readFileSync(new URL('../../extension/options/index.html', import.meta.url), 'utf8');
  assert.match(page, /id="keep-display-on" type="checkbox" style="margin-top:2px" checked \/>/, 'drawn ticked before the setting is read');
  assert.match(page, /Always keep the display on/);
  const script = readFileSync(new URL('../../extension/options/options.js', import.meta.url), 'utf8');
  assert.match(script, /await setKeepDisplayOn\(displayBox\.checked\)/);
});
