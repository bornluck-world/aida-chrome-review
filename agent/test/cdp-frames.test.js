import test from 'node:test';
import assert from 'node:assert/strict';

import { frameTargets, evaluateInFrame, findFrame, framesReport } from '../../cdp/cdp.mjs';

/**
 * Every frame of a page, and how to evaluate in each one.
 *
 * The shapes here are the ones Chrome really answers with, measured on Chrome
 * 152 against a page carrying one same-origin frame, one cross-origin frame on
 * another port, one cross-*site* frame and a frame nested inside that:
 *
 *   - a same-process frame appears in `Page.getFrameTree` and gets a context id
 *     from the `Runtime.executionContextCreated` that `Runtime.enable` replays;
 *   - a cross-site frame is its own target of type `iframe`, is **absent** from
 *     the parent's frame tree, and carries `parentFrameId` naming its parent;
 *   - a target's own main frame id equals its target id.
 *
 * Getting any of those wrong produces a frame that is silently missing, which
 * is the failure this whole enumerator exists to avoid.
 */

const node = (id, url, name = '', childFrames = []) => ({ frame: { id, url, name }, childFrames });

function fakeSession({ targets = [], trees = {}, noContextFor = [], refuseAttach = [], evaluated = [] } = {}) {
  const handlers = new Map();
  const attached = [];
  const detached = [];
  const framesIn = (n, out = []) => {
    out.push(n.frame);
    for (const child of n.childFrames ?? []) framesIn(child, out);
    return out;
  };
  const treeFor = (id) => trees[id] ?? node(id, targets.find((t) => t.targetId === id)?.url ?? '');

  return {
    attached,
    detached,
    evaluated,
    on(method, fn) {
      if (!handlers.has(method)) handlers.set(method, []);
      handlers.get(method).push(fn);
    },
    off(method, fn) {
      const list = handlers.get(method) ?? [];
      const at = list.indexOf(fn);
      if (at !== -1) list.splice(at, 1);
    },
    listeners(method) {
      return (handlers.get(method) ?? []).length;
    },
    async send(method, params, sessionId) {
      const id = sessionId === undefined ? null : String(sessionId).replace(/^s-/, '');
      if (method === 'Target.getTargets') return { targetInfos: targets };
      if (method === 'Target.attachToTarget') {
        if (refuseAttach.includes(params.targetId)) throw new Error('Target closed');
        attached.push(params.targetId);
        return { sessionId: `s-${params.targetId}` };
      }
      if (method === 'Target.detachFromTarget') {
        detached.push(params.sessionId);
        return {};
      }
      if (method === 'Page.enable' || method === 'Runtime.disable') return {};
      if (method === 'Runtime.enable') {
        for (const frame of framesIn(treeFor(id))) {
          if (noContextFor.includes(frame.id)) continue;
          for (const fn of handlers.get('Runtime.executionContextCreated') ?? []) {
            fn({ context: { id: `c:${frame.id}`, auxData: { isDefault: true, frameId: frame.id } } });
          }
        }
        return {};
      }
      if (method === 'Page.getFrameTree') return { frameTree: treeFor(id) };
      if (method === 'Runtime.evaluate') {
        evaluated.push({ sessionId, contextId: params.contextId ?? null, expression: params.expression });
        return { result: { value: 'ok' } };
      }
      throw new Error(`unexpected ${method}`);
    },
  };
}

const page = (id, url) => ({ targetId: id, type: 'page', url });
const iframe = (id, url, parentFrameId) => ({ targetId: id, type: 'iframe', url, title: url, parentFrameId });

test('a page with no frames is one frame, and it is the top one', async () => {
  const session = fakeSession({ targets: [page('t1', 'https://a.test/')] });
  const { frames, detach } = await frameTargets(session, 't1');

  assert.equal(frames.length, 1);
  assert.deepEqual(
    { ...frames[0] },
    { index: 0, frameId: 't1', url: 'https://a.test/', name: '', kind: 'top', sessionId: 's-t1', contextId: 'c:t1' },
  );
  await detach();
  assert.deepEqual(session.detached, ['s-t1'], 'what it attached, it releases');
});

test('same-process frames come from the tree, parents before children', async () => {
  const session = fakeSession({
    targets: [page('t1', 'https://shop.test/cart')],
    trees: {
      t1: node('f-top', 'https://shop.test/cart', '', [
        node('f-a', 'https://shop.test/a.html', 'a', [node('f-a1', 'https://shop.test/a1.html', 'a1')]),
        node('f-b', 'https://other.test/b.html', 'b'),
      ]),
    },
  });
  const { frames, detach } = await frameTargets(session, 't1');

  assert.deepEqual(frames.map((f) => [f.index, f.frameId, f.kind]), [
    [0, 'f-top', 'top'],
    [1, 'f-a', 'same-process'],
    [2, 'f-a1', 'same-process'],
    [3, 'f-b', 'same-process'],
  ]);
  // One session for the whole tree — they share a renderer, and the context id
  // is what tells them apart.
  assert.deepEqual([...new Set(frames.map((f) => f.sessionId))], ['s-t1']);
  assert.deepEqual(frames.map((f) => f.contextId), ['c:f-top', 'c:f-a', 'c:f-a1', 'c:f-b']);
  assert.deepEqual(frames.map((f) => f.name), ['', 'a', 'a1', 'b']);
  await detach();
});

test('an out-of-process frame is its own target, found by the frame it hangs under', async () => {
  // It is absent from the parent's frame tree, so the tree alone cannot see it.
  // `parentFrameId` is a *frame* id, not a target id — keying off the target id
  // works on a one-level page and loses everything below it.
  const session = fakeSession({
    targets: [
      page('t1', 'https://shop.test/cart'),
      iframe('if-pay', 'https://pay.test/embed', 'f-top'),
      iframe('if-deep', 'https://risk.test/probe', 'if-pay'),
      // Another page's frame, which must not be dragged into this listing.
      iframe('if-other', 'https://ads.test/x', 'f-elsewhere'),
    ],
    trees: {
      t1: node('f-top', 'https://shop.test/cart', '', [node('f-a', 'https://shop.test/a.html', 'a')]),
      'if-pay': node('if-pay', 'https://pay.test/embed', 'pay'),
      'if-deep': node('if-deep', 'https://risk.test/probe', 'probe'),
    },
  });
  const { frames, detach } = await frameTargets(session, 't1');

  assert.deepEqual(frames.map((f) => [f.index, f.frameId, f.kind]), [
    [0, 'f-top', 'top'],
    [1, 'f-a', 'same-process'],
    [2, 'if-pay', 'oopif'],
    // A frame inside an out-of-process frame, which is reached by walking that
    // frame exactly as the page was walked.
    [3, 'if-deep', 'oopif'],
  ]);
  assert.deepEqual(frames.map((f) => f.sessionId), ['s-t1', 's-t1', 's-if-pay', 's-if-deep']);
  await detach();
  assert.deepEqual(session.detached.sort(), ['s-if-deep', 's-if-pay', 's-t1'].sort());
});

test('a frame that will not attach is reported, not dropped', async () => {
  // A silently missing frame is the worst outcome available: the picker would
  // simply not listen there and nothing would say why.
  const session = fakeSession({
    targets: [page('t1', 'https://shop.test/cart'), iframe('if-pay', 'https://pay.test/embed', 'f-top')],
    trees: { t1: node('f-top', 'https://shop.test/cart') },
    refuseAttach: ['if-pay'],
  });
  const { frames, detach } = await frameTargets(session, 't1');

  assert.equal(frames.length, 2);
  assert.equal(frames[1].frameId, 'if-pay');
  assert.equal(frames[1].sessionId, null);
  assert.match(frames[1].why, /Target closed/);
  await detach();
});

test('a subframe whose context never arrives says so; the main frame needs none', async () => {
  // The session's default context *is* the target's main frame, so that one is
  // evaluable with no context id. A subframe is not, and pretending otherwise
  // would evaluate in the top document and report the answer as the frame's.
  const session = fakeSession({
    targets: [page('t1', 'https://shop.test/cart')],
    trees: { t1: node('f-top', 'https://shop.test/cart', '', [node('f-a', 'https://shop.test/a.html', 'a')]) },
    noContextFor: ['f-top', 'f-a'],
  });
  const { frames, detach } = await frameTargets(session, 't1', { contextWaitMs: 20 });

  assert.equal(frames[0].contextId, null);
  assert.equal(frames[0].why, undefined, 'the main frame is reachable through its session alone');
  assert.equal(frames[1].contextId, null);
  assert.equal(frames[1].why, 'no execution context');
  await detach();
});

test('the context subscription is released with the walk', async () => {
  // A pick enumerates once per tab on one socket. Handlers that were only ever
  // added meant every tab's subscription was still live for the next tab's
  // contexts.
  const session = fakeSession({ targets: [page('t1', 'https://a.test/')] });
  const { detach } = await frameTargets(session, 't1');
  assert.equal(session.listeners('Runtime.executionContextCreated'), 0);
  await detach();
});

test('evaluating in a frame pairs the context with the session that owns it', async () => {
  const session = fakeSession({
    targets: [page('t1', 'https://shop.test/cart'), iframe('if-pay', 'https://pay.test/embed', 'f-top')],
    trees: {
      t1: node('f-top', 'https://shop.test/cart', '', [node('f-a', 'https://shop.test/a.html', 'a')]),
      'if-pay': node('if-pay', 'https://pay.test/embed', 'pay'),
    },
  });
  const { frames, detach } = await frameTargets(session, 't1');

  for (const frame of frames) {
    await evaluateInFrame(session, frame, { expression: 'location.href', returnByValue: true });
  }
  assert.deepEqual(session.evaluated.map((e) => [e.sessionId, e.contextId]), [
    ['s-t1', 'c:f-top'],
    ['s-t1', 'c:f-a'],
    ['s-if-pay', 'c:if-pay'],
  ]);

  // And a frame with nothing to evaluate in fails by name rather than landing
  // in the top document.
  assert.throws(
    () => evaluateInFrame(session, { index: 4, why: 'no execution context' }, { expression: '1' }),
    /frame 4 cannot be evaluated in \(no execution context\)/,
  );
  await detach();
});

test('a frame is named by index, or by a fragment of its url', () => {
  const frames = [
    { index: 0, url: 'https://shop.test/cart', name: '' },
    { index: 1, url: 'https://pay.test/embed', name: 'pay' },
    { index: 2, url: 'http://127.0.0.1:8904/nested.html', name: 'nested' },
  ];

  assert.equal(findFrame(frames, 1).index, 1, 'an index');
  assert.equal(findFrame(frames, '1').index, 1, 'an index as text, which is what a CLI hands over');
  assert.equal(findFrame(frames, 'pay.test').index, 1, 'a url fragment');
  assert.equal(findFrame(frames, 'PAY.TEST').index, 1, 'case does not matter');
  assert.equal(findFrame(frames, 'nested').index, 2, 'a frame name');
  // All digits, and not an index that exists: a port number is a url fragment.
  assert.equal(findFrame(frames, '8904').index, 2);
  assert.equal(findFrame(frames, null).index, 0, 'nothing named is the top frame');

  // The one thing that must not happen: a miss falling back to the top frame.
  // The evaluation would succeed, `querySelector` would return null, and that
  // reads as "the element is gone".
  assert.equal(findFrame(frames, 'nowhere.test'), null);
  assert.equal(findFrame(frames, 99), null);
});

test('the listing says what each frame is, and when it could not be reached', () => {
  const report = framesReport([
    { index: 0, url: 'https://shop.test/cart', name: '', kind: 'top' },
    { index: 1, url: 'https://pay.test/embed', name: 'pay', kind: 'oopif', why: 'Target closed' },
  ]);
  const lines = report.split('\n');
  assert.match(lines[0], /^\s+0 top/);
  assert.match(lines[0], /shop\.test\/cart/);
  assert.match(lines[1], /oopif/);
  assert.match(lines[1], /"pay"/);
  assert.match(lines[1], /unreachable: Target closed/);
});
