import { CdpSession, browserSocketUrl } from './cdp.mjs';
import { SITES, pageSubmit, pagePoll } from '../extension/lib/sites/index.js';

/**
 * Drive one real turn against a live chat UI, using the **shipped** page
 * functions — they are serialized and injected verbatim, so this verifies the
 * code that actually runs, not a reimplementation of it.
 *
 * This is the only way to exercise the `stop` and `message` selectors: stop
 * exists only mid-generation, message only once a reply renders.
 *
 * Sends one short message to the signed-in account. Usage:
 *   node cdp/verify-turn.mjs claude ["prompt"]
 *   $env:AIDA_TRUSTED_INPUT=1; node cdp/verify-turn.mjs kimi ["prompt"]
 */

const siteId = process.argv[2] ?? 'claude';
const prompt = process.argv[3] ?? 'Reply with exactly: AIDA selector check OK';
const trustedInput = process.env.AIDA_TRUSTED_INPUT === '1';
const site = SITES[siteId];
if (!site) {
  console.log(`unknown site "${siteId}"`);
  process.exit(1);
}

const session = await CdpSession.connect(await browserSocketUrl());
const { targetInfos } = await session.send('Target.getTargets');
const target = targetInfos.find((t) => t.type === 'page' && new RegExp(site.urlPattern).test(t.url));
if (!target) {
  console.log(`no ${site.label} tab open`);
  process.exit(1);
}

const { sessionId } = await session.send('Target.attachToTarget', {
  targetId: target.targetId,
  flatten: true,
});

const evaluate = async (expression) => {
  const r = await session.send(
    'Runtime.evaluate',
    { expression, returnByValue: true, awaitPromise: true },
    sessionId,
  );
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? 'eval failed');
  return r.result.value;
};

const sel = JSON.stringify(site.selectors);

console.log(`site    ${site.label}`);
console.log(`prompt  ${prompt}\n`);

// 1. Submit, using the shipped pageSubmit. The optional trusted-input mode is
// diagnostic only: it distinguishes a site rejecting synthetic DOM events
// from a selector or account-state failure.
let submitted;
if (trustedInput) {
  submitted = await evaluate(`(() => {
    const sel = ${sel};
    const composer = document.querySelector(sel.composer);
    if (!composer) return { ok: false, error: 'composer_not_found' };
    const messages = document.querySelectorAll(sel.message);
    const latest = messages[messages.length - 1] ?? null;
    const text = latest
      ? (sel.text
          ? [...latest.querySelectorAll(sel.text)].map((part) => (part.innerText ?? '').trim()).filter(Boolean).join('\\n\\n')
          : (latest.innerText ?? '').trim())
      : '';
    composer.focus();
    return { ok: true, before: { count: messages.length, text } };
  })()`);
  if (submitted?.ok) {
    await session.send('Input.insertText', { text: prompt }, sessionId);
    await session.send(
      'Input.dispatchKeyEvent',
      { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 },
      sessionId,
    );
    await session.send(
      'Input.dispatchKeyEvent',
      { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 },
      sessionId,
    );
  }
} else {
  submitted = await evaluate(`(${pageSubmit.toString()})(${sel}, ${JSON.stringify(prompt)})`);
}
console.log('submit  ', JSON.stringify(submitted));
if (!submitted?.ok) {
  console.log('\npageSubmit failed — stopping here.');
  session.close();
  process.exit(1);
}

// 2. Poll with the shipped pagePoll, recording whether `stop` is ever seen.
const before = submitted.before;
let sawGenerating = false;
let settledText = '';
const deadline = Date.now() + 90_000;

while (Date.now() < deadline) {
  await new Promise((r) => setTimeout(r, 700));
  const state = await evaluate(
    `(${pagePoll.toString()})(${sel}, ${JSON.stringify(before)})`,
  );

  if (state.generating) {
    sawGenerating = true;
    process.stdout.write(`\r  generating… ${state.text.length} chars`);
    continue;
  }
  if (state.started && state.text) {
    // Same settle rule the relay uses: not generating and text has stopped moving.
    if (state.text === settledText) break;
    settledText = state.text;
  }
}
process.stdout.write('\n');

console.log(`\nstop selector    ${sawGenerating ? 'OK   — observed mid-generation' : 'NOT SEEN — selector likely wrong'}`);
console.log(`message selector ${settledText ? 'OK   — reply captured' : 'MISS — no reply text found'}`);
if (settledText) {
  console.log(`\nreply (${settledText.length} chars):`);
  console.log(`  ${settledText.slice(0, 200).replace(/\n/g, '\n  ')}`);
}

session.close();
