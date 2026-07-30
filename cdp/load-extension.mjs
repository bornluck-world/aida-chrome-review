import { CdpSession, browserSocketUrl } from './cdp.mjs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Load — or reload — the AIDA extension into a CDP-controlled Chrome.
 *
 * `--load-extension` was removed from Chrome and is now silently ignored —
 * no error, the extension just never appears. `Extensions.loadUnpacked` is
 * the supported replacement.
 *
 * The path must use forward slashes; a Windows backslash path is rejected
 * with "File path cannot be resolved".
 *
 * **Called on every Chrome start, and that is deliberate.** `loadUnpacked`
 * against an already-loaded path is a genuine reload, not a no-op: verified by
 * marking the live service worker and watching both the marker and the
 * targetId change. Running it unconditionally is what keeps a warm profile
 * from carrying yesterday's code, and `Extensions.loadUnpacked` does not
 * survive a browser restart anyway, so the cold path needs it regardless.
 *
 * A reload that *fails* used to be reported as a shrug — "may already be
 * loaded, continuing" — which is the one outcome worth failing on: the
 * extension keeps running, just not the code on disk. Hence the
 * `chrome.runtime.reload()` fallback and the non-zero exit when neither works.
 */
const here = dirname(fileURLToPath(import.meta.url));
const extensionPath = resolve(process.argv[2] ?? join(here, '..', 'extension')).replace(/\\/g, '/');

const EXTENSION_NAME = 'AIDA';
const WORKER_WAIT_MS = 15_000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Extension service workers are invisible to /json/list; Target.getTargets sees them. */
async function extensionWorkers(session) {
  const { targetInfos } = await session.send('Target.getTargets');
  return targetInfos.filter(
    (t) => t.type === 'service_worker' && t.url.startsWith('chrome-extension://'),
  );
}

const idOf = (target) => target.url.slice('chrome-extension://'.length).split('/')[0];

async function evaluateInWorker(session, targetId, expression) {
  const { sessionId } = await session.send('Target.attachToTarget', { targetId, flatten: true });
  const result = await session.send(
    'Runtime.evaluate',
    { expression, returnByValue: true, awaitPromise: true },
    sessionId,
  );
  return result.result?.value;
}

/**
 * Find AIDA's worker by asking it its own name. Matching on `background.js`
 * alone would happily pick up any other unpacked extension in the profile.
 */
async function findAidaWorker(session) {
  for (const worker of await extensionWorkers(session)) {
    try {
      const name = await evaluateInWorker(session, worker.targetId, 'chrome.runtime.getManifest().name');
      if (name === EXTENSION_NAME) return worker;
    } catch {
      // A worker that dies mid-probe is not the one we are looking for.
    }
  }
  return null;
}

/**
 * Wait for the worker to come back after a reload. Without this the caller
 * races the restart: the launcher's own health check reported zero attached
 * browsers purely because it looked 2s in, before the bridge had reconnected.
 */
async function waitForWorker(session, id, notTargetId) {
  const deadline = Date.now() + WORKER_WAIT_MS;
  while (Date.now() < deadline) {
    const worker = (await extensionWorkers(session)).find(
      (t) => idOf(t) === id && t.targetId !== notTargetId,
    );
    if (worker) return worker;
    await sleep(250);
  }
  return null;
}

const session = await CdpSession.connect(await browserSocketUrl());
try {
  const existing = await findAidaWorker(session);
  const verb = existing ? 'reloaded' : 'loaded';

  let id = existing ? idOf(existing) : null;
  let reloaded = false;

  try {
    ({ id } = await session.send('Extensions.loadUnpacked', { path: extensionPath }));
    reloaded = true;
  } catch (err) {
    // Fall back to asking the extension to reload itself. Unpacked extensions
    // re-read from disk on reload, so this is equivalent for our purposes and
    // survives the Extensions domain being unavailable.
    if (!existing) {
      console.error(`failed to load extension: ${err.message}`);
      console.error(`  path tried: ${extensionPath}`);
      process.exitCode = 1;
    } else {
      console.error(`Extensions.loadUnpacked failed (${err.message}) - asking the extension to reload itself`);
      try {
        await evaluateInWorker(session, existing.targetId, 'chrome.runtime.reload()');
        reloaded = true;
      } catch {
        // Reloading tears down the worker mid-call, so a transport error here
        // is the expected outcome rather than a failure.
        reloaded = true;
      }
    }
  }

  if (reloaded && id) {
    const worker = await waitForWorker(session, id, existing?.targetId);
    console.log(`extension ${verb}: ${id}`);
    console.log(`  from    ${extensionPath}`);
    console.log(`  worker  ${worker ? 'running' : 'not started within ' + WORKER_WAIT_MS / 1000 + 's'}`);
    console.log(`  options chrome-extension://${id}/options/index.html`);
    if (!worker) {
      // Almost always Chrome's "Keep / Remove" review prompt, which blocks the
      // worker from starting at all and shows no symptom anywhere else.
      console.error('  the service worker did not start - check chrome://extensions for a pending review prompt');
      process.exitCode = 1;
    }
  }
} finally {
  session.close();
}
