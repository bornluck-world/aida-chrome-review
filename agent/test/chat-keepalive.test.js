import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * The chat stream's keepalive, driven rather than read.
 *
 * A source-string assertion would be satisfied by the line written to satisfy
 * it and could not tell whether the branch is reachable, so this imports the
 * real `chat()` and feeds it the exact bytes `sse.js` writes — including the
 * `: keepalive` comment frame, which is the whole point. `page-submit.test.js`
 * is the shape being copied.
 *
 * What is actually at stake: an MV3 service worker is collected after ~30s
 * with no extension-API activity, and a pending fetch is not activity. The
 * heartbeat is the only traffic on the wire while a tool runs, and it used to
 * be discarded by the parser — so a long tool round could end with the worker
 * gone, the port disconnected and neither end saying so.
 */

/** Stubs, installed before the module under test is imported. */
globalThis.chrome = {
  storage: { local: { get: async () => ({ token: 't', port: 8787 }), set: async () => {}, remove: async () => {} } },
};

const { chat } = await import('../../extension/lib/agent-client.js');

/** The heartbeat exactly as `agent/src/sse.js` writes it. */
const KEEPALIVE = ': keepalive\n\n';
const frame = (obj) => `data: ${JSON.stringify(obj)}\n\n`;

/** A fetch whose body yields the given string chunks, one read at a time. */
function respondWith(chunks) {
  globalThis.fetch = async () => ({
    ok: true,
    body: {
      getReader() {
        let i = 0;
        return {
          async read() {
            if (i >= chunks.length) return { done: true, value: undefined };
            return { done: false, value: new TextEncoder().encode(chunks[i++]) };
          },
          cancel: async () => {},
        };
      },
    },
  });
}

async function collect() {
  const out = [];
  for await (const event of chat({ messages: [], system: '', provider: 'p' })) out.push(event);
  return out;
}

test('a keepalive comment surfaces as a ping rather than being dropped', async () => {
  respondWith([frame({ type: 'start' }), KEEPALIVE, KEEPALIVE, frame({ type: 'done' })]);
  const events = await collect();

  assert.deepEqual(events.map((e) => e.type), ['start', 'ping', 'ping', 'done']);
});

test('a keepalive split across chunks still produces exactly one ping', async () => {
  // A pipe breaks wherever it likes, and a frame that arrives in two reads
  // must not become two events — nor none.
  respondWith([': keep', 'alive\n', '\n', frame({ type: 'done' })]);
  const events = await collect();

  assert.deepEqual(events.map((e) => e.type), ['ping', 'done']);
});

test('a data frame never also emits a ping', async () => {
  // The ping is for *empty* frames. A round of real events that also announced
  // itself as idle would keep the worker alive for the wrong reason and make
  // the signal meaningless.
  respondWith([frame({ type: 'text', text: 'hi' }), frame({ type: 'done' })]);
  const events = await collect();

  assert.deepEqual(events.map((e) => e.type), ['text', 'done']);
});

test('the ping is forwarded over the port, because the post is the keepalive', () => {
  // Its value is entirely in reaching `port.postMessage` — an extension API
  // call is what resets the idle timer, so a ping filtered out in the worker
  // would parse correctly and keep nothing alive.
  // One loop serves every port now, in the table the worker shares with the
  // web panel (D210); the chat port is the one whose stream is `agent.chat`.
  const shared = readFileSync(new URL('../../extension/lib/worker-handlers.js', import.meta.url), 'utf8');
  assert.match(shared, /\[PORT_CHAT\]: \{[^}]*agent\.chat\(/);
  const loop = shared.slice(shared.indexOf('for await (const event of spec.stream('));
  const body = loop.slice(0, loop.indexOf('} catch'));

  assert.match(body, /port\.postMessage\(event\)/, 'the loop still forwards events');
  assert.doesNotMatch(body, /continue|event\.type\s*[!=]==/, 'no event, ping included, is filtered out before the post');
});

test('a chat turn takes no chrome.power hold: the agent holds the machine for it (D601)', () => {
  // The worker used to refresh `chrome.power` at `system` on every heartbeat,
  // beside the agent's own native hold at `display`. It added nothing, and a
  // hold in the browser ends with the browser; the agent's does not.
  const bg = readFileSync(new URL('../../extension/background.js', import.meta.url), 'utf8');
  const shared = readFileSync(new URL('../../extension/lib/worker-handlers.js', import.meta.url), 'utf8');
  assert.doesNotMatch(bg, /\bkeepAwake\(/, 'the worker never takes the run hold; Flow takes it through the bridge');
  assert.doesNotMatch(shared, /onPing|keepAwake/);

  const turns = readFileSync(new URL('../src/chat/turns.js', import.meta.url), 'utf8');
  assert.match(turns, /awake\.hold\(turn\.id/, 'the agent still holds each long turn itself');
});
