import { CdpSession, browserSocketUrl, setPort } from './cdp/cdp.mjs';
setPort(19223);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ID = 'ocaflliianecoichlhmcdfdbkioiplao';
const s = await CdpSession.connect(await browserSocketUrl());
const attach = async (t) => (await s.send('Target.attachToTarget', { targetId: t, flatten: true })).sessionId;

// point this profile's extension at the scratch agent, not the user's
const worker = (await s.send('Target.getTargets')).targetInfos.find((t) => t.type === 'service_worker' && t.url.includes(ID));
const ws = await attach(worker.targetId);
console.log('port set:', (await s.send('Runtime.evaluate', {
  expression: `chrome.storage.local.set({ port: 8799 }).then(() => chrome.storage.local.get(['port','token'])).then(v => JSON.stringify({ port: v.port, hasToken: !!v.token }))`,
  awaitPromise: true, returnByValue: true,
}, ws)).result.value);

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

async function turn(text) {
  await ev(`(() => { const i = document.getElementById('input');
    i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('composer').requestSubmit(); return true; })()`);
  for (let i = 0; i < 200; i++) {
    await sleep(400);
    if (!(await ev(`!document.getElementById('stop').hidden`))) return;
  }
  throw new Error('turn never finished');
}
await turn('Name three colours.');
await turn('Name three fruits.');
console.log('messages in transcript:', await ev(`document.querySelectorAll('#log .turn').length`));
const state = () => ev(`(() => { const b = document.getElementById('chatCompact');
  return JSON.stringify({ text: b.textContent, disabled: b.disabled }); })()`);
console.log('before compact:', await state());

await ev(`document.getElementById('chatCompact').click()`);
for (const t of [1, 3, 6, 10, 20, 35, 60]) {
  await sleep(t * 1000 - (t === 1 ? 0 : 0));
  console.log(`  t+${t}s`, await state(), '| notes:', await ev(`JSON.stringify([...document.querySelectorAll('#log .turn.note')].map(n => n.textContent.slice(0, 70)))`));
  if (!JSON.parse(await state()).text.includes('Compacting')) break;
}
s.close();
