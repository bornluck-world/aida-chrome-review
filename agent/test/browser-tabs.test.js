import test from 'node:test';
import assert from 'node:assert/strict';

import { createBrowserTabs, SCRIPTS } from '../src/browser/tabs.js';

/**
 * A CDP session that answers from a script.
 *
 * Kept deliberately literal about the protocol — `Target.getTargets` returns
 * `targetInfos`, an attach returns a `sessionId`, and an evaluation is scoped
 * to it — because every one of those shapes has been got wrong at least once
 * against the real thing.
 */
function fakeSession(targets, { evaluate } = {}) {
  const detached = [];
  return {
    detached,
    close() { this.closed = true; },
    async send(method, params, sessionId) {
      if (method === 'Target.getTargets') return { targetInfos: targets };
      if (method === 'Target.attachToTarget') return { sessionId: `s-${params.targetId}` };
      if (method === 'Target.detachFromTarget') {
        detached.push(sessionId ?? params.sessionId);
        return {};
      }
      if (method === 'Runtime.evaluate') {
        const id = String(sessionId).replace(/^s-/, '');
        return evaluate ? evaluate(id, params.expression) : { result: { value: {} } };
      }
      throw new Error(`unexpected ${method}`);
    },
  };
}

const page = (id, url, title = id) => ({ targetId: id, type: 'page', url, title });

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
    evaluate: (id, expression) => (expression.includes('data-aida-selector')
      ? { result: { value: { url: 'https://example.com/a', title: 'A', cancelled: 'escape' } } }
      : { result: { value: { visible: true, focused: true } } }),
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
        if (!expression.includes('data-aida-selector')) {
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
  // file, so what is tested is what is sent.
  const shot = SCRIPTS.DRAG_RECT;
  const pick = SCRIPTS.PICK_ELEMENT;
  for (const script of [shot, pick]) {
    assert.equal(typeof script, 'string');
    assert.ok(!script.includes('${'), 'nothing was left uninterpolated');
    build(script);
  }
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
});
