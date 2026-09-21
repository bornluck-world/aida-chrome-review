import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPOSITORY_ROOT } from '../src/paths.js';

/**
 * Every message type the panel can send must have a handler in the worker.
 *
 * The failure this prevents is quiet and confusing: the panel shows
 * "unknown_message_type" on a button that is perfectly correct, because the
 * two halves were edited at different times. Adding a type to `MSG` without a
 * handler is a mistake this catches at test time rather than in the panel.
 */
const read = (...parts) => readFileSync(join(REPOSITORY_ROOT, 'extension', ...parts), 'utf8');

test('every MSG type has a handler in the service worker', () => {
  const messages = read('lib', 'messages.js');
  // The worker's table is the shared one plus the few handlers that need
  // `chrome.*`, which it adds itself (D210).
  const background = read('lib', 'worker-handlers.js') + read('background.js');

  // `MSG.FOO: 'aida/foo'` — the constant names, which is what the handler
  // table is keyed by.
  const declared = [...messages.matchAll(/^\s{2}([A-Z_]+):\s*'aida\//gm)].map((m) => m[1]);
  assert.ok(declared.length > 10, `expected a full message table, found ${declared.length}`);

  const handled = new Set(
    [...background.matchAll(/\[MSG\.([A-Z_]+)\]/g)].map((m) => m[1]),
  );

  // PORT_CHAT is a port name, not a sendMessage type, and has its own listener.
  const missing = declared.filter((name) => !handled.has(name));
  assert.deepEqual(missing, [], `MSG types with no handler: ${missing.join(', ')}`);
});

test('the worker names the type it did not recognise', () => {
  // Without the name, a stale worker and a typo look identical from the panel.
  // Said by `dispatch`, which both the worker and the web panel answer through.
  const background = read('lib', 'worker-handlers.js');
  assert.match(background, /error: 'unknown_message_type', detail: message\?\.type/);
});

test('the panel translates a stale worker into an instruction', () => {
  const messages = read('lib', 'messages.js');
  assert.match(messages, /extension_stale/);
  const panel = read('sidepanel', 'panel.js');
  assert.match(panel, /chrome:\/\/extensions/);
});

/**
 * The launcher's ordering, checked as text because there is no way to run a
 * PowerShell launcher from a unit test.
 *
 * Naming failed on a fresh checkout and the launcher exited before opening the
 * Setup page — the one place the name can be set by hand, which is what the
 * error tells the user to do. One failure presented as two bugs.
 */
test('the launcher opens Setup before it can abort on a naming failure', () => {
  const launcher = readFileSync(join(REPOSITORY_ROOT, 'cdp', 'start-aida.ps1'), 'utf8');
  const opensSetup = launcher.indexOf('open-options.mjs');
  // The condition, not its old spelling. This asserted `$nameFailed -and
  // $Instance` — the guard as it read when naming was fatal only for an
  // explicitly named browser — and failed the moment naming became fatal for
  // every browser, which is a strengthening of the very thing it protects. The
  // ordering is the property; how the abort is worded is not.
  const abortsOnName = launcher.indexOf('if ($nameFailed)');
  assert.ok(opensSetup > 0 && abortsOnName > 0, 'both steps still exist');
  assert.ok(opensSetup < abortsOnName, 'Setup opens first, so a naming failure lands somewhere useful');
});

test('set-instance throws the page away rather than polling it harder', () => {
  // Measured on a cold start: a page created in the same second as
  // `loadUnpacked` never gets `chrome.storage.local`, however long you wait,
  // while one created moments later gets it on the first probe. So the page is
  // what is wrong, and the loop has to be able to open another.
  const src = readFileSync(join(REPOSITORY_ROOT, 'cdp', 'set-instance.mjs'), 'utf8');
  assert.match(src, /Target\.closeTarget/, 'a stuck page is discarded');
  assert.match(src, /attempts \+= 1/, 'and another is opened');
  assert.match(src, /attempt\(s\) over/, 'and the error says how many were tried');
});
