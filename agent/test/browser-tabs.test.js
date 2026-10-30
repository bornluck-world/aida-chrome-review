import test from 'node:test';
import assert from 'node:assert/strict';

import { createBrowserTabs, SCRIPTS } from '../src/browser/tabs.js';

/** The visibility check every attach starts with (bringToFront): a page in front says so. */
const shown = (method, params) => method === 'Runtime.evaluate' && params?.expression === 'document.visibilityState';
const SHOWN = { result: { value: 'visible', type: 'string' } };

/**
 * A CDP session that answers from a script.
 *
 * Kept deliberately literal about the protocol — `Target.getTargets` returns
 * `targetInfos`, an attach returns a `sessionId`, and an evaluation is scoped
 * to it — because every one of those shapes has been got wrong at least once
 * against the real thing.
 */
function fakeSession(targets, { evaluate, trees = {} } = {}) {
  const detached = [];
  const handlers = new Map();
  const target = (id) => targets.find((t) => t.targetId === id) ?? null;

  /**
   * The frame tree a target answers with.
   *
   * Defaults to one frame whose id is the target id, which is what Chrome
   * really reports: measured on Chrome 152, a page's main frame id and its
   * target id are the same string, and so are an out-of-process iframe's.
   */
  const treeFor = (id) => trees[id] ?? { frame: { id, url: target(id)?.url ?? '', name: '' } };
  const framesIn = (node, out = []) => {
    out.push(node.frame);
    for (const child of node.childFrames ?? []) framesIn(child, out);
    return out;
  };
  // A context id that says which frame it belongs to, so an evaluation can be
  // routed to the document that would really have answered it.
  const contextFor = (frameId) => `c:${frameId}`;

  const session = {
    detached,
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
    async send(method, params, sessionId) {
      if (shown(method, params)) return SHOWN;
      const id = sessionId === undefined ? null : String(sessionId).replace(/^s-/, '');
      if (method === 'Target.getTargets') return { targetInfos: targets };
      if (method === 'Target.attachToTarget') {
        if (!target(params.targetId)) throw new Error(`no target ${params.targetId}`);
        return { sessionId: `s-${params.targetId}` };
      }
      if (method === 'Target.detachFromTarget') {
        detached.push(sessionId ?? params.sessionId);
        return {};
      }
      if (method === 'Target.activateTarget') return {};
      if (method === 'Page.enable' || method === 'Runtime.disable') return {};
      if (method === 'Runtime.enable') {
        // Replayed before the call resolves, which is what Chrome does and what
        // `frameTargets` relies on — with a bounded wait behind it in case a
        // build ever stops doing so.
        for (const frame of framesIn(treeFor(id))) {
          for (const fn of handlers.get('Runtime.executionContextCreated') ?? []) {
            fn({ context: { id: contextFor(frame.id), auxData: { isDefault: true, frameId: frame.id } } });
          }
        }
        return {};
      }
      if (method === 'Page.getFrameTree') return { frameTree: treeFor(id) };
      if (method === 'Runtime.evaluate') {
        // Which document this landed in: the named context, or the target's own
        // main frame when no context was given.
        const frameId = params.contextId ? String(params.contextId).replace(/^c:/, '') : id;
        return evaluate ? evaluate(id, params.expression, frameId) : { result: { value: {} } };
      }
      throw new Error(`unexpected ${method}`);
    },
  };
  return session;
}

const page = (id, url, title = id) => ({ targetId: id, type: 'page', url, title });
/** An out-of-process frame: its own target, named by the frame it hangs under. */
const frameTarget = (id, url, parentFrameId) => ({
  targetId: id, type: 'iframe', url, title: url, parentFrameId,
});
/** A frame tree node, in the shape `Page.getFrameTree` returns. */
const node = (id, url, name, children = []) => ({
  frame: { id, url, name }, childFrames: children.map((c) => c),
});

/**
 * What a frame answers when the picker asks whether it is worth an overlay.
 *
 * Every pick now asks each frame for its marks and its size before injecting,
 * so a fake that does not answer this question gets no picker at all.
 */
const frameState = (marks = [], width = 800, height = 600) => ({ result: { value: { marks, width, height } } });

test('tabs are listed with their ids, and the one in front is marked', async () => {
  const session = fakeSession(
    [
      page('t1', 'https://chatgpt.com/c/aaa', 'ChatGPT'),
      page('t2', 'https://chatgpt.com/c/bbb', 'ChatGPT'),
      { targetId: 'sw', type: 'service_worker', url: 'chrome-extension://x/background.js' },
      page('dev', 'devtools://devtools/bundled/x.html', 'DevTools'),
      // AIDA's own side panel. It is a page target, and it is the one with
      // focus at the moment the Page button is clicked — so leaving it in the
      // list made "read the tab in front" attach the panel's own UI text.
      page('panel', 'chrome-extension://abc/sidepanel/index.html', 'AIDA'),
      page('settings', 'chrome://settings/', 'Settings'),
    ],
    {
      evaluate: (id) => ({
        result: { value: { visible: id !== 't1', focused: id === 't2' } },
      }),
    },
  );

  const tabs = createBrowserTabs({}, { connect: async () => session });
  const { port, tabs: list } = await tabs.list({});

  assert.equal(port, 19222, 'the default debug port when none is named');
  assert.deepEqual(list.map((t) => t.id), ['t1', 't2'],
    'a service worker, a DevTools window, AIDA\'s own panel and chrome:// are not tabs');
  // Two tabs, same site, same title. The id is the only thing that tells them
  // apart, which is why it is in the payload and shown in the picker.
  assert.deepEqual(list.map((t) => t.title), ['ChatGPT', 'ChatGPT']);
  assert.deepEqual(list.map((t) => t.focused), [false, true]);
  assert.deepEqual(list.map((t) => t.visible), [false, true]);
});

test('a tab that will not answer is still listed', async () => {
  // A crashed renderer or an error page cannot run script. Dropping it from
  // the list would make a tab the user can plainly see simply missing.
  const session = fakeSession([page('t1', 'https://a.test'), page('t2', 'https://b.test')], {
    evaluate: (id) => {
      if (id === 't1') throw new Error('Target closed');
      return { result: { value: { visible: true, focused: true } } };
    },
  });

  const tabs = createBrowserTabs({}, { connect: async () => session });
  const { tabs: list } = await tabs.list({});
  assert.deepEqual(list.map((t) => t.id), ['t1', 't2']);
  assert.deepEqual(list.find((t) => t.id === 't1'), {
    id: 't1', title: 't1', url: 'https://a.test', focused: false, visible: false,
  });
});

test('Page reads the tab in front; Tabs reads the one it was given', async () => {
  const session = fakeSession([page('t1', 'https://a.test'), page('t2', 'https://b.test')], {
    evaluate: (id, expression) => {
      if (expression.includes('visibilityState')) {
        return { result: { value: { visible: true, focused: id === 't2' } } };
      }
      return { result: { value: { title: id, url: `https://${id}.test`, text: `text of ${id}`, chars: 11 } } };
    },
  });

  const tabs = createBrowserTabs({}, { connect: async () => session });

  const front = await tabs.read({});
  assert.equal(front.id, 't2', 'focus beats document order');
  assert.equal(front.text, 'text of t2');

  // A named tab is a choice already made, and must not be second-guessed by a
  // focus check — the picker exists precisely to read something else.
  const chosen = await tabs.read({ id: 't1' });
  assert.equal(chosen.id, 't1');
  assert.equal(chosen.text, 'text of t1');
});

test('nothing focused falls back to something visible, then to any tab', async () => {
  const visible = fakeSession([page('t1', 'https://a.test'), page('t2', 'https://b.test')], {
    evaluate: (id, expression) => (expression.includes('visibilityState')
      ? { result: { value: { visible: id === 't2', focused: false } } }
      : { result: { value: { title: id, url: '', text: '', chars: 0 } } }),
  });
  assert.equal((await createBrowserTabs({}, { connect: async () => visible }).read({})).id, 't2');

  const none = fakeSession([page('t1', 'https://a.test')], {
    evaluate: (_id, expression) => (expression.includes('visibilityState')
      ? { result: { value: { visible: false, focused: false } } }
      : { result: { value: { title: 't1', url: '', text: '', chars: 0 } } }),
  });
  assert.equal((await createBrowserTabs({}, { connect: async () => none }).read({})).id, 't1',
    'a headless browser has no visible tab and still has tabs');
});

test('the Page button never reads AIDA itself', async () => {
  // The failure this exists to prevent, seen live: the side panel is a page
  // target and it has focus when its own button is clicked, so "the tab in
  // front" was the panel, and the composer filled with AIDA's own UI text.
  const session = fakeSession(
    [
      page('panel', 'chrome-extension://abc/sidepanel/index.html', 'AIDA'),
      page('real', 'https://example.test/article', 'An article'),
    ],
    {
      evaluate: (id, expression) => (expression.includes('visibilityState')
        // The panel is the focused one, which is exactly the trap.
        ? { result: { value: { visible: true, focused: id === 'panel' } } }
        : { result: { value: { title: id, url: '', text: `text of ${id}`, chars: 0 } } }),
    },
  );

  const read = await createBrowserTabs({}, { connect: async () => session }).read({});
  assert.equal(read.id, 'real');
});

test('identity only: no page is evaluated when the text is not wanted', async () => {
  // What Page and Tabs actually attach now — an id and a URL, and the model
  // fetches the content itself if it wants it. Pulling up to 40,000 characters
  // to throw them away is waste on the wire; attaching them was worse than
  // waste on a small local window.
  const evaluated = [];
  const session = fakeSession([page('t1', 'https://a.test', 'A'), page('t2', 'https://b.test', 'B')], {
    evaluate: (id, expression) => {
      if (!expression.includes('visibilityState')) evaluated.push(id);
      return expression.includes('visibilityState')
        ? { result: { value: { visible: true, focused: id === 't2' } } }
        : { result: { value: { title: id, url: '', text: 'body', chars: 4 } } };
    },
  });

  const out = await createBrowserTabs({}, { connect: async () => session }).read({ text: false });
  assert.deepEqual(out, { port: 19222, id: 't2', title: 'B', url: 'https://b.test' });
  assert.equal(out.text, undefined, 'no text field at all, rather than an empty one');
  assert.deepEqual(evaluated, [], 'the page body was never read');
});

test('a tab that closed between listing and reading says so', async () => {
  const session = fakeSession([page('t1', 'https://a.test')]);
  const tabs = createBrowserTabs({}, { connect: async () => session });
  await assert.rejects(
    () => tabs.read({ id: 'gone' }),
    (err) => err.code === 'no_tab' && /no longer open/.test(err.message),
  );
});

test('no debug port is a named failure, not a stack trace', async () => {
  const tabs = createBrowserTabs({}, {
    connect: async () => { throw new Error('ECONNREFUSED'); },
  });
  await assert.rejects(
    () => tabs.list({ port: 19999 }),
    (err) => err.code === 'browser_not_connected' && /19999/.test(err.message),
  );
});

test('the session is closed whether the read works or not', async () => {
  const ok = fakeSession([page('t1', 'https://a.test')], {
    evaluate: () => ({ result: { value: { title: 't', url: '', text: '', chars: 0 } } }),
  });
  await createBrowserTabs({}, { connect: async () => ok }).read({});
  assert.equal(ok.closed, true);

  const bad = fakeSession([]);
  await createBrowserTabs({}, { connect: async () => bad }).read({}).catch(() => {});
  assert.equal(bad.closed, true, 'a socket left open per failed click is a leak');
});

test('the routes answer, and name the port when Chrome is not listening', async (t) => {
  const { startTestAgent } = await import('./helpers.js');
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const auth = { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' };

  agent.ctx.browser = createBrowserTabs({}, {
    connect: async () => fakeSession([page('t1', 'https://a.test', 'A')], {
      evaluate: (id, expression) => (expression.includes('visibilityState')
        ? { result: { value: { visible: true, focused: true } } }
        : { result: { value: { title: 'A', url: 'https://a.test', text: 'hello', chars: 5 } } }),
    }),
  });

  const listed = await (await agent.fetch('/browser/tabs', { headers: auth })).json();
  assert.deepEqual(listed.tabs.map((tab) => tab.id), ['t1']);

  const read = await (await agent.fetch('/browser/page', {
    method: 'POST', headers: auth, body: JSON.stringify({}),
  })).json();
  assert.equal(read.text, 'hello');
  assert.equal(read.id, 't1');

  // 503, not 500: the agent is fine, the browser is not running with a port.
  agent.ctx.browser = createBrowserTabs({}, {
    connect: async () => { throw new Error('nope'); },
  });
  const down = await agent.fetch('/browser/tabs', { headers: auth });
  assert.equal(down.status, 503);
  assert.equal((await down.json()).error, 'browser_not_connected');
});

/* ---------- the element picker ---------- */

test('a pick listens in every visible tab, and the one clicked in answers', async () => {
  // The picker used to go into one tab — the focus probe's guess — and with two
  // windows side by side the page under the mouse was often not the one
  // listening. Every visible page listens now; the first to answer wins.
  const injected = [];
  const cancelled = [];
  let releaseT1;
  const session = fakeSession(
    [page('t1', 'https://example.com/a'), page('t2', 'https://example.com/b'), page('bg', 'https://example.com/c')],
    {
      evaluate: (id, expression) => {
        if (expression.startsWith('window.__aidaPickCancel')) {
          cancelled.push([id, expression]);
          if (id === 't1') releaseT1();
          return { result: { value: null } };
        }
        if (expression.includes('marks:')) return frameState();
        if (expression.includes('data-aida-picker')) {
          injected.push(id);
          // t1 waits for a click that never comes; t2 is where the click lands.
          if (id === 't1') {
            return new Promise((resolve) => {
              releaseT1 = () => resolve({ result: { value: { cancelled: 'elsewhere' } } });
            });
          }
          return {
            result: {
              value: {
                url: 'https://example.com/b',
                title: 'B',
                picked: { index: 3, selector: '[data-aida-selector="3"]', describes: 'h2#title.price' },
              },
            },
          };
        }
        return { result: { value: { visible: id !== 'bg', focused: false } } };
      },
    },
  );

  const tabs = createBrowserTabs({}, { connect: async () => session });
  const out = await tabs.pick({});

  assert.deepEqual(injected.sort(), ['t1', 't2'], 'every visible tab, and not the background one');
  assert.equal(out.id, 't2', 'the tab that was clicked in');
  assert.equal(out.picked.selector, '[data-aida-selector="3"]');
  // The other page is told to stop rather than left with an overlay for 45s.
  assert.deepEqual(cancelled.map(([id]) => id), ['t1']);
  assert.match(cancelled[0][1], /"elsewhere"/);
  // The session is handed back whatever happens; a leaked attachment keeps a
  // debugger banner on the user's tab.
  assert.ok(session.detached.includes('s-t1') && session.detached.includes('s-t2'));
});

test('a cancelled pick is an answer, not an error', async () => {
  const session = fakeSession([page('t1', 'https://example.com/a')], {
    evaluate: (id, expression) => {
      if (expression.includes('marks:')) return frameState();
      if (expression.includes('data-aida-picker')) {
        return { result: { value: { url: 'https://example.com/a', title: 'A', cancelled: 'escape' } } };
      }
      return { result: { value: { visible: true, focused: true } } };
    },
  });

  const tabs = createBrowserTabs({}, { connect: async () => session });
  const out = await tabs.pick({});
  assert.equal(out.cancelled, 'escape');
  assert.equal(out.picked, undefined, 'nothing was marked, so nothing is reported as marked');
});

test('a named tab is picked from without a focus check', async () => {
  const probed = [];
  const session = fakeSession(
    [page('t1', 'https://example.com/a'), page('t2', 'https://example.com/b')],
    {
      evaluate: (id, expression) => {
        if (expression.includes('marks:')) return frameState();
        if (!expression.includes('data-aida-picker')) {
          probed.push(id);
          return { result: { value: { visible: true, focused: true } } };
        }
        return { result: { value: { url: 'https://example.com/a', title: 'A', cancelled: 'nothing' } } };
      },
    },
  );

  const tabs = createBrowserTabs({}, { connect: async () => session });
  const out = await tabs.pick({ id: 't1' });
  assert.equal(out.id, 't1');
  assert.deepEqual(probed, [], 'a choice already made is not second-guessed');
});

test('picking from a tab that has closed says so', async () => {
  const session = fakeSession([page('t1', 'https://example.com/a')]);
  const tabs = createBrowserTabs({}, { connect: async () => session });
  await assert.rejects(() => tabs.pick({ id: 'gone' }), (err) => err.code === 'no_tab');
});

test('the picker script leaves nothing behind but the attribute', async () => {
  // Read from the source rather than run: the script only runs inside a page.
  const src = await import('node:fs').then((fs) => fs.readFileSync(
    new URL('../src/browser/tabs.js', import.meta.url), 'utf8',
  ));
  const script = src.slice(src.indexOf('const PICK_ELEMENT'), src.indexOf('export function createBrowserTabs'));

  // Every listener it adds, it removes.
  for (const event of ['mousemove', 'mousedown', 'mouseup', 'click', 'keydown']) {
    assert.ok(script.includes(`window.addEventListener('${event}'`), `${event} is listened for`);
    assert.ok(script.includes(`window.removeEventListener('${event}'`), `${event} is released`);
  }
  assert.ok(script.includes('box.remove()') && script.includes('hint.remove()'), 'the overlay is removed');
  assert.ok(script.includes("delete window.__aidaPickCancel"), 'and the global with it');
  // Reuse before mint: the same element picked twice keeps its number.
  assert.ok(script.includes("let index = Number(el.getAttribute(KEY));"), 'an existing mark is read first');
  assert.ok(script.includes('Math.max.apply(null, used) + 1'), 'a new mark is the highest plus one');
  // A backslash here would be one escaping layer away from a syntax error
  // inside somebody's page.
  assert.ok(!script.includes(String.fromCharCode(92)), 'the injected script carries no escapes');
});


test('the drag overlay reports a box and never an image', async () => {
  // The page measures; CDP captures. Nothing the page draws can forge the
  // picture, and a page that covers the overlay is still photographed as it is.
  const src = await import('node:fs').then((fs) => fs.readFileSync(
    new URL('../src/browser/tabs.js', import.meta.url), 'utf8'));
  const script = src.slice(src.indexOf('const DRAG_RECT'), src.indexOf('const PICK_ELEMENT'));

  assert.ok(!script.includes('toDataURL') && !script.includes('captureStream'),
    'the page must not produce the image');
  assert.match(script, /resolve\(value\)/);
  assert.match(script, /ratio: window\.devicePixelRatio/, 'the caller needs the scale to say what it captured');

  // Every listener it adds, it removes.
  for (const event of ['mousedown', 'mousemove', 'mouseup', 'keydown']) {
    assert.ok(script.includes(`window.addEventListener('${event}'`), `${event} is listened for`);
    assert.ok(script.includes(`window.removeEventListener('${event}'`), `${event} is released`);
  }
  assert.ok(script.includes('veil.remove()') && script.includes('box.remove()') && script.includes('hint.remove()'));
  assert.ok(script.includes('delete window.__aidaShotCancel'), 'and the global with it');
  // A second call replaces the first rather than stacking two overlays.
  assert.ok(script.includes("if (window.__aidaShotCancel) window.__aidaShotCancel('restarted')"));
  // A click rather than a drag is "none of it" — capturing a 2px box would be
  // a picture of nothing that still costs a turn to look at.
  assert.match(script, /rect\.width < 8 \|\| rect\.height < 8/);
  // A backslash here would be one escaping layer away from a syntax error
  // inside somebody's page.
  assert.ok(!script.includes(String.fromCharCode(92)), 'the injected script carries no escapes');
});

test('a full-page capture asks for the part below the fold', async () => {
  // The reason this goes through the agent at all: the extension API cannot
  // see past the viewport, and needs host permission for the URL besides.
  const src = await import('node:fs').then((fs) => fs.readFileSync(
    new URL('../src/browser/tabs.js', import.meta.url), 'utf8'));
  const at = src.indexOf('async shot(');
  assert.ok(at > 0, 'the capture method exists');
  const shot = src.slice(at, at + 3500);
  assert.match(shot, /captureBeyondViewport: true/);
  // A clip is in CSS pixels, which is what the overlay measured in — scaling
  // it here would count the device ratio twice on a HiDPI display.
  assert.match(shot, /clip = \{ \.\.\.out\.rect, scale: 1 \}/);
  // A cancel comes back as an answer, not an error.
  assert.match(shot, /return \{ port: resolved, id: target\.targetId, cancelled: out\.cancelled \}/);
});

test('both injected scripts are valid JavaScript once built', () => {
  // The one check the two tests above cannot make: they read the *source* of
  // the template, so an interpolation that produces broken output reads fine
  // to them. A `${'${X}'}` typo shipped `${X}` as literal text into the page
  // and came back as "SyntaxError: missing ) after argument list" — from
  // somebody else's page, three layers away from the mistake.
  //
  // Building the string and parsing it costs nothing and is exact.
  const build = (name) => {
    const src = String(name);
    assert.doesNotThrow(() => new Function(`return ${src};`), `${src.slice(0, 40)}… does not parse`);
  };
  // Reached through the module's own exports rather than by re-reading the
  // file, so what is tested is what is sent. The picker is built with its
  // argument, the way the reselect test builds its clues: it carries the mark
  // number the agent assigned, because a frame cannot see the other frames'
  // marks and two of them would otherwise mint the same one.
  const shot = SCRIPTS.DRAG_RECT;
  const pick = SCRIPTS.PICK_ELEMENT({ nextIndex: 4 });
  const state = SCRIPTS.FRAME_STATE;
  for (const script of [shot, pick, state]) {
    assert.equal(typeof script, 'string');
    assert.ok(!script.includes('${'), 'nothing was left uninterpolated');
    build(script);
  }
  assert.match(pick, /"nextIndex":4/, 'the floor travels as JSON, not as interpolated code');
  // The whole picker is one template literal, so a stray backtick anywhere in
  // it — a comment included — would end the string and the rest of the file
  // would be parsed as JavaScript. It has happened.
  assert.ok(!String(SCRIPTS.PICK_ELEMENT).includes('`' + '`'), 'no empty backtick pair crept in');
});


/* ---------- saying what it is doing ---------- */

test('the steps of finding the page are reported in order, down to the tab that did not answer', async () => {
  const session = fakeSession([page('t1', 'https://a.test', 'Alpha'), page('t2', 'https://b.test', 'Beta')], {
    evaluate: (id, expression) => {
      if (expression.includes('visibilityState')) {
        if (id === 't1') throw new Error('Target closed');
        return { result: { value: { visible: true, focused: true } } };
      }
      return { result: { value: {} } };
    },
  });
  const steps = [];
  const tabs = createBrowserTabs({}, { connect: async () => session });
  const out = await tabs.read({ text: false, onStep: (text) => steps.push(text) });

  assert.equal(out.id, 't2');
  assert.match(steps[0], /Connecting to Chrome on port 19222/);
  assert.match(steps[1], /Connected — 2 tabs open/);
  assert.ok(steps.some((line) => /No answer from Alpha — skipped/.test(line)), steps.join(' | '));
  assert.match(steps.at(-1), /In front: Beta/);
});

test('one frozen tab cannot hold the focus probe for the transport\'s twenty seconds', async () => {
  // Each probe call carries its own short bound. Without one it inherited the
  // CDP default, and a tab blocked on an alert held Page and Tabs for 20s.
  const bounds = [];
  const session = fakeSession([page('t1', 'https://a.test')], {
    evaluate: () => ({ result: { value: { visible: true, focused: true } } }),
  });
  const send = session.send.bind(session);
  session.send = (method, params, sessionId, options) => {
    if (method === 'Target.attachToTarget' || method === 'Runtime.evaluate') bounds.push(options?.timeoutMs);
    return send(method, params, sessionId);
  };
  await createBrowserTabs({}, { connect: async () => session }).list({});
  assert.ok(bounds.length >= 2);
  for (const ms of bounds) assert.ok(ms > 0 && ms <= 2_000, `probe bounded, got ${ms}`);
});

test('several visible tabs and none focused: the last-focused tab decides, and says so', async () => {
  const session = fakeSession([page('t1', 'https://a.test', 'A'), page('t2', 'https://b.test', 'B')], {
    evaluate: (_id, expression) => (expression.includes('visibilityState')
      ? { result: { value: { visible: true, focused: false } } }
      : { result: { value: {} } }),
  });
  const steps = [];
  const tabs = createBrowserTabs({}, { connect: async () => session });
  const out = await tabs.read({ text: false, hint: { url: 'https://b.test', title: 'B' }, onStep: (t) => steps.push(t) });
  assert.equal(out.id, 't2', 'not document order');
  assert.match(steps.at(-1), /2 tabs could be it — using the last focused: B/);

  const guessed = await tabs.read({ text: false, hint: { url: 'https://elsewhere.test' } });
  assert.equal(guessed.id, 't1', 'a hint that matches nothing falls back to the first candidate');
});

/* ---------- ending a pick, and finding a pick again ---------- */

test('a second press ends a waiting pick the way Escape would', async () => {
  let release;
  const session = fakeSession([page('t1', 'https://a.test')], {
    evaluate: (_id, expression) => {
      if (expression.startsWith('window.__aidaPickCancel')) {
        release(JSON.parse(expression.match(/\((".*")\)$/)[1]));
        return { result: { value: null } };
      }
      if (expression.includes('marks:')) return frameState();
      if (expression.includes('data-aida-picker')) {
        return new Promise((resolve) => {
          release = (why) => resolve({ result: { value: { cancelled: why } } });
        });
      }
      return { result: { value: { visible: true, focused: true } } };
    },
  });
  const tabs = createBrowserTabs({}, { connect: async () => session });

  assert.deepEqual(await tabs.cancelPick(), { cancelled: false }, 'nothing waiting is not an error');
  const waiting = tabs.pick({});
  // Let the pick reach the page before pressing again.
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(await tabs.cancelPick(), { cancelled: true });
  const out = await waiting;
  assert.equal(out.cancelled, 'button');
  assert.equal(out.picked, undefined);
});

test('reselect brings the tab forward and reports what the page found', async () => {
  const activated = [];
  const session = fakeSession([page('t1', 'https://a.test')], {
    evaluate: (_id, expression) => {
      assert.match(expression, /data-aida-selector/);
      return { result: { value: { found: true, how: 'fingerprint', index: 3, selector: '[data-aida-selector="3"]' } } };
    },
  });
  const send = session.send.bind(session);
  session.send = (method, params, sessionId, options) => {
    if (method === 'Target.activateTarget') { activated.push(params.targetId); return Promise.resolve({}); }
    return send(method, params, sessionId, options);
  };
  const tabs = createBrowserTabs({}, { connect: async () => session });

  const out = await tabs.reselect({ id: 't1', picked: { index: 3, describes: 'button', text: 'Buy' } });
  assert.deepEqual(activated, ['t1'], 'in front before it scrolls');
  assert.equal(out.found, true);
  assert.equal(out.how, 'fingerprint');
  assert.ok(session.detached.includes('s-t1'));
});

test('a reselect that cannot find its element, or its tab, answers rather than throws', async () => {
  const session = fakeSession([page('t1', 'https://a.test')], {
    evaluate: () => ({ result: { value: { found: false } } }),
  });
  const send = session.send.bind(session);
  session.send = (method, ...rest) => (method === 'Target.activateTarget' ? Promise.resolve({}) : send(method, ...rest));
  const tabs = createBrowserTabs({}, { connect: async () => session });

  const gone = await tabs.reselect({ id: 't1', picked: { index: 9 } });
  assert.equal(gone.found, false);
  assert.equal(gone.reason, 'not_found');

  const closed = await tabs.reselect({ id: 'nope', picked: { index: 9 } });
  assert.equal(closed.found, false);
  assert.equal(closed.reason, 'tab_closed');
});

test('the reselect script parses once built and carries no escapes', () => {
  const built = SCRIPTS.RESELECT({
    index: 3,
    describes: 'button#buy.primary',
    path: 'main > div:nth-of-type(2) > button',
    attrs: { 'aria-label': 'Buy "now"' },
    text: 'Buy now for £5…',
  });
  assert.doesNotThrow(() => new Function(`return ${built};`));
  assert.ok(!String(SCRIPTS.RESELECT).includes(String.fromCharCode(92)), 'the template carries no escapes');
  // Mark first, then the clues — and a found element is shown, not just reported.
  assert.ok(built.indexOf("how = el ? 'mark' : null") < built.indexOf("how = 'fingerprint'"));
  assert.match(built, /scrollIntoView/);
});

test('page and tabs stream their steps, then one result', async (t) => {
  const { startTestAgent } = await import('./helpers.js');
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const auth = { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' };

  agent.ctx.browser = createBrowserTabs({}, {
    connect: async () => fakeSession([page('t1', 'https://a.test', 'A')], {
      evaluate: () => ({ result: { value: { visible: true, focused: true } } }),
    }),
  });

  const frames = async (path, body) => {
    const res = await agent.fetch(path, { method: 'POST', headers: auth, body: JSON.stringify(body) });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/event-stream/);
    return (await res.text()).split('\n\n').filter(Boolean).map((f) => JSON.parse(f.replace(/^data: /, '')));
  };

  const page1 = await frames('/browser/page/stream', { text: false });
  assert.ok(page1.length > 2);
  assert.ok(page1.slice(0, -1).every((f) => f.type === 'step' && typeof f.text === 'string'));
  assert.equal(page1.at(-1).type, 'result');
  assert.equal(page1.at(-1).data.id, 't1');

  const list = await frames('/browser/tabs/stream', {});
  assert.deepEqual(list.at(-1).data.tabs.map((tab) => tab.id), ['t1']);

  agent.ctx.browser = createBrowserTabs({}, { connect: async () => { throw new Error('nope'); } });
  const down = await frames('/browser/page/stream', {});
  assert.equal(down.at(-1).type, 'error');
  assert.equal(down.at(-1).error, 'browser_not_connected');

  const cancel = await agent.fetch('/browser/pick/cancel', { method: 'POST', headers: auth, body: '{}' });
  assert.deepEqual(await cancel.json(), { cancelled: false });

  const bad = await agent.fetch('/browser/reselect', { method: 'POST', headers: auth, body: JSON.stringify({ id: 't1' }) });
  assert.equal(bad.status, 400);

  // The frame is shape-checked too. It chooses which document to look in, and
  // `findFrame` takes either an index or a url fragment — so a number where a
  // string was meant does not fail, it looks somewhere else.
  for (const frame of [3, 'top', { index: -1 }, { index: 'two' }, { index: 1, url: 7 }]) {
    const res = await agent.fetch('/browser/reselect', {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ id: 't1', picked: { index: 4, frame } }),
    });
    assert.equal(res.status, 400, `picked.frame ${JSON.stringify(frame)} should be refused`);
    assert.match((await res.json()).detail, /picked\.frame/);
  }
});

/* ---------- frames ---------- */

/**
 * A page shaped like the ones this was broken on: a top document, a frame it
 * can see into, a 1×1 tracking frame, and a payment frame in its own process.
 *
 * The frame ids deliberately differ from the target id, because the code groups
 * out-of-process frames by the *frame* they hang under — `parentFrameId` — and
 * keying that off the target id instead happens to work on a one-level page and
 * silently loses a nested frame.
 */
const framedPage = () => ({
  targets: [
    page('t1', 'https://shop.test/cart', 'Cart'),
    frameTarget('if-pay', 'https://pay.test/embed', 'f-top'),
  ],
  trees: {
    t1: node('f-top', 'https://shop.test/cart', '', [
      node('f-same', 'https://shop.test/widget.html', 'widget'),
      node('f-px', 'https://ads.test/px', 'px'),
    ]),
    'if-pay': node('if-pay', 'https://pay.test/embed', 'pay'),
  },
});

/**
 * What each frame of that page answers when asked whether it is pointable.
 *
 * Described once, because the shape is the point: the tracking pixel measures
 * 1x1, so it must never be injected into, and every other frame must be.
 */
const stateFor = (frameId, marks = []) => (frameId === 'f-px' ? frameState([], 1, 1) : frameState(marks));

/** The number the agent handed this frame, read back out of the built script. */
const floorIn = (expression) => JSON.parse(expression.slice(expression.lastIndexOf('})(') + 3, -1)).nextIndex;

test('a pick reaches into a frame, and the reference says which one', async () => {
  const { targets, trees } = framedPage();
  const injected = [];
  const session = fakeSession(targets, {
    trees,
    evaluate: (id, expression, frameId) => {
      if (expression.includes('marks:')) return stateFor(frameId);
      if (expression.startsWith('window.__aidaPickCancel')) return { result: { value: null } };
      if (expression.includes('data-aida-picker')) {
        injected.push(frameId);
        // The click lands in the payment frame — the one in its own process,
        // which is the case the top-frame-only picker could not see at all.
        if (frameId !== 'if-pay') return new Promise(() => {});
        return {
          result: {
            value: {
              // What the *frame* reports about itself, which is not the page.
              url: 'https://pay.test/embed',
              title: 'pay',
              picked: { index: 1, selector: '[data-aida-selector="1"]', describes: 'button.pay' },
            },
          },
        };
      }
      return { result: { value: { visible: true, focused: true } } };
    },
  });

  const tabs = createBrowserTabs({}, { connect: async () => session });
  const out = await tabs.pick({});

  assert.deepEqual(injected.sort(), ['f-same', 'f-top', 'if-pay'],
    'every frame worth pointing at, and the 1x1 one left alone');
  assert.equal(out.picked.selector, '[data-aida-selector="1"]');
  assert.deepEqual(out.picked.frame, {
    index: 3, url: 'https://pay.test/embed', name: 'pay', kind: 'oopif',
  });
  // The page stays the page. `out.url` used to be whatever document answered,
  // so a framed pick reported the payment provider as the page the user was
  // looking at — and that line is what the panel labels "URL:".
  assert.equal(out.url, 'https://shop.test/cart');
  assert.equal(out.id, 't1', 'the tab, not the frame target');
});

test('a top-frame pick is unchanged: no frame on the reference', async () => {
  const { targets, trees } = framedPage();
  const session = fakeSession(targets, {
    trees,
    evaluate: (id, expression, frameId) => {
      if (expression.includes('marks:')) return stateFor(frameId);
      if (expression.startsWith('window.__aidaPickCancel')) return { result: { value: null } };
      if (expression.includes('data-aida-picker')) {
        if (frameId !== 'f-top') return new Promise(() => {});
        return {
          result: {
            value: {
              url: 'https://shop.test/cart',
              title: 'Cart',
              picked: { index: 1, selector: '[data-aida-selector="1"]', describes: 'h1' },
            },
          },
        };
      }
      return { result: { value: { visible: true, focused: true } } };
    },
  });

  const out = await createBrowserTabs({}, { connect: async () => session }).pick({});
  assert.equal(out.picked.frame, undefined, 'nothing extra for the ordinary case');
  assert.equal(out.url, 'https://shop.test/cart');
});

test('the pick is cancelled in every frame, not just every tab', async () => {
  const { targets, trees } = framedPage();
  const cancelled = [];
  const session = fakeSession(targets, {
    trees,
    evaluate: (id, expression, frameId) => {
      if (expression.includes('marks:')) return stateFor(frameId);
      if (expression.startsWith('window.__aidaPickCancel')) {
        cancelled.push(frameId);
        return { result: { value: null } };
      }
      if (expression.includes('data-aida-picker')) {
        if (frameId !== 'f-same') return new Promise(() => {});
        return { result: { value: { url: 'x', title: 'x', cancelled: 'escape' } } };
      }
      return { result: { value: { visible: true, focused: true } } };
    },
  });

  await createBrowserTabs({}, { connect: async () => session }).pick({});
  // Every frame that was listening, and not the one that answered: an overlay
  // left in a frame sits there for forty-five seconds after the pick is over.
  assert.deepEqual(cancelled.sort(), ['f-top', 'if-pay']);
});

test('a frame nobody could point at is never injected into, so it cannot win the race', async () => {
  // The 1x1 frame answers instantly if it is asked. `firstAnswer` resolves on
  // the first answer of any kind, so an injected tracking pixel would end the
  // pick before the user had moved the mouse — which is why the decision is
  // made out here, from its size, rather than by a script inside the page.
  const { targets, trees } = framedPage();
  const session = fakeSession(targets, {
    trees,
    evaluate: (id, expression, frameId) => {
      if (expression.includes('marks:')) return stateFor(frameId);
      if (expression.startsWith('window.__aidaPickCancel')) return { result: { value: null } };
      if (expression.includes('data-aida-picker')) {
        if (frameId === 'f-px') return { result: { value: { cancelled: 'nothing' } } };
        if (frameId !== 'f-same') return new Promise(() => {});
        return {
          result: {
            value: { url: 'x', title: 'x', picked: { index: 1, selector: '[data-aida-selector="1"]', describes: 'b' } },
          },
        };
      }
      return { result: { value: { visible: true, focused: true } } };
    },
  });

  const out = await createBrowserTabs({}, { connect: async () => session }).pick({});
  assert.equal(out.picked?.index, 1, 'the pick waited for a real click');
});

test('the mark number is the highest across every frame of the tab', async () => {
  // Per document it would not be. A cross-origin frame cannot read the top
  // document's marks, so each frame left to itself would mint the same number
  // and one selector would name two different elements.
  const { targets, trees } = framedPage();
  const handed = [];
  // The cancel hook resolves that frame's waiting picker, which is what a real
  // page does — and what lets this finish rather than sit on the pick's own
  // forty-five second deadline.
  const waitingIn = new Map();
  const session = fakeSession(targets, {
    trees,
    evaluate: (id, expression, frameId) => {
      if (expression.includes('marks:')) {
        if (frameId === 'f-top') return stateFor(frameId, [1, 3]);
        if (frameId === 'if-pay') return stateFor(frameId, [7]);
        return stateFor(frameId);
      }
      if (expression.startsWith('window.__aidaPickCancel')) {
        waitingIn.get(frameId)?.({ result: { value: { cancelled: 'button' } } });
        return { result: { value: null } };
      }
      if (expression.includes('data-aida-picker')) {
        handed.push(floorIn(expression));
        return new Promise((resolve) => waitingIn.set(frameId, resolve));
      }
      return { result: { value: { visible: true, focused: true } } };
    },
  });

  const tabs = createBrowserTabs({}, { connect: async () => session });
  const waiting = tabs.pick({});
  await new Promise((r) => setTimeout(r, 20));
  await tabs.cancelPick();
  const out = await waiting;

  assert.equal(out.cancelled, 'button');
  assert.deepEqual(handed, [8, 8, 8], 'every frame gets the same floor, one above the highest anywhere');
});

test('reselect looks in the frame it was picked in, identified by url', async () => {
  // Not by frame id: it does not survive a reload, and a reload is the ordinary
  // reason the mark is gone in the first place.
  const { targets, trees } = framedPage();
  const asked = [];
  const session = fakeSession(targets, {
    trees,
    evaluate: (id, expression, frameId) => {
      if (!expression.includes('data-aida-selector')) return { result: { value: {} } };
      asked.push(frameId);
      return {
        result: {
          value: frameId === 'if-pay'
            ? {
              found: true, how: 'fingerprint', index: 4,
              selector: '[data-aida-selector="4"]', url: 'https://pay.test/embed',
            }
            : { found: false },
        },
      };
    },
  });

  const out = await createBrowserTabs({}, { connect: async () => session }).reselect({
    id: 't1',
    picked: { index: 4, frame: { index: 3, url: 'https://pay.test/embed', name: 'pay', kind: 'oopif' } },
  });

  assert.deepEqual(asked, ['if-pay'], 'the frame it was picked in, first and only');
  assert.equal(out.found, true);
  assert.equal(out.frame.index, 3);
  assert.equal(out.url, 'https://shop.test/cart', 'the page, as the panel labels it');
});

test('a frame that is gone falls back to the fingerprint in every frame', async () => {
  const { targets, trees } = framedPage();
  const asked = [];
  const session = fakeSession(targets, {
    trees,
    evaluate: (id, expression, frameId) => {
      if (!expression.includes('data-aida-selector')) return { result: { value: {} } };
      asked.push(frameId);
      return {
        result: {
          value: frameId === 'f-same'
            ? { found: true, how: 'fingerprint', index: 4, selector: '[data-aida-selector="4"]' }
            : { found: false },
        },
      };
    },
  });

  const out = await createBrowserTabs({}, { connect: async () => session }).reselect({
    id: 't1',
    // A frame served from somewhere that is no longer on the page at all.
    picked: { index: 4, frame: { index: 3, url: 'https://gone.test/embed' } },
  });

  assert.ok(asked.includes('f-same'), 'it kept looking after the named frame was not there');
  assert.equal(out.found, true);
  assert.equal(out.frame.index, 1, 'and reports where it actually turned up');
});
