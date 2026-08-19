/**
 * Minimal Chrome DevTools Protocol client.
 *
 * Node 22+ ships a global WebSocket, so this needs no dependency. Deliberately
 * small: enough to enumerate targets, attach to a page, and evaluate — which
 * is all the verification and selector-probing work requires.
 *
 * Usage:
 *   node cdp/cdp.mjs targets
 *   node cdp/cdp.mjs eval <url-substring> "<expression>"
 */

/**
 * Which browser to talk to.
 *
 * Mutable, because there is more than one: 19222 is the primary instance and
 * 19223 the second, and a caller has to be able to say which without setting
 * an environment variable around the command. `CHROME_PORT` still works and
 * still wins as the ambient default; `--port` overrides it per invocation.
 */
let port = Number(process.env.CHROME_PORT ?? 19222);

export function setPort(next) {
  const parsed = Number(next);
  if (!Number.isInteger(parsed) || parsed <= 0) throw new Error(`bad port: ${next}`);
  port = parsed;
}

export function currentPort() {
  return port;
}

const base = () => `http://127.0.0.1:${port}`;

export async function browserSocketUrl() {
  let res;
  try {
    res = await fetch(`${base()}/json/version`);
  } catch {
    throw new Error(`CDP not reachable on ${base()} — is that browser running?`);
  }
  if (!res.ok) throw new Error(`CDP not reachable on ${base()}`);
  return (await res.json()).webSocketDebuggerUrl;
}

/** One request/response session against a CDP endpoint. */
export class CdpSession {
  #ws;
  #id = 0;
  #pending = new Map();
  #handlers = new Map();

  static async connect(url) {
    const session = new CdpSession();
    session.#ws = new WebSocket(url);
    await new Promise((resolve, reject) => {
      session.#ws.addEventListener('open', resolve, { once: true });
      session.#ws.addEventListener('error', () => reject(new Error(`cannot connect to ${url}`)), { once: true });
    });
    session.#ws.addEventListener('message', (event) => session.#onMessage(event.data));
    return session;
  }

  #onMessage(raw) {
    const msg = JSON.parse(raw);
    if (msg.id && this.#pending.has(msg.id)) {
      const { resolve, reject } = this.#pending.get(msg.id);
      this.#pending.delete(msg.id);
      if (msg.error) reject(new Error(`${msg.error.message} (${msg.error.code})`));
      else resolve(msg.result);
      return;
    }
    this.#handlers.get(msg.method)?.forEach((fn) => fn(msg.params));
  }

  on(method, fn) {
    if (!this.#handlers.has(method)) this.#handlers.set(method, []);
    this.#handlers.get(method).push(fn);
  }

  /**
   * @param {string} method
   * @param {object} [params]
   * @param {string} [sessionId]
   * @param {{ timeoutMs?: number }} [options] a longer wait, for a call that
   *   is waiting on a *person*: an injected overlay that resolves when the user
   *   clicks or drags takes as long as the user takes. Twenty seconds is right
   *   for a call the browser answers on its own and wrong for one it does not,
   *   and the mismatch is invisible until somebody hesitates — the element
   *   picker documented forty-five seconds of patience and had twenty.
   */
  send(method, params = {}, sessionId, { timeoutMs = 20_000 } = {}) {
    const id = ++this.#id;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      this.#ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      setTimeout(() => {
        if (this.#pending.delete(id)) reject(new Error(`${method} timed out`));
      }, timeoutMs).unref?.();
    });
  }

  close() {
    this.#ws.close();
  }
}

/**
 * Target.getTargets sees every target type — including extension service
 * workers, which /json/list omits.
 */
export async function allTargets() {
  const session = await CdpSession.connect(await browserSocketUrl());
  try {
    const { targetInfos } = await session.send('Target.getTargets');
    return targetInfos;
  } finally {
    session.close();
  }
}

/**
 * Which page is frontmost, and which has the keyboard.
 *
 * `Target.getTargets` does not say. Its fields are `targetId, type, title,
 * url, attached, canAccessOpener, browserContextId` — and `attached` is about
 * debugger sessions, not about the user's tab; it reads `false` for the tab
 * you are looking at.
 *
 * So it is asked of the page instead. Measured across seven pages: exactly one
 * per browser window reports `visibilityState === "visible"`, and the rest
 * `hidden`. Two things follow, and both matter:
 *
 *   - **Visible means frontmost in its own window, not globally.** Two windows
 *     give two visible pages and both are right, so the result is grouped by
 *     `Browser.getWindowForTarget`.
 *   - **The side panel is a page too**, is visible, has no window id, and was
 *     the thing holding focus while the active tab reported `hasFocus() ===
 *     false`. Focus and frontmost are different questions.
 *
 * This costs one attach and one `Runtime.evaluate` per page — script execution
 * in every open tab merely to ask. Call it when the answer is needed, not on a
 * timer.
 */
export async function pageActivity(session, pages) {
  const activity = new Map();

  for (const target of pages) {
    let state = { visible: false, focused: false, windowId: null };
    let sessionId = null;
    try {
      ({ sessionId } = await session.send('Target.attachToTarget', {
        targetId: target.targetId,
        flatten: true,
      }));
      const { result } = await session.send(
        'Runtime.evaluate',
        {
          expression: '({ visible: document.visibilityState === "visible", focused: document.hasFocus() })',
          returnByValue: true,
        },
        sessionId,
      );
      state = { ...state, ...(result.value ?? {}) };
      try {
        const win = await session.send('Browser.getWindowForTarget', { targetId: target.targetId });
        state.windowId = win.windowId ?? null;
      } catch {
        // A side panel or a devtools page has no browser window. Leaving this
        // null is what keeps it out of the per-window "active tab" answer.
      }
    } catch {
      // A target that cannot be attached or evaluated is reported as neither
      // visible nor focused rather than failing the whole listing.
    } finally {
      if (sessionId) await session.send('Target.detachFromTarget', { sessionId }).catch(() => {});
    }
    activity.set(target.targetId, state);
  }

  return activity;
}

/** Every page, with its activity — one connection, one probe. */
export async function pagesWithActivity() {
  const session = await CdpSession.connect(await browserSocketUrl());
  try {
    const { targetInfos } = await session.send('Target.getTargets');
    const pages = targetInfos.filter((t) => t.type === 'page');
    const activity = await pageActivity(session, pages);
    return pages.map((t) => ({ ...t, ...activity.get(t.targetId) }));
  } finally {
    session.close();
  }
}

/** Attach to a page target and evaluate an expression in it. */
export async function evaluateIn(match, expression) {
  const session = await CdpSession.connect(await browserSocketUrl());
  try {
    const { targetInfos } = await session.send('Target.getTargets');
    const matches = targetInfos.filter(
      (t) => t.type === 'page' && (t.url.includes(match) || t.title?.includes(match)),
    );
    if (matches.length === 0) {
      throw new Error(`no page target matching "${match}" (open one first)`);
    }

    // With one match there is nothing to choose and no reason to pay for a
    // probe. With several, "first in the list" was a coin flip — four ChatGPT
    // tabs matching "chatgpt.com" is the ordinary case — so prefer the one the
    // user is actually looking at.
    let target = matches[0];
    if (matches.length > 1) {
      const activity = await pageActivity(session, matches);
      target = matches.find((t) => activity.get(t.targetId)?.focused)
        ?? matches.find((t) => activity.get(t.targetId)?.visible)
        ?? matches[0];
    }

    const { sessionId } = await session.send('Target.attachToTarget', {
      targetId: target.targetId,
      flatten: true,
    });
    const result = await session.send(
      'Runtime.evaluate',
      {
        expression,
        returnByValue: true,
        awaitPromise: true,
        // Chrome gates a handful of extension APIs on a user gesture, and
        // `chrome.sidePanel.open()` is one of them. Reloading the extension
        // closes the side panel, and without this there is no way to put it
        // back from a script — the only route is a human clicking the icon,
        // which makes every reload a manual step in the middle of automated
        // verification. `Runtime.evaluate` can supply the gesture; it costs
        // nothing for the ordinary read-only evaluation.
        userGesture: true,
      },
      sessionId,
    );
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description ?? 'evaluation failed');
    }
    return result.result.value;
  } finally {
    session.close();
  }
}

/* ---------- CLI ---------- */

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('cdp.mjs')) {
  const argv = process.argv.slice(2);
  // Pulled out wherever it appears, so `--port` can follow the expression
  // without being mistaken for part of it.
  const at = argv.findIndex((a) => a === '--port');
  if (at !== -1) {
    setPort(argv[at + 1]);
    argv.splice(at, 2);
  }
  const [command, ...rest] = argv;

  if (command === 'targets') {
    const targets = await allTargets();
    // Only pages can be probed, and only when asked: `targets --active` keeps
    // the plain listing free of script execution in every open tab.
    const wanted = rest.includes('--active');
    const activity = wanted ? await pagesWithActivity() : [];
    const byId = new Map(activity.map((p) => [p.targetId, p]));

    console.log(`${targets.length} targets${wanted ? '   (* frontmost in its window, > has focus)' : ''}\n`);
    for (const t of targets) {
      const state = byId.get(t.targetId);
      const mark = wanted
        ? `${state?.visible ? '*' : ' '}${state?.focused ? '>' : ' '} `
        : '';
      console.log(`  ${mark}${t.type.padEnd(16)} ${(t.title || '').slice(0, 34).padEnd(36)} ${(t.url || '').slice(0, 70)}`);
    }
  } else if (command === 'active') {
    // One line per browser window. A page with no window id — the side panel,
    // devtools — is not a tab and is left out, however visible it is.
    const pages = await pagesWithActivity();
    const front = pages.filter((p) => p.visible && p.windowId !== null);
    if (front.length === 0) {
      console.log('no active tab found (is a browser window open?)');
    }
    for (const p of front) {
      console.log(`window ${p.windowId}${p.focused ? ' (focused)' : ''}\n  ${p.title}\n  ${p.url}\n`);
    }
  } else if (command === 'eval') {
    console.log(JSON.stringify(await evaluateIn(rest[0], rest.slice(1).join(' ')), null, 2));
  } else {
    console.log([
      'usage:',
      '  cdp.mjs targets [--active]           list targets, optionally marking the frontmost',
      '  cdp.mjs active                       the active tab of each browser window',
      '  cdp.mjs eval <url-substring> "<js>"  evaluate in a page (prefers the active match)',
    ].join('\n'));
  }
}
