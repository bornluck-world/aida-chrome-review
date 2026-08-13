/**
 * Does the AIDA extension actually load in headless Chrome?
 *
 * This is a gate, not a demo. Everything about running AIDA in the background
 * rests on one untested assumption: that `Extensions.loadUnpacked` works with
 * `--headless=new`. `--load-extension` is dead on Chrome 150+ (silently
 * ignored, see start-chrome-cdp.ps1), so if the CDP command does not work
 * headless either, then there is no way to get the extension into a hidden
 * browser and the whole approach has to change.
 *
 * Runs against a throwaway profile in the system temp directory, on its own
 * port, so it cannot disturb a running AIDA or touch a profile holding real
 * cookies. Signed out by design — this asks "does the machinery work", not
 * "can it chat".
 *
 * Usage:
 *   node cdp/verify-headless.mjs [--port 19299] [--keep] [--headed] [--ua]
 *                                [--profile <dir>]
 *
 *   --keep     leave the browser running afterwards, to poke at by hand
 *   --headed   run the same probe with a window, as a control
 *   --ua       present the headed UA string instead of HeadlessChrome
 *   --profile  use this profile directory instead of a throwaway one, to test
 *              against a browser that already holds a signed-in session
 */

import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CdpSession } from './cdp.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const extensionPath = resolve(join(here, '..', 'extension')).replace(/\\/g, '/');

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const value = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const PORT = Number(value('--port', 19299));
const HEADED = flag('--headed');
const KEEP = flag('--keep');
const SPOOF_UA = flag('--ua');
const PROFILE = value('--profile', null);

/**
 * The headed UA, for testing whether `HeadlessChrome` is the thing a site
 * objects to. Same machine, same profile, same account, same automation the
 * user already runs in the open — this only removes the word "Headless".
 */
const HEADED_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Safari/537.36';

const CHROME_PATHS = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`,
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const pass = (t) => console.log(`  PASS  ${t}`);
const fail = (t) => console.log(`  FAIL  ${t}`);
const note = (t) => console.log(`        ${t}`);

function chromeBinary() {
  const found = CHROME_PATHS.find((p) => existsSync(p));
  if (!found) throw new Error('Chrome not found in the standard install paths.');
  return found;
}

/** The flags the launcher will use for headless, kept in one place to compare. */
function headlessFlags() {
  return [
    '--headless=new',
    // Headless picks a small default viewport, and every site adapter was
    // written against the desktop composer. A narrow window is a different DOM.
    '--window-size=1280,900',
    // Measured on this project: a hidden tab gets 0 rAF frames in 3s and
    // setTimeout clamped to about one tick per second. The chat SPA still has
    // to process its own streamed reply, so it must not be throttled.
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
  ];
}

async function waitForCdp(port, ms = 20_000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (res.ok) return await res.json();
    } catch {
      /* not up yet */
    }
    await sleep(250);
  }
  return null;
}

async function workers(session) {
  const { targetInfos } = await session.send('Target.getTargets');
  return targetInfos.filter(
    (t) => t.type === 'service_worker' && t.url.startsWith('chrome-extension://'),
  );
}

async function evaluateIn(session, targetId, expression) {
  const { sessionId } = await session.send('Target.attachToTarget', { targetId, flatten: true });
  const res = await session.send(
    'Runtime.evaluate',
    { expression, returnByValue: true, awaitPromise: true },
    sessionId,
  );
  if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description ?? 'eval failed');
  return res.result?.value;
}

const profileDir = PROFILE ? resolve(PROFILE) : mkdtempSync(join(tmpdir(), 'aida-headless-probe-'));
const disposableProfile = !PROFILE;
let chrome;
let failures = 0;

console.log(`=== headless extension probe ===`);
console.log(`    mode ${HEADED ? 'HEADED (control)' : 'HEADLESS'}${SPOOF_UA ? ' +ua' : ''}  port ${PORT}`);
console.log(`    profile ${profileDir}${disposableProfile ? '' : '  (existing — will not be deleted)'}\n`);

try {
  const chromeArgs = [
    `--remote-debugging-port=${PORT}`,
    '--remote-debugging-address=127.0.0.1',
    `--user-data-dir=${profileDir}`,
    '--profile-directory=Default',
    '--no-first-run',
    '--no-default-browser-check',
    ...(HEADED ? [] : headlessFlags()),
    ...(SPOOF_UA ? [`--user-agent=${HEADED_UA}`] : []),
    'about:blank',
  ];

  chrome = spawn(chromeBinary(), chromeArgs, { detached: false, stdio: 'ignore' });

  const version = await waitForCdp(PORT);
  if (!version) {
    fail('Chrome never exposed CDP — it did not start');
    process.exit(1);
  }
  pass(`CDP is up: ${version.Browser}`);

  const session = await CdpSession.connect(version.webSocketDebuggerUrl);

  // ---- 1. the gate ------------------------------------------------------
  let extensionId = null;
  try {
    ({ id: extensionId } = await session.send('Extensions.loadUnpacked', { path: extensionPath }));
    pass(`Extensions.loadUnpacked accepted: ${extensionId}`);
  } catch (err) {
    fail(`Extensions.loadUnpacked rejected: ${err.message}`);
    note('This is the gate. Without it the extension cannot reach a hidden browser.');
    failures += 1;
  }

  // ---- 2. does the worker actually run? ---------------------------------
  // Loading and running are different things: Chrome's Keep/Remove review
  // prompt loads an extension whose worker never starts, and headless has no
  // way to show that prompt at all.
  let worker = null;
  if (extensionId) {
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline && !worker) {
      worker = (await workers(session)).find((t) => t.url.includes(extensionId)) ?? null;
      if (!worker) await sleep(250);
    }
    if (worker) pass('service worker started');
    else {
      fail('service worker never started within 20s');
      failures += 1;
    }
  }

  // ---- 3. can it answer? ------------------------------------------------
  if (worker) {
    try {
      // A worker target exists a moment before its extension APIs are bound,
      // so a single evaluate races the boot and reports `chrome.runtime` as
      // undefined. Retry rather than conclude.
      let manifest = null;
      const deadline = Date.now() + 15_000;
      let lastError = null;
      while (Date.now() < deadline && manifest !== 'AIDA') {
        try {
          manifest = await evaluateIn(session, worker.targetId, 'chrome.runtime?.getManifest?.().name ?? null');
        } catch (err) {
          lastError = err;
        }
        if (manifest !== 'AIDA') await sleep(400);
      }

      if (manifest === 'AIDA') pass('worker answers: chrome.runtime is live');
      else {
        fail(`worker never bound its extension APIs${lastError ? ` (${lastError.message})` : ''}`);
        failures += 1;
      }

      // The APIs the extension needs that a windowless browser might not have.
      const apis = await evaluateIn(
        session,
        worker.targetId,
        `JSON.stringify({
          power: typeof chrome.power?.requestKeepAwake,
          sidePanel: typeof chrome.sidePanel?.open,
          tabs: typeof chrome.tabs?.query,
          alarms: typeof chrome.alarms?.create,
          scripting: typeof chrome.scripting?.executeScript,
          storage: typeof chrome.storage?.local?.get,
          ua: navigator.userAgent,
        })`,
      );
      const api = JSON.parse(apis);
      for (const [name, kind] of Object.entries(api)) {
        if (name === 'ua') continue;
        if (kind === 'function') pass(`chrome.${name} present`);
        else {
          fail(`chrome.${name} MISSING (${kind})`);
          failures += 1;
        }
      }
      note(`UA: ${api.ua}`);
      if (!HEADED && !/Headless/i.test(api.ua)) {
        note('UA does not say Headless — sites will not be able to tell from it alone.');
      }
    } catch (err) {
      fail(`worker did not answer: ${err.message}`);
      failures += 1;
    }
  }

  // ---- 4. viewport, because the adapters assume a desktop composer ------
  try {
    const { targetId } = await session.send('Target.createTarget', { url: 'about:blank' });
    const size = await evaluateIn(
      session,
      targetId,
      'JSON.stringify({ w: innerWidth, h: innerHeight, dpr: devicePixelRatio, vis: document.visibilityState })',
    );
    const v = JSON.parse(size);
    if (v.w >= 1000) pass(`viewport ${v.w}x${v.h} (desktop layout)`);
    else {
      fail(`viewport ${v.w}x${v.h} — too narrow, sites may render the mobile composer`);
      failures += 1;
    }
    note(`visibilityState: ${v.vis}, dpr: ${v.dpr}`);
    await session.send('Target.closeTarget', { targetId });
  } catch (err) {
    fail(`could not measure the viewport: ${err.message}`);
    failures += 1;
  }

  // ---- 5. does a real chat site even load? ------------------------------
  // Signed out, so the composer is not expected. What matters is whether the
  // SPA renders at all rather than being turned away at the edge.
  try {
    const { targetId } = await session.send('Target.createTarget', { url: 'https://chatgpt.com/' });

    // Cloudflare's interstitial often clears itself after a few seconds, so
    // sample rather than take one reading and call it a verdict.
    let s = { title: '', chars: 0 };
    const deadline = Date.now() + 45_000;
    while (Date.now() < deadline) {
      await sleep(3000);
      s = JSON.parse(
        await evaluateIn(
          session,
          targetId,
          `JSON.stringify({ title: document.title, chars: document.body?.innerText?.length ?? 0 })`,
        ),
      );
      if (s.chars > 200 && !/just a moment/i.test(s.title)) break;
    }

    if (s.chars > 200 && !/just a moment/i.test(s.title)) {
      pass(`chatgpt.com rendered (${s.chars} chars, "${s.title}")`);
    } else {
      fail(`chatgpt.com did not get past "${s.title}" (${s.chars} chars)`);
      note('A challenge page. Run with --headed on the same fresh profile before');
      note('blaming headless — a cookieless profile can be challenged either way.');
      failures += 1;
    }
    await session.send('Target.closeTarget', { targetId });
  } catch (err) {
    fail(`chatgpt.com probe failed: ${err.message}`);
    failures += 1;
  }

  session.close();
} catch (err) {
  fail(err.message);
  failures += 1;
} finally {
  if (!KEEP) {
    chrome?.kill();
    await sleep(1200);
    // Never delete a profile handed in with --profile: that one holds real
    // logins, and this script is not the thing that should be able to lose them.
    if (disposableProfile) {
      try {
        rmSync(profileDir, { recursive: true, force: true });
      } catch {
        // A profile Chrome has not finished releasing is not worth failing over.
      }
    }
  } else {
    note(`left running on ${PORT}; profile ${profileDir}`);
  }
}

console.log(`\n=== ${failures === 0 ? 'ALL PASS' : `${failures} FAILED`} ===`);
process.exit(failures === 0 ? 0 : 1);
