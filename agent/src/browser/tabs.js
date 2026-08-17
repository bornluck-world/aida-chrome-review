import { CdpSession } from '../../../cdp/cdp.mjs';
import { log } from '../logger.js';

/**
 * Open tabs, and what is on them, read over CDP.
 *
 * The extension can already do this with `chrome.tabs` and
 * `chrome.scripting`, and did. What that route cannot do is read a page AIDA
 * has no host permission for: the manifest lists eight chat sites, and
 * `activeTab` covers the foreground tab on a click and nothing else. So the
 * multi-tab picker could *list* every tab and then fail to read most of them,
 * and extending it meant adding host permissions — one per site, or the
 * `<all_urls>` grant that would cover everything at once and is the broadest
 * thing an extension can hold.
 *
 * CDP needs no grant at all. Chrome is already started with a debug port for
 * Flow and the relay, and the port is loopback-only. It also answers a
 * question `chrome.tabs` cannot: **tabs in another browser instance**, since
 * an extension only ever sees its own.
 *
 * The cost, stated plainly: this only works while Chrome is running with a
 * debug port. A browser started without one has no tabs to offer here, and the
 * panel says so rather than silently attaching nothing.
 */

const DEFAULT_PORT = 19222;
const CONNECT_TIMEOUT_MS = 3_000;

/**
 * Pages only, and only pages a person would call a tab.
 *
 * A service worker is not a tab. Neither is a DevTools window. And — measured
 * the hard way — **neither is AIDA's own side panel**: it is a `page` target
 * like any other, and it has focus at the exact moment the Page button is
 * clicked, so "read the tab in front" read the panel and attached its own UI
 * text to the composer.
 *
 * `chrome://` goes too. Settings and the new-tab page carry nothing worth
 * attaching and cannot be evaluated in reliably, so listing them offers a
 * choice that fails.
 */
const SKIP = /^(devtools|chrome-extension|chrome|about|view-source):/i;
const isTab = (t) => t.type === 'page' && !SKIP.test(t.url ?? '');

async function connect(port) {
  const res = await fetch(`http://127.0.0.1:${port}/json/version`, {
    signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`CDP ${port} unavailable`);
  return CdpSession.connect((await res.json()).webSocketDebuggerUrl);
}

function fail(code, message) {
  return Object.assign(new Error(message), { code });
}

/**
 * Which tab the user is actually looking at.
 *
 * `Target.getTargets` has no "active" field — that was the first thing tried,
 * and `attached` means a debugger is attached, not that anyone is looking. So
 * each page is asked directly. `document.hasFocus()` is the frontmost window's
 * answer and `visibilityState` is per window, so a two-window browser has one
 * focused tab and several visible ones. Focused wins; visible is the fallback.
 *
 * One `Runtime.evaluate` per open tab, which is why this is called when the
 * answer is needed and never on a timer.
 */
async function activity(session, targets) {
  const out = new Map();
  await Promise.all(targets.map(async (t) => {
    try {
      const { sessionId } = await session.send('Target.attachToTarget', {
        targetId: t.targetId,
        flatten: true,
      });
      const { result } = await session.send('Runtime.evaluate', {
        expression: '({ visible: document.visibilityState === "visible", focused: document.hasFocus() })',
        returnByValue: true,
      }, sessionId);
      out.set(t.targetId, result.value ?? {});
      await session.send('Target.detachFromTarget', { sessionId });
    } catch {
      // A tab that will not answer is not an error: it may be a crashed
      // renderer or an error page, and it still belongs in the list.
      out.set(t.targetId, {});
    }
  }));
  return out;
}

/**
 * Read a page's text the same way the extension's own extractor does.
 *
 * Deliberately plain text and not the DOM: this is going into a prompt, and
 * markup is tokens spent on angle brackets. `innerText` follows what is
 * actually rendered, which is what a person means by "this page".
 */
const READ_PAGE = `(() => {
  const text = (document.body?.innerText ?? '').replace(/\\n{3,}/g, '\\n\\n').trim();
  return { title: document.title, url: location.href, text: text.slice(0, 40000), chars: text.length };
})()`;

export function createBrowserTabs(config, { connect: connectFn = connect } = {}) {
  const portFor = (port) => Number(port) || config.relay?.port || DEFAULT_PORT;

  async function withSession(port, fn) {
    const resolved = portFor(port);
    let session;
    try {
      session = await connectFn(resolved);
    } catch {
      throw fail(
        'browser_not_connected',
        `No Chrome with a debug port on ${resolved}. Start it with --remote-debugging-port, or use the launcher.`,
      );
    }
    try {
      return await fn(session, resolved);
    } finally {
      session.close();
    }
  }

  return {
    /** Every open tab, with the one in front marked. */
    async list({ port } = {}) {
      return withSession(port, async (session, resolved) => {
        const { targetInfos } = await session.send('Target.getTargets');
        const tabs = targetInfos.filter(isTab);
        const seen = await activity(session, tabs);
        return {
          port: resolved,
          tabs: tabs.map((t) => ({
            // The CDP target id, and it is shown in the UI on purpose: with
            // four ChatGPT tabs open, a title and a URL do not say which one
            // was read.
            id: t.targetId,
            title: t.title,
            url: t.url,
            focused: Boolean(seen.get(t.targetId)?.focused),
            visible: Boolean(seen.get(t.targetId)?.visible),
          })),
        };
      });
    },

    /**
     * The tab in front, or a named one.
     *
     * With no id this is "the page I am looking at", which is what the Page
     * button means. A named id is the Tabs picker, where the choice was
     * already made and must not be second-guessed by a focus check.
     */
    async read({ port, id = null, text = true } = {}) {
      return withSession(port, async (session, resolved) => {
        const { targetInfos } = await session.send('Target.getTargets');
        const tabs = targetInfos.filter(isTab);
        if (tabs.length === 0) throw fail('no_tab', `No open tabs on port ${resolved}.`);

        let target = id ? tabs.find((t) => t.targetId === id) : null;
        if (id && !target) throw fail('no_tab', `That tab is no longer open (${id}).`);

        if (!target) {
          const seen = await activity(session, tabs);
          target = tabs.find((t) => seen.get(t.targetId)?.focused)
            ?? tabs.find((t) => seen.get(t.targetId)?.visible)
            ?? tabs[0];
        }

        // Identity only. The panel attaches an id and a URL and lets the model
        // fetch the content itself if it wants it, so pulling up to 40,000
        // characters across the wire to throw them away would be pure waste —
        // and on a small local window, attaching them was worse than waste.
        if (!text) {
          return { port: resolved, id: target.targetId, title: target.title, url: target.url };
        }

        const { sessionId } = await session.send('Target.attachToTarget', {
          targetId: target.targetId,
          flatten: true,
        });
        const { result, exceptionDetails } = await session.send('Runtime.evaluate', {
          expression: READ_PAGE,
          returnByValue: true,
          awaitPromise: true,
        }, sessionId);
        await session.send('Target.detachFromTarget', { sessionId }).catch(() => {});

        if (exceptionDetails) {
          throw fail('page_unreadable', exceptionDetails.exception?.description ?? 'the page could not be read');
        }
        const page = result.value ?? {};
        log.info('tab_read', { port: resolved, id: target.targetId, chars: page.chars ?? 0 });
        return { port: resolved, id: target.targetId, ...page };
      });
    },
  };
}
