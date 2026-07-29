import { CdpSession, browserSocketUrl } from './cdp.mjs';

/**
 * Try to grant a site's optional host permission by clicking Grant on the
 * options page with a real input event.
 *
 * `chrome.permissions.request` requires user activation, which only a
 * dispatched Input event provides — a Runtime.evaluate click does not count.
 * Chrome may still raise a native confirmation bubble, which CDP cannot
 * reach; if so this reports that and a human has to click.
 *
 * Usage: node cdp/grant-site.mjs <siteId> [extensionId]
 */
const siteId = process.argv[2] ?? 'chatgpt';

const session = await CdpSession.connect(await browserSocketUrl());
const { targetInfos } = await session.send('Target.getTargets');

const extTarget =
  targetInfos.find((t) => t.type === 'page' && t.url.includes('/options/index.html')) ??
  targetInfos.find((t) => t.type === 'service_worker' && t.url.startsWith('chrome-extension://'));

if (!extTarget) {
  console.log('no AIDA options page open — open chrome-extension://<id>/options/index.html first');
  process.exit(1);
}

const extId = new URL(extTarget.url).host;
let pageId = targetInfos.find((t) => t.type === 'page' && t.url.includes('/options/index.html'))?.targetId;

if (!pageId) {
  ({ targetId: pageId } = await session.send('Target.createTarget', {
    url: `chrome-extension://${extId}/options/index.html`,
  }));
  await new Promise((r) => setTimeout(r, 2500));
}

const { sessionId } = await session.send('Target.attachToTarget', { targetId: pageId, flatten: true });
const ev = async (expression) =>
  (await session.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId))
    .result.value;

// Find the Grant button's centre for this site.
const box = await ev(`(() => {
  const rows = [...document.querySelectorAll('#site-rows > div')];
  const row = rows.find((r) => r.textContent.toLowerCase().includes(${JSON.stringify(siteId)}));
  if (!row) return null;
  const btn = row.querySelector('button');
  if (!btn || btn.textContent.trim() !== 'Grant') return { already: btn?.textContent?.trim() };
  const r = btn.getBoundingClientRect();
  return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
})()`);

if (!box) {
  console.log(`no row for "${siteId}" on the options page`);
  process.exit(1);
}
if (box.already) {
  console.log(`already granted (button reads "${box.already}")`);
  process.exit(0);
}

await session.send('Target.activateTarget', { targetId: pageId });
for (const type of ['mousePressed', 'mouseReleased']) {
  await session.send(
    'Input.dispatchMouseEvent',
    { type, x: box.x, y: box.y, button: 'left', clickCount: 1 },
    sessionId,
  );
}

await new Promise((r) => setTimeout(r, 3000));
// Ask the adapter which origin this site needs. This used to be a ternary
// chain that fell through to DeepSeek's origin for any unrecognised id, so a
// new site reported "granted" while checking a *different* site's permission.
const { SITES } = await import('../extension/lib/sites/index.js');
const origin = SITES[siteId]?.permission;
if (!origin) {
  console.log(`unknown site "${siteId}" — known: ${Object.keys(SITES).join(', ')}`);
  process.exit(1);
}

const state = await ev(`(async () => {
  const granted = await chrome.permissions.contains({ origins: [${JSON.stringify(origin)}] });
  return JSON.stringify({ granted, msg: document.getElementById('site-msg')?.textContent ?? '' });
})()`);

console.log(state);
session.close();
