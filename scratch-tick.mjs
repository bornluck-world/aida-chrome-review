import { CdpSession, browserSocketUrl, setPort } from './cdp/cdp.mjs';
setPort(19223);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ID = 'ocaflliianecoichlhmcdfdbkioiplao';
const s = await CdpSession.connect(await browserSocketUrl());
const attach = async (t) => (await s.send('Target.attachToTarget', { targetId: t, flatten: true })).sessionId;
const worker = (await s.send('Target.getTargets')).targetInfos.find((t) => t.type === 'service_worker' && t.url.includes(ID));
const ws = await attach(worker.targetId);

// Hold the compact response for twelve seconds — the shape of a slow local
// model — and then answer with the timeout the agent now returns.
s.on('Fetch.requestPaused', async ({ requestId, request }) => {
  if (new URL(request.url).pathname !== '/chat/compact') {
    return s.send('Fetch.continueRequest', { requestId }, ws);
  }
  await sleep(12_000);
  await s.send('Fetch.fulfillRequest', {
    requestId,
    responseCode: 504,
    responseHeaders: [{ name: 'Content-Type', value: 'application/json' }],
    body: Buffer.from(JSON.stringify({
      error: 'compact_timeout',
      detail: 'Qwen3.5-0.8B did not finish a summary within 120s. Compact a shorter conversation, or switch to a faster model for this.',
    })).toString('base64'),
  }, ws);
});
await s.send('Fetch.enable', { patterns: [{ urlPattern: 'http://127.0.0.1:*/chat/compact' }] }, ws);

const { targetId } = await s.send('Target.createTarget', { url: `chrome-extension://${ID}/sidepanel/index.html` });
await sleep(2000);
const ps = await attach(targetId);
await s.send('Runtime.enable', {}, ps);
await s.send('Emulation.setDeviceMetricsOverride', { width: 345, height: 720, deviceScaleFactor: 1, mobile: false }, ps);
const ev = async (e) => {
  const r = await s.send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }, ps);
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
};
await ev(`document.getElementById('chatBtn').click()`);
await sleep(600);
await ev(`(() => { const i = document.getElementById('input');
  i.value = 'Say ready.'; i.dispatchEvent(new Event('input', { bubbles: true }));
  document.getElementById('composer').requestSubmit(); return true; })()`);
for (let i = 0; i < 200; i++) { await sleep(400); if (!(await ev(`!document.getElementById('stop').hidden`))) break; }

const b = () => ev(`(() => { const x = document.getElementById('chatCompact');
  return JSON.stringify({ text: x.textContent, disabled: x.disabled }); })()`);
await ev(`document.getElementById('chatCompact').click()`);
for (let i = 0; i < 8; i++) { await sleep(2000); console.log(`  t+${(i + 1) * 2}s`, await b()); }
await sleep(2000);
console.log('final    ', await b());
console.log('shown    ', await ev(`JSON.stringify([...document.querySelectorAll('.notice')].map(n => n.textContent.slice(0, 140)))`));
s.close();
