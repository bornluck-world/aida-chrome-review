import test from 'node:test';
import assert from 'node:assert/strict';
import { attachToPage, bringToFront, evaluateIn, frameTargets, VISIBLE_MS } from '../../cdp/cdp.mjs';
import { createCdpTransport } from '../src/relay/cdp-transport.js';
import { createBrowserTabs } from '../src/browser/tabs.js';

/**
 * A page comes to the front before a command acts on it: a hidden or frozen
 * tab may not answer at all until it is shown, and a run must not wait on
 * somebody happening to look at it. A page already showing is left alone, so
 * a poll every few seconds does not drag Chrome over your other work.
 */

/**
 * A browser whose pages are `visible`, `hidden`, or `frozen` (asked anything,
 * says nothing). Activating a page shows it. Every call is kept, in order.
 */
function browser(pages) {
  const state = Object.fromEntries(pages.map((p) => [p.targetId, p.state ?? 'visible']));
  const sent = [];
  const handlers = new Map();
  const of = (sessionId) => String(sessionId ?? '').replace(/^s-/, '');
  return {
    sent,
    state,
    on(method, fn) { handlers.set(method, [...(handlers.get(method) ?? []), fn]); },
    off() {},
    close() {},
    async send(method, params = {}, sessionId, options) {
      sent.push({ method, params, sessionId, options });
      if (method === 'Target.getTargets') {
        return { targetInfos: pages.map(({ state: _, ...t }) => ({ type: 'page', title: t.targetId, ...t })) };
      }
      if (method === 'Target.attachToTarget') return { sessionId: `s-${params.targetId}` };
      if (method === 'Target.activateTarget') { state[params.targetId] = 'visible'; return {}; }
      if (state[of(sessionId)] === 'frozen') throw new Error(`${method} timed out`);
      if (method === 'Runtime.evaluate' && params.expression === 'document.visibilityState') {
        return { result: { value: state[of(sessionId)], type: 'string' } };
      }
      if (method === 'Runtime.evaluate') return { result: { value: { ok: true }, type: 'object' } };
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: of(sessionId), url: '', name: '' } } };
      return {};
    },
  };
}

const methods = (b) => b.sent.map((c) => c.method);
const activated = (b) => b.sent.filter((c) => c.method === 'Target.activateTarget').map((c) => c.params.targetId);

test('a hidden page is raised, a frozen one too, and one already showing is left where it is', async () => {
  const b = browser([{ targetId: 'V' }, { targetId: 'H', state: 'hidden' }, { targetId: 'F', state: 'frozen' }]);
  assert.equal(await bringToFront(b, 'V', 's-V'), false);
  assert.equal(await bringToFront(b, 'H', 's-H'), true);
  assert.equal(await bringToFront(b, 'F', 's-F'), true, 'no answer is not a page that is running');
  assert.deepEqual(activated(b), ['H', 'F']);

  const asked = b.sent.find((c) => c.method === 'Runtime.evaluate');
  assert.equal(asked.options.timeoutMs, VISIBLE_MS, 'a frozen page costs a second, not the twenty of a send');
  // Raised by the browser, not the page: the one call a frozen page cannot hold up.
  assert.equal(b.sent.find((c) => c.method === 'Target.activateTarget').sessionId, undefined);
});

test('a raise that fails does not fail the command', async () => {
  const b = browser([{ targetId: 'H', state: 'hidden' }]);
  const send = b.send.bind(b);
  b.send = (method, ...rest) => (method === 'Target.activateTarget' ? Promise.reject(new Error('No target with given id')) : send(method, ...rest));
  assert.equal(await bringToFront(b, 'H', 's-H'), true);
});

test('attaching raises the page before the dialog check, which would otherwise blame a dialog', async () => {
  const b = browser([{ targetId: 'F', state: 'frozen' }]);
  assert.equal(await attachToPage(b, 'F'), 's-F');
  const order = methods(b);
  assert.deepEqual(order.slice(0, 4), ['Target.attachToTarget', 'Runtime.evaluate', 'Target.activateTarget', 'Page.enable']);

  const quiet = browser([{ targetId: 'H', state: 'hidden' }]);
  await attachToPage(quiet, 'H', { activate: false });
  assert.deepEqual(activated(quiet), [], 'not when asked not to');
  assert.equal(quiet.sent.some((c) => c.params.expression === 'document.visibilityState'), false);
});

test('eval on a background tab raises it, then runs the expression', async () => {
  const b = browser([{ targetId: 'T1', url: 'https://example.com/a', state: 'hidden' }]);
  await evaluateIn('example.com', '1', { connect: async () => b, guard: async () => {} });
  assert.deepEqual(activated(b), ['T1']);
  const evals = b.sent.filter((c) => c.method === 'Runtime.evaluate').map((c) => c.params.expression);
  assert.deepEqual(evals, ['document.visibilityState', '1']);
});

test('a page is raised for its frames; the frames themselves are not', async () => {
  const b = browser([{ targetId: 'T1', state: 'hidden' }]);
  const send = b.send.bind(b);
  // One out-of-process frame under the page.
  b.send = async (method, params, sessionId, options) => {
    if (method === 'Target.getTargets') {
      return { targetInfos: [{ targetId: 'T1', type: 'page', url: 'https://a.test/' }, { targetId: 'IF', type: 'iframe', parentFrameId: 'T1', url: 'https://b.test/' }] };
    }
    return send(method, params, sessionId, options);
  };
  const { detach } = await frameTargets(b, 'T1', { contextWaitMs: 0 });
  await detach();
  assert.deepEqual(activated(b), ['T1']);
  assert.equal(b.sent.some((c) => c.sessionId === 's-IF' && c.params.expression === 'document.visibilityState'), false);
});

test("the relay raises a site's hidden tab before it polls", async () => {
  const b = browser([{ targetId: 'C1', url: 'https://claude.ai/chat/abc', state: 'hidden' }]);
  const relay = createCdpTransport({ relay: { port: 19999 } }, { connect: async () => b });
  await relay.call('webchat.poll', { site: 'claude' });
  assert.deepEqual(activated(b), ['C1']);
  const raisedAt = methods(b).indexOf('Target.activateTarget');
  const pollAt = b.sent.findIndex((c) => c.method === 'Runtime.evaluate' && c.params.expression !== 'document.visibilityState');
  assert.ok(raisedAt < pollAt, 'raised, then asked');

  // Showing already: polled as it is, Chrome left where it is.
  const shown = browser([{ targetId: 'C1', url: 'https://claude.ai/chat/abc' }]);
  await createCdpTransport({ relay: { port: 19999 } }, { connect: async () => shown }).call('webchat.poll', { site: 'claude' });
  assert.deepEqual(activated(shown), []);
});

test('reading a named tab in the background raises it first', async () => {
  const b = browser([{ targetId: 'T2', url: 'https://example.com/b', state: 'hidden' }]);
  const tabs = createBrowserTabs({ browser: { port: 19999 } }, { connect: async () => b });
  await tabs.read({ id: 'T2' });
  assert.deepEqual(activated(b), ['T2']);
  const raisedAt = methods(b).indexOf('Target.activateTarget');
  const readAt = b.sent.findIndex((c) => c.method === 'Runtime.evaluate' && c.params.expression !== 'document.visibilityState');
  assert.ok(raisedAt < readAt);
});
