import { getSettings, agentBase } from './storage.js';
import { getPageContext, activeTab, assertScriptable, listTabs, openUrl } from './page.js';
import * as webchat from './webchat.js';

/**
 * Extension half of the agent→extension bridge.
 *
 * The agent can't call us, so we hold an SSE stream open and answer requests
 * over it. MV3 kills idle workers, so this reconnects rather than assuming it
 * stays up: a dropped connection is the normal case, not an error.
 */

const METHODS = {
  /**
   * Liveness echo, used by the panel's ping-pong check.
   *
   * Deliberately touches no page: no injection, no permission, no site
   * adapter. That is the whole point — when a relay turn fails, the first
   * question is whether the browser leg works at all, and every other bridge
   * method conflates that with whether a chat UI is cooperating. This one
   * answers only "this browser is attached, addressable by name, and can
   * carry a payload back".
   */
  ping: async ({ nonce = null, from = null } = {}) => {
    const { instance } = await getSettings();
    return { instance, nonce, from, at: Date.now(), tabs: (await listTabs()).length };
  },
  'page.content': async () => {
    const tab = await activeTab();
    assertScriptable(tab);
    return getPageContext(tab.id);
  },
  'tabs.list': () => listTabs(),
  'tabs.open': ({ url }) => openUrl(url),
  'webchat.sites': () => webchat.sites(),
  'webchat.bind': (p) => webchat.bind(p),
  'webchat.open': (p) => webchat.openSite(p),
  'webchat.probe': (p) => webchat.probe(p),
  'webchat.submit': (p) => webchat.submit(p),
  'webchat.poll': (p) => webchat.poll(p),
  'webchat.stop': (p) => webchat.stop(p),
};

let running = false;
let stop = null;

async function respond(base, token, id, payload) {
  await fetch(`${base}/bridge/response`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ id, ...payload }),
  }).catch(() => {
    /* agent went away; the request will time out on its side */
  });
}

async function handle(base, token, message) {
  const method = METHODS[message.method];
  if (!method) {
    return respond(base, token, message.id, {
      error: { code: 'unknown_method', message: `No bridge method "${message.method}".` },
    });
  }
  try {
    return await respond(base, token, message.id, { result: await method(message.params ?? {}) });
  } catch (err) {
    return respond(base, token, message.id, {
      error: { code: err?.code ?? 'browser_error', message: err?.message ?? String(err) },
    });
  }
}

async function connectOnce(signal) {
  const { token, port, instance } = await getSettings();
  if (!token) throw new Error('not_paired');
  const base = agentBase({ port });

  // Identify which browser this is. The agent addresses requests by instance
  // rather than broadcasting — with two browsers attached, a broadcast
  // webchat.submit would have both of them send the prompt.
  const res = await fetch(`${base}/bridge/stream?instance=${encodeURIComponent(instance)}`, {
    headers: { authorization: `Bearer ${token}`, accept: 'text/event-stream' },
    signal,
  });
  if (!res.ok) throw new Error(`bridge_http_${res.status}`);

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let idx;
    while ((idx = buffer.indexOf('\n\n')) !== -1) {
      const frame = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      for (const line of frame.split('\n')) {
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (!payload) continue;
        const message = JSON.parse(payload);
        if (message.type === 'request') handle(base, token, message);
      }
    }
  }
}

/** Reconnect with backoff. A closed stream is expected, not exceptional. */
export function startBridge() {
  if (running) return;
  running = true;
  const controller = new AbortController();
  stop = () => {
    running = false;
    controller.abort();
  };

  (async () => {
    let delay = 1000;
    while (running) {
      try {
        await connectOnce(controller.signal);
        delay = 1000; // clean close — reconnect promptly
      } catch (err) {
        if (controller.signal.aborted) return;
        // Unpaired or no agent: back off hard rather than hammering a port
        // that isn't listening.
        delay = err?.message === 'not_paired' ? 30_000 : Math.min(delay * 2, 30_000);
      }
      if (!running) return;
      await new Promise((r) => setTimeout(r, delay));
    }
  })();
}

export function stopBridge() {
  stop?.();
}
