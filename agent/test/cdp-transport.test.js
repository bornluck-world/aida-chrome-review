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
    sites: { chatgpt: { port: 19222 }, claude: { port: 19223 } },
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
  assert.equal(byId.chatgpt.port, 19222);
  assert.equal(byId.claude.port, 19223);
  assert.notEqual(byId.chatgpt.port, byId.claude.port);
});

test('sites without explicit config fall back to the default port', async () => {
  const t = createCdpTransport({ relay: { port: 19333, sites: { claude: { port: 19223 } } } });
  const byId = Object.fromEntries((await t.call('webchat.sites')).map((s) => [s.id, s]));
  assert.equal(byId.claude.port, 19223);
  assert.equal(byId.gemini.port, 19333);
});

test('webchat.open creates only the site the user selected, on the new default port', async () => {
  let connectedPort = null;
  const calls = [];
  const session = {
    async send(method, params) {
      calls.push({ method, params });
      if (method === 'Target.getTargets') {
        return { targetInfos: [{ type: 'page', url: 'chrome://newtab/', targetId: 'blank' }] };
      }
      if (method === 'Target.createTarget') return { targetId: 'chatgpt-tab' };
      return {};
    },
    close() {},
  };
  const t = createCdpTransport({ relay: {} }, {
    connect: async (port) => {
      connectedPort = port;
      return session;
    },
  });

  const opened = await t.call('webchat.open', { site: 'chatgpt' });

  assert.equal(connectedPort, 19222);
  assert.equal(opened.created, true);
  assert.deepEqual(
    calls.find((call) => call.method === 'Target.createTarget')?.params,
    { url: 'https://chatgpt.com/' },
  );
  assert.equal(
    calls.filter((call) => call.method === 'Target.createTarget').length,
    1,
    'one click must open one site, not the entire adapter list',
  );
});

test('webchat.open activates an existing site tab instead of duplicating it', async () => {
  const calls = [];
  const session = {
    async send(method, params) {
      calls.push({ method, params });
      if (method === 'Target.getTargets') {
        return {
          targetInfos: [{ type: 'page', url: 'https://claude.ai/new', targetId: 'claude-tab' }],
        };
      }
      return {};
    },
    close() {},
  };
  const t = createCdpTransport(config, { connect: async () => session });

  const opened = await t.call('webchat.open', { site: 'claude' });

  assert.equal(opened.created, false);
  assert.deepEqual(
    calls.find((call) => call.method === 'Target.activateTarget')?.params,
    { targetId: 'claude-tab' },
  );
  assert.equal(calls.some((call) => call.method === 'Target.createTarget'), false);
});

/**
 * Context loss during submit.
 *
 * Sending the first message navigates claude.ai from /new to /chat/<id>, which
 * destroys the execution context the pending promise belonged to. Chrome
 * reports "Promise was collected" — which says we lost the *answer*, not that
 * the send didn't happen. Retrying a non-idempotent action on that signal sent
 * the same prompt twice; the peer noticed and said so.
 */
function fakeSession({ submitBehaviour }) {
  const evaluated = [];
  return {
    evaluated,
    async send(method, params) {
      if (method === 'Target.getTargets') {
        return { targetInfos: [{ type: 'page', url: 'https://claude.ai/new', targetId: 't1' }] };
      }
      if (method === 'Target.attachToTarget') return { sessionId: 's1' };
      if (method !== 'Runtime.evaluate') return {};

      const which = /function pageSubmit|pageSubmit\(/.test(params.expression)
        ? 'submit'
        : 'probe';
      evaluated.push(which);

      if (which === 'submit') return submitBehaviour(evaluated);
      // Probe: after a submit has been attempted, report a turn under way.
      const submitted = evaluated.includes('submit');
      return {
        result: {
          value: { ok: true, composer: true, send: true, generating: submitted, messages: submitted ? 1 : 0 },
        },
      };
    },
    close() {},
  };
}

const claudeOnly = { relay: { sites: { claude: { port: 19223 } } } };

test('a submit whose context is destroyed is verified, not resent', async () => {
  const session = fakeSession({
    submitBehaviour: () => {
      throw new Error('Promise was collected (-32000)');
    },
  });
  const t = createCdpTransport(claudeOnly, { connect: async () => session });

  const result = await t.call('webchat.submit', { site: 'claude', prompt: 'hello' });

  const submits = session.evaluated.filter((e) => e === 'submit').length;
  assert.equal(submits, 1, 'the prompt must be sent exactly once — a retry duplicates it');
  assert.equal(result.site, 'claude');
  assert.equal(result.before, 0, 'a fresh conversation, so every reply present belongs to this turn');
});

test('context loss with no turn under way is a failure, not a silent success', async () => {
  // Distinguishes "the send landed and we lost the reply" from "nothing
  // happened". Treating both as success would hand the relay an empty turn.
  const session = {
    async send(method, params) {
      if (method === 'Target.getTargets') {
        return { targetInfos: [{ type: 'page', url: 'https://claude.ai/new', targetId: 't1' }] };
      }
      if (method === 'Target.attachToTarget') return { sessionId: 's1' };
      if (method !== 'Runtime.evaluate') return {};
      if (/pageSubmit/.test(params.expression)) throw new Error('Promise was collected (-32000)');
      return { result: { value: { ok: true, composer: true, send: true, generating: false, messages: 0 } } };
    },
    close() {},
  };
  const t = createCdpTransport(claudeOnly, { connect: async () => session });

  await assert.rejects(
    () => t.call('webchat.submit', { site: 'claude', prompt: 'hello' }),
    (err) => err.code === 'submit_failed',
  );
});

test('a page-level submit interruption preserves its actionable detail', async () => {
  const session = {
    async send(method, params) {
      if (method === 'Target.getTargets') {
        return { targetInfos: [{ type: 'page', url: 'https://www.kimi.com/', targetId: 't1' }] };
      }
      if (method === 'Target.attachToTarget') return { sessionId: 's1' };
      if (method !== 'Runtime.evaluate') return {};
      if (/pageSubmit/.test(params.expression)) {
        return {
          result: {
            value: {
              ok: false,
              error: 'submit_interrupted',
              detail: 'Kimi modal was closed, but no chat turn started.',
            },
          },
        };
      }
      return { result: { value: { ok: true, composer: true, generating: false, messages: 0 } } };
    },
    close() {},
  };
  const transport = createCdpTransport(
    { relay: { sites: { kimi: { port: 19222 } } } },
    { connect: async () => session },
  );

  await assert.rejects(
    () => transport.call('webchat.submit', { site: 'kimi', prompt: 'hello' }),
    (err) => {
      assert.equal(err.code, 'submit_interrupted');
      assert.match(err.message, /modal was closed/);
      return true;
    },
  );
});

test('idempotent calls still retry on context loss', async () => {
  // The retry is correct for reads — only the mutating call had to give it up.
  let attempts = 0;
  const session = {
    async send(method) {
      if (method === 'Target.getTargets') {
        return { targetInfos: [{ type: 'page', url: 'https://claude.ai/new', targetId: 't1' }] };
      }
      if (method === 'Target.attachToTarget') return { sessionId: 's1' };
      if (method !== 'Runtime.evaluate') return {};
      if (++attempts === 1) throw new Error('Execution context was destroyed');
      return { result: { value: { ok: true, composer: true, messages: 0 } } };
    },
    close() {},
  };
  const t = createCdpTransport(claudeOnly, { connect: async () => session });

  const probe = await t.call('webchat.probe', { site: 'claude' });
  assert.equal(probe.ready, true);
  assert.equal(attempts, 2, 'a read should be retried rather than failing the turn');
});
