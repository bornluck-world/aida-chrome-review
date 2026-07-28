import { CdpSession, browserSocketUrl } from './cdp.mjs';
import { SITES } from '../extension/lib/sites/index.js';

/**
 * Check each site adapter's selectors against the live DOM.
 *
 * Imports SITES from the extension itself, so this verifies the selectors
 * that actually ship — not a copy that can drift out of step.
 *
 * Runs over CDP rather than through the extension, so it needs no host
 * permission: the point is to test the *selectors*, not the permission path.
 *
 * Usage: node cdp/verify-selectors.mjs [siteId ...]
 */

const wanted = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(SITES);
const session = await CdpSession.connect(await browserSocketUrl());

/** Attach to a tab on this site, opening one if needed. */
async function tabFor(site) {
  const { targetInfos } = await session.send('Target.getTargets');
  let target = targetInfos.find((t) => t.type === 'page' && new RegExp(site.urlPattern).test(t.url));

  if (!target) {
    const { targetId } = await session.send('Target.createTarget', { url: site.newChatUrl });
    // These are heavy SPAs — the composer mounts well after load fires.
    await new Promise((r) => setTimeout(r, 9000));
    const refreshed = await session.send('Target.getTargets');
    target = refreshed.targetInfos.find((t) => t.targetId === targetId);
  }
  return target;
}

const results = [];

for (const id of wanted) {
  const site = SITES[id];
  if (!site) {
    console.log(`unknown site "${id}"`);
    continue;
  }

  const target = await tabFor(site);
  if (!target) {
    results.push({ id, ok: false, note: 'could not open a tab' });
    continue;
  }

  const { sessionId } = await session.send('Target.attachToTarget', {
    targetId: target.targetId,
    flatten: true,
  });

  // Report every selector separately — "the adapter is broken" is not
  // actionable, "the send selector matches nothing" is.
  //
  // The send control is typically absent until the composer has text
  // (verified on ChatGPT), so type a probe string first — exactly what
  // pageSubmit does — then undo it. Checking an empty composer reports a
  // false failure.
  const expression = `(async () => {
    const sel = ${JSON.stringify(site.selectors)};
    const out = { url: location.href, title: document.title };

    const composer = document.querySelector(sel.composer);
    let typed = false;
    if (composer) {
      composer.focus();
      if (composer.tagName === 'TEXTAREA' || composer.tagName === 'INPUT') {
        const proto = composer.tagName === 'TEXTAREA'
          ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(composer, 'aida probe');
        composer.dispatchEvent(new Event('input', { bubbles: true }));
      } else {
        document.execCommand('insertText', false, 'aida probe');
      }
      await new Promise((r) => setTimeout(r, 700));
      typed = (composer.value ?? composer.innerText ?? '').includes('aida probe');
    }
    out.injectionWorks = typed;

    for (const [name, q] of Object.entries(sel)) {
      let n = 0, tag = null;
      try {
        const found = document.querySelectorAll(q);
        n = found.length;
        tag = found[0] ? found[0].tagName.toLowerCase() + (found[0].isContentEditable ? '[contenteditable]' : '') : null;
      } catch (e) { tag = 'INVALID SELECTOR: ' + e.message; }
      out[name] = { count: n, tag };
    }

    // Leave the page as we found it.
    if (composer && typed) {
      if (composer.tagName === 'TEXTAREA' || composer.tagName === 'INPUT') {
        const proto = composer.tagName === 'TEXTAREA'
          ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(composer, '');
        composer.dispatchEvent(new Event('input', { bubbles: true }));
      } else {
        composer.focus();
        document.execCommand('selectAll', false, null);
        document.execCommand('delete', false, null);
      }
    }

    out.signedOut = /log ?in|sign ?in/i.test(document.body?.innerText?.slice(0, 900) ?? '');
    return JSON.stringify(out);
  })()`;

  const r = await session.send(
    'Runtime.evaluate',
    { expression, returnByValue: true, awaitPromise: true },
    sessionId,
  );
  if (r.exceptionDetails) {
    results.push({ id, ok: false, note: r.exceptionDetails.exception?.description ?? 'eval failed' });
    continue;
  }

  const data = JSON.parse(r.result.value);
  results.push({ id, label: site.label, data });
}

session.close();

/* ---------- report ---------- */

for (const entry of results) {
  console.log(`\n=== ${entry.label ?? entry.id} ===`);
  if (!entry.data) {
    console.log(`  ${entry.note}`);
    continue;
  }
  const d = entry.data;
  console.log(`  url    ${d.url.slice(0, 76)}`);
  console.log(`  inject ${d.injectionWorks ? 'OK — text reached the composer' : 'FAILED — composer did not accept text'}`);
  if (d.signedOut) console.log('  NOTE   signed out — stop/message cannot be checked without a conversation');

  for (const key of ['composer', 'send', 'stop', 'message']) {
    const v = d[key];
    // `stop` only exists mid-generation and `message` only with a
    // conversation on screen, so neither is a failure when idle.
    const conditional = key === 'stop' || (key === 'message' && d.signedOut);
    const mark = v.count > 0 ? 'OK  ' : conditional ? 'n/a ' : 'MISS';
    console.log(`  ${mark} ${key.padEnd(9)} ${String(v.count).padStart(3)}  ${v.tag ?? ''}`);
  }
}
