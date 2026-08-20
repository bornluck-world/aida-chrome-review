/**
 * Tell this browser its name, and whether it has a window.
 *
 * **The name** is what routes a request: the agent can have several extensions
 * connected at once and `bridge.call(..., { instance })` picks one by name.
 * Normally you set it in the options UI. A headless browser has no window to
 * show that UI in, so it would attach under the default `19222c` and quietly
 * replace whatever real browser already holds that name — a collision this
 * project has hit before, and one that presents as intermittent `tab_closed`
 * rather than as anything to do with naming.
 *
 * **The mode** is written here because nothing inside the browser can be
 * trusted to work it out. Headless needs a `--user-agent` override to get past
 * Cloudflare, and that override reaches the extension worker too, so the UA
 * reads as ordinary Chrome exactly when it matters. The launcher knows; the
 * page does not.
 *
 * Write it on *every* launch, headed included. Profiles are reused, so a single
 * headless run would otherwise leave the flag set and mislabel the browser
 * forever after.
 *
 * Driven from an extension *page* rather than the service worker, because the
 * worker cannot deliver `chrome.runtime.sendMessage` to its own listener — the
 * restart would set the value and never reconnect the stream. A page target
 * needs no window, so this works headless.
 *
 * Usage:
 *   node cdp/set-instance.mjs [name] [--headless|--headed] [--id <extensionId>]
 *   CHROME_PORT=19223 node cdp/set-instance.mjs 19223h --headless
 *
 * With no name, only the mode is written and the existing name is left alone.
 */

import { CdpSession, browserSocketUrl } from './cdp.mjs';

/** The manifest name, which is how AIDA's worker is told from a profile's others. */
const EXTENSION_NAME = 'AIDA';

const argv = process.argv.slice(2);
const HEADLESS = argv.includes('--headless');
const HEADED = argv.includes('--headed');
const idAt = argv.indexOf('--id');
const WANT_ID = idAt >= 0 ? argv[idAt + 1] : null;
const NAME = argv.find((a, i) => !a.startsWith('--') && argv[i - 1] !== '--id') ?? null;

if (!NAME && !HEADLESS && !HEADED) {
  console.error('usage: set-instance.mjs [name] [--headless|--headed] [--id <extensionId>]');
  process.exit(1);
}

/**
 * The CDP port this browser is listening on, written where the panel can read it.
 *
 * Nothing inside a browser can discover the port it is being debugged on, and
 * the panel needs it: Page, Tabs, Selector and Screenshot all reach the machine
 * through CDP, and without a port they fall back to the agent's default and read
 * whichever browser that happens to be. So the launcher — which knows the port
 * for certain — hands it over here.
 *
 * Not derived from the name. `19222c` does encode it today, and parsing it would
 * work right up until someone renames a browser on the Setup page, at which
 * point the panel would quietly drive the wrong one. A convention is a good
 * default and a bad source of truth.
 */
const PORT = Number(process.env.CHROME_PORT) || null;

// Only touch what was asked for: a launcher that names the browser but says
// nothing about the mode should not silently declare it headed.
const patch = {
  ...(NAME ? { instance: NAME } : {}),
  ...(HEADLESS || HEADED ? { headless: HEADLESS } : {}),
  ...(PORT ? { debugPort: PORT } : {}),
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const session = await CdpSession.connect(await browserSocketUrl());
let pageTargetId = null;

try {
  const { targetInfos } = await session.send('Target.getTargets');
  const workers = targetInfos.filter(
    (t) =>
      t.type === 'service_worker' &&
      t.url.startsWith('chrome-extension://') &&
      (!WANT_ID || t.url.includes(WANT_ID)),
  );
  if (!workers.length) throw new Error('no extension service worker found - load the extension first');

  /**
   * Ask each worker its own name, exactly as `load-extension.mjs` does.
   *
   * Taking the first `chrome-extension://` service worker is only correct in a
   * profile that holds one extension, and the second browser's profile does
   * not: React DevTools, Docs Offline and three others ride along in a seeded
   * copy. `Target.getTargets` returned React DevTools first, so the name was
   * written to a page that has an `options/index.html` of its own and none of
   * AIDA's storage — 30s of polling, then a failure naming a "Keep/Remove"
   * review prompt that was never there.
   *
   * That is what made this look like a 19223-only fault: browser A's profile
   * carried one component extension with no options page, browser B's carried
   * five real ones.
   */
  const named = async (worker) => {
    try {
      const { sessionId } = await session.send('Target.attachToTarget', {
        targetId: worker.targetId,
        flatten: true,
      });
      const probe = await session.send(
        'Runtime.evaluate',
        { expression: 'chrome.runtime.getManifest().name', returnByValue: true },
        sessionId,
      );
      return probe.result?.value ?? null;
    } catch {
      // A worker that dies mid-probe is not the one we are looking for.
      return null;
    }
  };

  let worker = null;
  for (const candidate of workers) {
    if ((await named(candidate)) === EXTENSION_NAME) { worker = candidate; break; }
  }
  // An explicit `--id` is the caller stating which one it means, so honour it
  // even if the manifest probe could not answer — the id came from
  // `Extensions.loadUnpacked` and is better evidence than a race with boot.
  if (!worker && WANT_ID) worker = workers[0];
  if (!worker) {
    throw new Error(
      `no ${EXTENSION_NAME} service worker among ${workers.length} extension worker(s) - load the extension first`,
    );
  }

  const extensionId = worker.url.slice('chrome-extension://'.length).split('/')[0];

  /**
   * Host the write on an options page, and be willing to throw one away.
   *
   * Measured on a cold-started Chrome: a page created in the same second as
   * `Extensions.loadUnpacked` reports `document.readyState === "complete"` at
   * the right URL and never gets `chrome.storage.local` — not within 30s, not
   * ever. A page created a moment later gets it on the first probe. So the
   * page is what is wrong, not the wait, and polling one harder was never
   * going to fix it.
   *
   * Hence attempts: poll briefly, then discard the target and open another.
   */
  const budget = Number(argv[argv.indexOf('--timeout') + 1]) || 30_000;
  const deadline = Date.now() + budget;
  const PER_ATTEMPT = 6_000;

  const openOptions = async () => {
    const { targetId } = await session.send('Target.createTarget', {
      url: `chrome-extension://${extensionId}/options/index.html`,
    });
    return targetId;
  };

  const bound = async (targetId) => {
    // Re-attach on every probe. Evaluating against the about:blank context
    // pins the session to it, so a loop that reuses one session keeps asking
    // the page that has already been navigated away from and never sees the
    // extension APIs arrive. That failure looks exactly like a broken
    // extension.
    const { sessionId } = await session.send('Target.attachToTarget', {
      targetId,
      flatten: true,
    });
    const probe = await session
      .send(
        'Runtime.evaluate',
        { expression: 'typeof chrome !== "undefined" && !!chrome.storage?.local', returnByValue: true },
        sessionId,
      )
      .catch(() => null);
    return probe?.result?.value === true ? sessionId : null;
  };

  let sessionId = null;
  let attempts = 0;
  let lastUrl = null;

  while (Date.now() < deadline && !sessionId) {
    attempts += 1;
    pageTargetId = await openOptions();
    const until = Math.min(Date.now() + PER_ATTEMPT, deadline);

    while (Date.now() < until) {
      await sleep(400);
      const { targetInfos } = await session.send('Target.getTargets');
      const page = targetInfos.find((t) => t.targetId === pageTargetId);
      if (!page) break; // vanished — open another
      lastUrl = page.url;
      if (!page.url.startsWith('chrome-extension://')) continue;
      sessionId = await bound(pageTargetId);
      if (sessionId) break;
    }

    if (!sessionId) {
      await session.send('Target.closeTarget', { targetId: pageTargetId }).catch(() => {});
      pageTargetId = null;
    }
  }

  if (!sessionId) {
    throw new Error(
      `the options page never bound chrome.storage — ${attempts} attempt(s) over `
      + `${Math.round(budget / 1000)}s, last URL ${lastUrl ?? 'unknown'}. `
      + 'Check chrome://extensions for a pending "Keep/Remove" review prompt.',
    );
  }

  const { result, exceptionDetails } = await session.send(
    'Runtime.evaluate',
    {
      expression: `(async () => {
        await chrome.storage.local.set(${JSON.stringify(patch)});
        // Both values are sent when the bridge stream opens, so a change only
        // takes effect on a fresh one. The keepalive alarm will not force it:
        // startBridge() no-ops while a stream is already running.
        const reply = await chrome.runtime.sendMessage({ type: 'aida/restartBridge', payload: {} });
        const stored = await chrome.storage.local.get(['instance', 'headless', 'debugPort']);
        return JSON.stringify({
          // A missing value here is not "unset in the extension": the default
          // lives in getSettings(), not in storage, so a browser that has
          // never been renamed stores nothing and still has a working name.
          // (No backticks in this string — it is inside a template literal.)
          instance: stored.instance ?? null,
          headless: Boolean(stored.headless),
          debugPort: stored.debugPort ?? null,
          restarted: reply?.ok !== false,
        });
      })()`,
      returnByValue: true,
      awaitPromise: true,
    },
    sessionId,
  );

  if (exceptionDetails) {
    throw new Error(exceptionDetails.exception?.description ?? 'could not set the instance name');
  }

  const outcome = JSON.parse(result.value);
  if (NAME && outcome.instance !== NAME) {
    throw new Error(`storage still says "${outcome.instance}" after the write`);
  }
  if ((HEADLESS || HEADED) && outcome.headless !== HEADLESS) {
    throw new Error(`storage still says headless=${outcome.headless} after the write`);
  }

  console.log(`instance: ${outcome.instance ?? 'unset (the extension default applies)'} (${extensionId})`);
  console.log(`  mode    ${outcome.headless ? 'headless' : 'headed'}`);
  console.log(`  cdp     ${outcome.debugPort ?? 'unset - the panel will fall back to the agent default'}`);
  console.log(`  bridge  ${outcome.restarted ? 'restarted' : 'restart not confirmed - it will reconnect on the next alarm'}`);
} catch (err) {
  console.error(`could not set the instance name: ${err.message}`);
  process.exitCode = 1;
} finally {
  // Leave no stray target behind. A page nobody can see is still a target the
  // relay's tab search has to walk past.
  if (pageTargetId) {
    await session.send('Target.closeTarget', { targetId: pageTargetId }).catch(() => {});
  }
  session.close();
}
