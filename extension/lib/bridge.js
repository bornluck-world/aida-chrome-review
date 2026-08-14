import { getSettings, agentBase } from './storage.js';
import { getPageContext, activeTab, assertScriptable, listTabs, openUrl } from './page.js';
import { pairIfKnown } from './agent-client.js';
import * as webchat from './webchat.js';
import { keepAwake } from './power.js';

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
  'webchat.reload': (p) => webchat.reload(p),
  'power.keepAwake': (p) => keepAwake(p),
};

let running = false;
let stop = null;

/**
 * The browser's half of the Flow wire log.
 *
 * The agent logs the same exchange as `flow_wire` on its side; these lines are
 * the other end of it, so a run that stops advancing can be read from whichever
 * end still has something to say. Match them on `method` plus the call id the
 * agent prints — when the two logs disagree about whether a call arrived, the
 * bridge is the thing that broke.
 *
 * Sizes, codes and durations only. The params carry the setup prompt and the
 * results carry the model's reply, and neither belongs in a console someone
 * screenshots.
 */
function wireFacts(payload) {
  if (!payload || typeof payload !== 'object') return {};
  return {
    ...(typeof payload.prompt === 'string' ? { chars: payload.prompt.length } : {}),
    ...(typeof payload.text === 'string' ? { chars: payload.text.length } : {}),
    ...(payload.tabId != null ? { tabId: payload.tabId } : {}),
    ...(payload.conversationId ? { conversationId: payload.conversationId } : {}),
    ...(payload.started !== undefined ? { started: Boolean(payload.started) } : {}),
    ...(payload.generating !== undefined ? { generating: Boolean(payload.generating) } : {}),
  };
}

async function respond(base, token, id, payload) {
  await fetch(`${base}/bridge/response`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ id, ...payload }),
  }).catch(() => {
    /* agent went away; the request will time out on its side */
  });
}

/**
 * Last poll response actually logged.
 *
 * Polls arrive every 1.5s for the whole life of a run, so logging each one
 * buries every other line within a minute. Only changes are worth a line — the
 * reply starting, growing, stopping — which is the same rule the agent applies
 * to its half.
 */
let lastPoll = null;

function pollChanged(result) {
  const now = `${Boolean(result?.started)}/${Boolean(result?.generating)}/${
    typeof result?.text === 'string' ? result.text.length : 0}`;
  const changed = now !== lastPoll;
  lastPoll = now;
  return changed;
}

async function handle(base, token, message) {
  const method = METHODS[message.method];
  if (!method) {
    console.warn('[aida] bridge <- unknown_method', message.method);
    return respond(base, token, message.id, {
      error: { code: 'unknown_method', message: `No bridge method "${message.method}".` },
    });
  }
  const at = Date.now();
  const isPoll = message.method === 'webchat.poll';
  if (!isPoll) console.info('[aida] bridge <-', message.method, wireFacts(message.params));
  try {
    const result = await method(message.params ?? {});
    if (!isPoll || pollChanged(result)) {
      console.info('[aida] bridge ->', message.method, { ok: true, ms: Date.now() - at, ...wireFacts(result) });
    }
    return await respond(base, token, message.id, { result });
  } catch (err) {
    // Always logged, polls included: a failing poll is the whole story when a
    // Flow run silently stops advancing.
    console.warn('[aida] bridge ->', message.method, {
      ok: false,
      ms: Date.now() - at,
      code: err?.code ?? 'browser_error',
      detail: err?.message ?? String(err),
    });
    return respond(base, token, message.id, {
      error: { code: err?.code ?? 'browser_error', message: err?.message ?? String(err) },
    });
  }
}

async function connectOnce(signal) {
  let settings = await getSettings();
  if (!settings.token) {
    // A profile with no token, talking to an agent that already trusts this
    // extension's origin — a second browser, or a wiped chrome.storage.local.
    // Take the token rather than making the user type a code for a decision
    // that was already made. An origin the agent has never seen still has to
    // pair by hand, and this resolves false for it.
    if (await pairIfKnown()) settings = await getSettings();
  }
  const { token, port, instance, headless } = settings;
  if (!token) throw new Error('not_paired');
  const base = agentBase({ port });

  // Identify which browser this is. The agent addresses requests by instance
  // rather than broadcasting — with two browsers attached, a broadcast
  // webchat.submit would have both of them send the prompt.
  //
  // Whether this browser has a window travels with the name, so the panel can
  // label an instance it cannot see.
  //
  // Written by the launcher (cdp/set-instance.mjs) rather than sniffed here.
  // `navigator.userAgent` looks like the obvious source and is not: headless
  // has to be launched with a `--user-agent` override or Cloudflare turns it
  // away, and that override applies to the extension worker too — measured, the
  // worker reports a plain `Chrome/151` UA in exactly the case we most need to
  // detect. The launcher is the only party that reliably knows.
  const res = await fetch(`${base}/bridge/stream?instance=${encodeURIComponent(instance)}&headless=${headless ? '1' : '0'}`, {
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
