import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPOSITORY_ROOT } from '../src/config.js';

/**
 * One handler table for two hosts (D210): the extension's service worker, and
 * the web panel's shim. Read from source, because neither host can run under
 * node — both need `chrome` — and the property that matters is a structural
 * one: nothing the panel sends may be answered in one host and missing from
 * the other.
 */

const read = (...parts) => readFileSync(join(REPOSITORY_ROOT, 'extension', ...parts), 'utf8');

const shared = read('lib', 'worker-handlers.js');
const worker = read('background.js');
const shim = read('web', 'shim.js');

const code = (source) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
const sent = (source) => new Set([...source.matchAll(/send\(MSG\.([A-Z_]+)/g)].map((m) => m[1]));
const handled = (source) => new Set([...source.matchAll(/\[MSG\.([A-Z_]+)\]\s*:/g)].map((m) => m[1]));

test('every message the panel or Options sends has a handler in the shared table or both hosts', () => {
  const inShared = handled(shared);
  const inWorker = handled(worker);
  const inShim = handled(shim);
  const asked = new Set([...sent(read('sidepanel', 'panel.js')), ...sent(read('options', 'options.js'))]);

  const missing = [...asked].filter((type) => !inShared.has(type) && !(inWorker.has(type) && inShim.has(type)));
  assert.deepEqual(missing, [], 'answered by one host only, or by neither');
});

test('the worker adds only what needs chrome, and keeps no table of its own', () => {
  assert.match(worker, /createHandlers\(\{/);
  assert.doesNotMatch(worker, /const handlers = \{/, 'a second table is how the two hosts drift apart');
  // CHAT_DRAFT_INSTRUCTION is here for the reason FILE_PICK is: one model
  // call can outlast the worker's idle timer, and the keep-alive that holds it
  // open is a chrome API call. The shared table still owns what it does.
  assert.deepEqual([...handled(worker)].sort(), ['CHAT_DRAFT_INSTRUCTION', 'FILE_PICK', 'OPEN_SIDE_PANEL', 'RESTART_BRIDGE']);
});

test('the shared table touches no chrome API', () => {
  // Stripped of comments first: the file explains what it leaves to the worker.
  assert.doesNotMatch(code(shared), /\bchrome\./);
});

test('every port the panel opens is served by the shared runner', () => {
  const panel = read('sidepanel', 'panel.js');
  const opened = new Set([...panel.matchAll(/PORT_[A-Z]+/g)].map((m) => m[0]));
  // The one exception: the screen hold is `chrome.power`, which only the
  // worker has. The web panel's shim leaves it unserved, so it is a no-op there.
  opened.delete('PORT_AWAKE');
  for (const name of opened) assert.match(shared, new RegExp(`\\[${name}\\]:`), name);
  assert.match(read('background.js'), /port\.name === PORT_AWAKE/);
});

test('the shim never stores the token and never sends a bearer', () => {
  assert.match(shim, /NEVER_STORED = new Set\(\['token'\]\)/);
  // Code only: the file's own comments say the token is never here.
  assert.doesNotMatch(code(shim), /authorization|Bearer/i);
});

test('the web-panel client sends the session, not the token', () => {
  const client = read('lib', 'agent-client.js');
  // One place builds credentials, and in the web panel it is the CSRF header
  // on a same-origin request.
  assert.match(client, /if \(web\) \{\s*return \{ base: '', headers: \{ 'x-aida-csrf': web\.csrf \}, credentials: 'same-origin' \};/);
  assert.equal((client.match(/`Bearer \$\{/g) ?? []).length, 1, 'the bearer header is built in exactly one place');
});
