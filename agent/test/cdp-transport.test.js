import test from 'node:test';
import assert from 'node:assert/strict';
import { createCdpTransport } from '../src/relay/cdp-transport.js';

/**
 * The transport's job is to reach a *specific* Chrome instance per site.
 * These cover the routing and failure shapes without needing a browser;
 * the DOM behaviour itself is verified live via cdp/verify-turn.mjs.
 */

const config = {
  relay: {
    sites: { chatgpt: { port: 9222 }, claude: { port: 9223 } },
  },
};

test('it presents the same call surface as the extension bridge', () => {
  const t = createCdpTransport(config);
  assert.equal(typeof t.call, 'function', 'the relay only ever calls .call()');
  assert.equal(t.kind, 'cdp');
});

test('an unknown site is refused rather than silently defaulting', async () => {
  const t = createCdpTransport(config);
  await assert.rejects(
    () => t.call('webchat.submit', { site: 'nope', prompt: 'x' }),
    (err) => err.code === 'unknown_site',
  );
});

test('an unknown method is refused', async () => {
  const t = createCdpTransport(config);
  await assert.rejects(
    () => t.call('webchat.teleport', { site: 'claude' }),
    (err) => err.code === 'unknown_method',
  );
});

test('an unreachable instance fails fast with browser_not_connected', async () => {
  // Port chosen to be closed. The relay must get a clear failure rather than
  // hanging — a stalled turn blocks the whole run.
  const t = createCdpTransport({ relay: { sites: { claude: { port: 9 } } } });
  await assert.rejects(
    () => t.call('webchat.probe', { site: 'claude' }),
    (err) => {
      assert.equal(err.code, 'browser_not_connected');
      assert.match(err.message, /9/, 'the message should name the port that failed');
      return true;
    },
  );
});

test('webchat.sites reports the configured port per site', async () => {
  const t = createCdpTransport(config);
  const sites = await t.call('webchat.sites');
  const byId = Object.fromEntries(sites.map((s) => [s.id, s]));

  // This is the property that makes cross-instance relay possible: peers can
  // live in different browsers, so the port is per site, not global.
  assert.equal(byId.chatgpt.port, 9222);
  assert.equal(byId.claude.port, 9223);
  assert.notEqual(byId.chatgpt.port, byId.claude.port);
});

test('sites without explicit config fall back to the default port', async () => {
  const t = createCdpTransport({ relay: { port: 9333, sites: { claude: { port: 9223 } } } });
  const byId = Object.fromEntries((await t.call('webchat.sites')).map((s) => [s.id, s]));
  assert.equal(byId.claude.port, 9223);
  assert.equal(byId.gemini.port, 9333);
});
