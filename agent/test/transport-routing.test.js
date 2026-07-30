import test from 'node:test';
import assert from 'node:assert/strict';
import { createRelayTransport, VIA } from '../src/relay/transport.js';

/**
 * Routing for the `19222 -> aida -> 19223` topology: the extension serves the
 * browser it lives in, the backend reaches everything else over CDP.
 *
 * How a peer is reached is a property of where that peer lives, so it is
 * configured per site rather than globally.
 */

function fakeBridge(sites = []) {
  const calls = [];
  return {
    kind: 'extension',
    calls,
    connected: true,
    call(method, params) {
      calls.push({ method, ...params });
      if (method === 'webchat.sites') return Promise.resolve(sites);
      return Promise.resolve({ from: 'extension', ...params });
    },
  };
}

const topology = {
  relay: {
    sites: {
      chatgpt: { via: 'extension' },
      claude: { via: 'cdp', port: 19223 },
    },
  },
};

test('each site routes to the backend that owns it', () => {
  const t = createRelayTransport(topology, { bridge: fakeBridge() });
  assert.equal(t.viaFor('chatgpt'), VIA.EXTENSION);
  assert.equal(t.viaFor('claude'), VIA.CDP);
});

test('a site with a port but no explicit via is reached over CDP', () => {
  // A port only means something for CDP, so declaring one is the intent.
  const t = createRelayTransport({ relay: { sites: { gemini: { port: 9224 } } } }, { bridge: fakeBridge() });
  assert.equal(t.viaFor('gemini'), VIA.CDP);
});

test('a site with no config defaults to the extension browser', () => {
  const t = createRelayTransport({ relay: {} }, { bridge: fakeBridge() });
  assert.equal(t.viaFor('deepseek'), VIA.EXTENSION);
});

test('a global transport setting still applies where no site overrides it', () => {
  const t = createRelayTransport(
    { relay: { transport: 'cdp', sites: { chatgpt: { via: 'extension' } } } },
    { bridge: fakeBridge() },
  );
  assert.equal(t.viaFor('claude'), VIA.CDP, 'global default');
  assert.equal(t.viaFor('chatgpt'), VIA.EXTENSION, 'per-site override wins');
});

test('calls for an extension-served site go to the bridge', async () => {
  const bridge = fakeBridge();
  const t = createRelayTransport(topology, { bridge });

  const result = await t.call('webchat.submit', { site: 'chatgpt', prompt: 'hi' });
  assert.equal(result.from, 'extension');
  assert.equal(bridge.calls.length, 1);
  assert.equal(bridge.calls[0].site, 'chatgpt');
});

test('calls for a CDP-served site never reach the bridge', async () => {
  const bridge = fakeBridge();
  const t = createRelayTransport(topology, { bridge });

  // Whether the CDP call succeeds depends on whether a browser happens to be
  // listening, which is not what this asserts — the property is that the
  // bridge is never consulted for a CDP-routed peer.
  await t.call('webchat.probe', { site: 'claude' }).catch(() => {});
  assert.equal(bridge.calls.length, 0, 'a CDP peer must not be routed through the extension');
});

test('a call without a site is refused rather than guessing a backend', async () => {
  const t = createRelayTransport(topology, { bridge: fakeBridge() });
  await assert.rejects(
    () => t.call('webchat.poll', {}),
    (err) => err.code === 'invalid_request',
  );
});

test('site listing merges both backends and tags each with its route', async () => {
  const bridge = fakeBridge([{ id: 'chatgpt', label: 'ChatGPT', granted: true, tabOpen: true }]);
  const t = createRelayTransport(topology, { bridge });

  const byId = Object.fromEntries((await t.call('webchat.sites')).map((s) => [s.id, s]));
  assert.equal(byId.chatgpt.via, VIA.EXTENSION);
  assert.equal(byId.chatgpt.granted, true, 'extension-reported state is preserved');
  assert.equal(byId.claude.via, VIA.CDP);
});

test('one dead backend does not blank out the sites the other serves', async () => {
  // claude is on a closed port; chatgpt must still report correctly.
  const bridge = fakeBridge([{ id: 'chatgpt', label: 'ChatGPT', granted: true, tabOpen: true }]);
  const t = createRelayTransport(
    { relay: { sites: { chatgpt: { via: 'extension' }, claude: { via: 'cdp', port: 9 } } } },
    { bridge },
  );

  const byId = Object.fromEntries((await t.call('webchat.sites')).map((s) => [s.id, s]));
  assert.equal(byId.chatgpt.granted, true);
  assert.equal(byId.claude.granted, false, 'unreachable, but still listed rather than dropped');
});

test('a failed backend is reported distinctly from a denied permission', async () => {
  // These are different problems. Reporting both as granted:false sends you
  // debugging the wrong one — which is exactly what happened in testing.
  const deadBridge = {
    kind: 'extension',
    connected: false,
    call: () => Promise.reject(Object.assign(new Error('no clients'), { code: 'browser_not_connected' })),
  };
  const t = createRelayTransport(
    { relay: { sites: { chatgpt: { via: 'extension' } } } },
    { bridge: deadBridge },
  );

  const chatgpt = (await t.call('webchat.sites')).find((s) => s.id === 'chatgpt');
  assert.equal(chatgpt.backendUnavailable, true, 'the backend never answered — not a permission problem');
});

test('a live backend reporting an ungranted site is not flagged as unavailable', async () => {
  const bridge = fakeBridge([{ id: 'chatgpt', label: 'ChatGPT', granted: false, tabOpen: false }]);
  const t = createRelayTransport(
    { relay: { sites: { chatgpt: { via: 'extension' } } } },
    { bridge },
  );

  const chatgpt = (await t.call('webchat.sites')).find((s) => s.id === 'chatgpt');
  assert.equal(chatgpt.granted, false);
  assert.notEqual(chatgpt.backendUnavailable, true, 'the backend answered; the permission is simply not granted');
});
