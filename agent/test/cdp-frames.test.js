import test from 'node:test';
import assert from 'node:assert/strict';

import { fileURLToPath } from 'node:url';

import { frameTargets, evaluateInFrame, findFrame, framesReport, evaluateIn, uploadFiles } from '../../cdp/cdp.mjs';

const ME = fileURLToPath(import.meta.url);
const CDP_MJS = fileURLToPath(new URL('../../cdp/cdp.mjs', import.meta.url));

/** The visibility check every attach starts with (bringToFront): a page in front says so. */
const shown = (method, params) => method === 'Runtime.evaluate' && params?.expression === 'document.visibilityState';
const SHOWN = { result: { value: 'visible', type: 'string' } };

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
    // `evaluateIn` owns its socket and closes it; the fake notes that rather
    // than throwing, so a test can assert it was released.
    closed: false,
    close() { this.closed = true; },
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
      if (shown(method, params)) return SHOWN;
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

/* ---------- eval falls through to the frames ---------- */

/**
 * The shapes a `Runtime.evaluate` reply really takes.
 *
 * `null` and `undefined` arrive with the same `value` over the wire and are
 * told apart only by `subtype`/`type` — which is the whole basis of the rule
 * below, so the fake has to be exact about it.
 */
const answer = (value) => ({ result: { type: typeof value, value } });
const nothing = () => ({ result: { type: 'object', subtype: 'null', value: null } });
const didIt = () => ({ result: { type: 'undefined' } });
const blew = (message) => ({
  result: { type: 'object', subtype: 'error' },
  exceptionDetails: { exception: { description: message } },
});

/** A page with a frame, a nested frame, and a record of what was asked where. */
function evalSession({ reply }) {
  const asked = [];
  const targets = [
    { targetId: 't1', type: 'page', url: 'https://shop.test/cart', title: 'Cart' },
    iframe('if-pay', 'https://pay.test/embed', 'f-top'),
    iframe('if-deep', 'https://risk.test/probe', 'if-pay'),
  ];
  const trees = {
    t1: node('f-top', 'https://shop.test/cart', '', [node('f-a', 'https://shop.test/a.html', 'a')]),
    'if-pay': node('if-pay', 'https://pay.test/embed', 'pay'),
    'if-deep': node('if-deep', 'https://risk.test/probe', 'probe'),
  };
  const session = fakeSession({ targets, trees });
  const send = session.send.bind(session);
  session.send = async (method, params, sessionId) => {
    if (shown(method, params)) return SHOWN;
    if (method === 'Runtime.evaluate') {
      const frameId = params.contextId
        ? String(params.contextId).replace(/^c:/, '')
        : String(sessionId).replace(/^s-/, '');
      asked.push(frameId);
      return reply(frameId);
    }
    return send(method, params, sessionId);
  };
  session.asked = asked;
  return session;
}

const quietly = async (fn) => {
  const was = console.error;
  const said = [];
  console.error = (...args) => said.push(args.join(' '));
  try {
    return { value: await fn(), said };
  } finally {
    console.error = was;
  }
};

test('an answer in the top frame costs nothing extra', async () => {
  const session = evalSession({ reply: () => answer('Cart') });
  const { value } = await quietly(() => evaluateIn('shop.test', 'document.title', { connect: async () => session }));

  assert.equal(value, 'Cart');
  assert.deepEqual(session.asked, ['t1'], 'the top frame, once');
  // No enumeration at all: frames cost an attach and a `Runtime.enable` each,
  // and the common case must not pay for them.
  assert.ok(!session.attached.includes('if-pay'), 'no frame was attached');
});

test('null in the top frame falls through to the frame that has it', async () => {
  // The reported fault: a mark inside a frame answers `null` up top, which
  // reads exactly like the element being gone.
  const session = evalSession({
    reply: (frameId) => (frameId === 'if-pay' ? answer('Pay now') : nothing()),
  });
  const { value, said } = await quietly(() => evaluateIn(
    'shop.test',
    'document.querySelector(\'[data-aida-selector="3"]\')',
    { connect: async () => session },
  ));

  assert.equal(value, 'Pay now');
  assert.deepEqual(session.asked, ['t1', 'f-a', 'if-pay'], 'in enumeration order, stopping at the hit');
  // On stderr, so a caller redirecting stdout to a file gets the value alone.
  assert.match(said.join('\n'), /frame 2 — .*pay\.test/);
});

test('a frame inside a frame is reached by the same fall-through', async () => {
  const session = evalSession({
    reply: (frameId) => (frameId === 'if-deep' ? answer('deep') : nothing()),
  });
  const { value, said } = await quietly(() => evaluateIn('shop.test', 'x', { connect: async () => session }));

  assert.equal(value, 'deep');
  assert.deepEqual(session.asked, ['t1', 'f-a', 'if-pay', 'if-deep']);
  assert.match(said.join('\n'), /frame 3 — .*risk\.test/);
});

test('a throw in the top frame is a miss too', async () => {
  // `document.querySelector(...).textContent` on a missing element does not
  // return null, it throws — and that is the commonest shape of all.
  const session = evalSession({
    reply: (frameId) => (frameId === 'if-pay'
      ? answer('Pay now')
      : blew("TypeError: Cannot read properties of null (reading 'textContent')")),
  });
  const { value } = await quietly(() => evaluateIn('shop.test', 'y', { connect: async () => session }));
  assert.equal(value, 'Pay now');
});

test('undefined is not a miss, because a click evaluates to undefined', async () => {
  // The guard that keeps this safe. `el.click()` returns undefined; treating
  // that as "not here" would run the click again in every frame of the page.
  const session = evalSession({ reply: () => didIt() });
  const { value } = await quietly(() => evaluateIn(
    'shop.test',
    'document.querySelector("#buy").click()',
    { connect: async () => session },
  ));

  assert.equal(value, undefined);
  assert.deepEqual(session.asked, ['t1'], 'it ran exactly once');
});

test('false, zero and the empty string are answers, not misses', async () => {
  for (const value of [false, 0, '']) {
    const session = evalSession({ reply: () => answer(value) });
    const out = await quietly(() => evaluateIn('shop.test', 'z', { connect: async () => session }));
    assert.equal(out.value, value);
    assert.deepEqual(session.asked, ['t1'], `${JSON.stringify(value)} ended it`);
  }
});

test('found nowhere, the top frame keeps the answer', async () => {
  // Not the last frame's error: the caller named a page, and a stack from a
  // document they never asked about would describe the wrong thing.
  const session = evalSession({ reply: () => blew('TypeError: it is not here either') });
  const { said } = await quietly(async () => {
    await assert.rejects(
      () => evaluateIn('shop.test', 'q', { connect: async () => session }),
      /it is not here either/,
    );
  });
  assert.deepEqual(session.asked, ['t1', 'f-a', 'if-pay', 'if-deep'], 'every frame was tried');
  assert.match(said.join('\n'), /not found in the top frame or any of its 3 frames/);
});

test('a named frame is pinned, and does not fall through', async () => {
  // Pinning is how a caller says "this one, and nowhere else" — for a side
  // effect that must happen once, that is the only safe form.
  const session = evalSession({ reply: (frameId) => (frameId === 'if-pay' ? nothing() : answer('elsewhere')) });
  const { value } = await quietly(() => evaluateIn('shop.test', 'q', { frame: 2, connect: async () => session }));

  assert.equal(value, null);
  assert.deepEqual(session.asked, ['if-pay'], 'one frame, once, even though it missed');
});

/* ---------- upload --frame (D611) ---------- */

/**
 * A page whose file input and "add files" button live one document down.
 *
 * `f-docs` is a same-process frame (reached through the page's session with a
 * context id); `if-files` is out of process (its own session). The input and
 * the button are wherever the test puts them; a click on the button raises the
 * chooser on the session it was evaluated through — or, with `stray`, a second
 * chooser from another session first, which must not be the one used.
 */
function uploadSession({ inputIn = null, buttonIn = null, stray = false, refuseIntercept = [], noContextFor = [] } = {}) {
  const targets = [
    { targetId: 't1', type: 'page', url: 'https://portal.test/app', title: 'Portal' },
    iframe('if-files', 'https://files.test/picker', 'f-top'),
  ];
  const trees = {
    t1: node('f-top', 'https://portal.test/app', '', [node('f-docs', 'https://portal.test/docui/#/batch-upload', 'docs')]),
    'if-files': node('if-files', 'https://files.test/picker', 'files'),
  };
  const session = fakeSession({ targets, trees, noContextFor });
  const send = session.send.bind(session);
  const on = session.on.bind(session);
  const off = session.off.bind(session);
  const choosers = [];
  session.on = (method, fn) => (method === 'Page.fileChooserOpened' ? choosers.push(fn) : on(method, fn));
  session.off = (method, fn) => {
    if (method !== 'Page.fileChooserOpened') return off(method, fn);
    const at = choosers.indexOf(fn);
    if (at !== -1) choosers.splice(at, 1);
  };
  session.choosers = choosers;
  session.log = [];
  session.send = async (method, params = {}, sessionId) => {
    if (shown(method, params)) return SHOWN;
    if (method === 'Page.setInterceptFileChooserDialog') {
      session.log.push({ method, sessionId });
      if (refuseIntercept.includes(sessionId)) throw new Error('Page.setInterceptFileChooserDialog wasn\'t found');
      return {};
    }
    if (method === 'DOM.enable' || method === 'DOM.setFileInputFiles' || method === 'Runtime.releaseObject') {
      session.log.push({ method, params, sessionId });
      return {};
    }
    if (method === 'Runtime.evaluate') {
      const frameId = params.contextId
        ? String(params.contextId).replace(/^c:/, '')
        : String(sessionId).replace(/^s-/, '');
      session.log.push({ method, frameId, sessionId, contextId: params.contextId ?? null, expression: params.expression });
      if (params.expression.includes('el.click()')) {
        if (buttonIn !== frameId) return { result: { value: 'missing' } };
        queueMicrotask(() => {
          if (stray) choosers.forEach((fn) => fn({ backendNodeId: 999 }, 's-elsewhere'));
          choosers.forEach((fn) => fn({ backendNodeId: 42 }, sessionId));
        });
        return { result: { value: 'clicked' } };
      }
      if (inputIn === frameId) return { result: { type: 'object', subtype: 'node', objectId: `obj:${frameId}` } };
      return { result: { type: 'object', subtype: 'null', value: null } };
    }
    return send(method, params, sessionId);
  };
  return session;
}

const sentOf = (session, method) => session.log.filter((e) => e.method === method);

test('upload --frame with a selector finds the input in a same-process frame and attaches there', async () => {
  const session = uploadSession({ inputIn: 'f-docs' });
  const guarded = [];
  const done = await uploadFiles('portal.test', [ME, CDP_MJS], {
    frame: 'docui',
    selector: 'input[type=file]',
    connect: async () => session,
    guard: async (id) => guarded.push(id),
  });

  // Found by evaluating in the frame: the page's session, the frame's context.
  const lookup = sentOf(session, 'Runtime.evaluate').find((e) => e.expression.startsWith('document.querySelector('));
  assert.deepEqual([lookup.sessionId, lookup.contextId], ['s-t1', 'c:f-docs']);
  // Both files, to that element, on that session; and the handle let go.
  assert.deepEqual(sentOf(session, 'DOM.setFileInputFiles').map((e) => [e.sessionId, e.params]), [
    ['s-t1', { files: [ME, CDP_MJS], objectId: 'obj:f-docs' }],
  ]);
  assert.deepEqual(sentOf(session, 'Runtime.releaseObject').map((e) => e.params.objectId), ['obj:f-docs']);

  assert.equal(done.via, 'selector');
  assert.deepEqual(done.frame, { index: 1, url: 'https://portal.test/docui/#/batch-upload' });
  assert.equal(done.target, 'https://portal.test/app');
  assert.deepEqual(guarded, ['t1'], 'the dialog guard is left behind as on the top frame');
  assert.deepEqual(session.detached.sort(), session.attached.map((id) => `s-${id}`).sort(), 'every frame session released');
  assert.ok(session.closed);
});

test('upload --frame with a click catches the chooser in a same-process frame', async () => {
  const session = uploadSession({ buttonIn: 'f-docs' });
  const done = await uploadFiles('portal.test', [ME], { frame: 1, click: '#add-files', connect: async () => session });

  const click = sentOf(session, 'Runtime.evaluate').find((e) => e.expression.includes('el.click()'));
  assert.deepEqual([click.sessionId, click.contextId], ['s-t1', 'c:f-docs']);
  assert.deepEqual(sentOf(session, 'DOM.setFileInputFiles').map((e) => [e.sessionId, e.params]), [
    ['s-t1', { files: [ME], backendNodeId: 42 }],
  ]);
  // Interception asked again, on the frame's session, before the click.
  const order = session.log.map((e) => e.method);
  assert.ok(order.lastIndexOf('Page.setInterceptFileChooserDialog') < order.findIndex((m, i) => m === 'Runtime.evaluate' && session.log[i].expression.includes('el.click()')));
  assert.equal(done.via, 'click');
  assert.equal(session.choosers.length, 0, 'the chooser listener is released');
});

test('upload --frame with a click in an out-of-process frame uses that frame\'s own session', async () => {
  const session = uploadSession({ buttonIn: 'if-files', stray: true });
  const done = await uploadFiles('portal.test', [ME], { frame: 'files.test', click: 'button.pick', connect: async () => session });

  const click = sentOf(session, 'Runtime.evaluate').find((e) => e.expression.includes('el.click()'));
  assert.equal(click.sessionId, 's-if-files');
  assert.ok(sentOf(session, 'Page.setInterceptFileChooserDialog').some((e) => e.sessionId === 's-if-files'));
  // The stray chooser from another session (backendNodeId 999) is not used.
  assert.deepEqual(sentOf(session, 'DOM.setFileInputFiles').map((e) => [e.sessionId, e.params]), [
    ['s-if-files', { files: [ME], backendNodeId: 42 }],
  ]);
  assert.deepEqual(done.frame, { index: 2, url: 'https://files.test/picker' });
});

test('a frame where file dialogs cannot be switched off is never clicked', async () => {
  // With interception off, the click would open a Windows dialog that no
  // command can close; refusing is the only safe answer.
  const session = uploadSession({ buttonIn: 'if-files', refuseIntercept: ['s-if-files'] });
  await assert.rejects(
    uploadFiles('portal.test', [ME], { frame: 2, click: 'button.pick', connect: async () => session }),
    /could not be switched off in frame 2 .* so "button\.pick" was not clicked/,
  );
  assert.ok(!sentOf(session, 'Runtime.evaluate').some((e) => e.expression.includes('el.click()')), 'no click sent');
  assert.equal(sentOf(session, 'DOM.setFileInputFiles').length, 0);
  assert.equal(session.detached.length, session.attached.length);
});

test('upload --frame that matches nothing fails with the listing and touches no document', async () => {
  const session = uploadSession({ inputIn: 'f-top' });
  await assert.rejects(
    uploadFiles('portal.test', [ME], { frame: 'nowhere', selector: 'input[type=file]', connect: async () => session }),
    (err) => /no frame matching "nowhere" in https:\/\/portal\.test/.test(err.message)
      && err.message.includes('files.test/picker') && err.message.includes('docui'),
  );
  // Not quietly tried in the top frame, where an input does exist.
  assert.ok(!sentOf(session, 'Runtime.evaluate').some((e) => e.expression.startsWith('document.querySelector(')));
  assert.equal(sentOf(session, 'DOM.setFileInputFiles').length, 0);
  assert.deepEqual(session.detached.sort(), session.attached.map((id) => `s-${id}`).sort());
  assert.ok(session.closed);
});

test('a same-process frame with no context is refused, not run in the top document', async () => {
  const session = uploadSession({ inputIn: 'f-top', noContextFor: ['f-docs'] });
  await assert.rejects(
    uploadFiles('portal.test', [ME], { frame: 'docui', selector: 'input[type=file]', connect: async () => session }),
    /frame 1 .* cannot take files \(no execution context\)/,
  );
  assert.equal(sentOf(session, 'DOM.setFileInputFiles').length, 0);
});

test('an element missing from the named frame is named with the frame', async () => {
  const session = uploadSession({ inputIn: 'f-top' });
  await assert.rejects(
    uploadFiles('portal.test', [ME], { frame: 1, selector: 'input[type=file]', connect: async () => session }),
    /no element matching "input\[type=file\]" in frame 1 — https:\/\/portal\.test\/docui/,
  );
  const clickSession = uploadSession({ buttonIn: 'f-top' });
  await assert.rejects(
    uploadFiles('portal.test', [ME], { frame: 1, click: '#add', connect: async () => clickSession }),
    /no element matching "#add" in frame 1/,
  );
  assert.equal(clickSession.choosers.length, 0);
});
