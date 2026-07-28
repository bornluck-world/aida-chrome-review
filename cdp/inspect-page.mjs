import { CdpSession, browserSocketUrl } from './cdp.mjs';
import { SITES } from '../extension/lib/sites/index.js';

/** Scratch: what does the page look like right now? */
const site = SITES[process.argv[2] ?? 'claude'];
const session = await CdpSession.connect(await browserSocketUrl());
const { targetInfos } = await session.send('Target.getTargets');
const target = targetInfos.find((t) => t.type === 'page' && new RegExp(site.urlPattern).test(t.url));
const { sessionId } = await session.send('Target.attachToTarget', {
  targetId: target.targetId,
  flatten: true,
});

const expression = `(() => {
  const sel = ${JSON.stringify(site.selectors)};
  const body = document.body.innerText || '';
  return JSON.stringify({
    url: location.href,
    composerText: (document.querySelector(sel.composer)?.innerText || '').slice(0, 60),
    counts: Object.fromEntries(Object.entries(sel).map(([k, q]) => {
      try { return [k, document.querySelectorAll(q).length]; } catch { return [k, 'bad selector']; }
    })),
    // Cast a wide net for whatever wraps a rendered reply.
    candidates: Object.fromEntries([
      '[data-testid="conversation-turn"]',
      '.font-claude-response',
      '.font-claude-message',
      '[data-is-streaming]',
      '.prose',
      '[class*="message"]',
      '[data-test-render-count]',
    ].map((q) => { try { return [q, document.querySelectorAll(q).length]; } catch { return [q, 'x']; } })),
    bodySample: body.slice(0, 260),
  }, null, 1);
})()`;

const r = await session.send('Runtime.evaluate', { expression, returnByValue: true }, sessionId);
console.log(r.exceptionDetails ? r.exceptionDetails.exception?.description : r.result.value);
session.close();
