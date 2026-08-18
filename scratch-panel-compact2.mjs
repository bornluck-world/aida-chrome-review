import { CdpSession, browserSocketUrl, setPort } from './cdp/cdp.mjs';
setPort(19223);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ID = 'ocaflliianecoichlhmcdfdbkioiplao';
const s = await CdpSession.connect(await browserSocketUrl());
const attach = async (t) => (await s.send('Target.attachToTarget', { targetId: t, flatten: true })).sessionId;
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
await sleep(800);
// switch the panel to the slow model
const picked = await ev(`(() => { const sel = document.getElementById('chatModel') || document.querySelector('.model-pick select');
  if (!sel) return 'no model select';
  const opt = [...sel.options].find((o) => /qwen/i.test(o.textContent));
  if (!opt) return 'no qwen option: ' + [...sel.options].map(o => o.textContent).join('|');
  sel.value = opt.value; sel.dispatchEvent(new Event('change', { bubbles: true })); return 'picked ' + opt.textContent; })()`);
console.log(picked);
await sleep(1500);
async function turn(text) {
  await ev(`(() => { const i = document.getElementById('input');
    i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('composer').requestSubmit(); return true; })()`);
  for (let i = 0; i < 400; i++) { await sleep(500); if (!(await ev(`!document.getElementById('stop').hidden`))) return; }
}
await turn('Reply with just the word: ready.');
console.log('turns in transcript:', await ev(`document.querySelectorAll('#log .turn').length`));
const label = () => ev(`document.getElementById('chatCompact').textContent`);
await ev(`document.getElementById('chatCompact').click()`);
for (const t of [2, 8, 20, 45, 70, 100, 125, 135]) {
  await sleep(t * 1000 - (t === 2 ? 0 : 0));
  const l = await label();
  console.log(`  t≈${t}s label: ${JSON.stringify(l)}`);
  if (!l.includes('Compacting')) break;
}
console.log('errors shown:', await ev(`JSON.stringify([...document.querySelectorAll('.notice, .turn.note, .error-text')].map(n => n.textContent.slice(0, 130)))`));
s.close();
