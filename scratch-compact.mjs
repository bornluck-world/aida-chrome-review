import { readFileSync } from 'node:fs';
const TOKEN = readFileSync('C:/Users/Xdeck/AppData/Local/Temp/aida-scratch-home/token', 'utf8').trim();
const H = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' };
const msgs = (n) => Array.from({ length: n }, (_, i) => (i % 2 === 0
  ? { role: 'user', content: `Question ${i}: what did we decide about item ${i}, and why does it matter?` }
  : { role: 'assistant', content: `On item ${i} we kept the existing approach; the file is src/module${i}.js and the owner is team-${i}.` }));

async function timed(label, fn) {
  const t = Date.now();
  try { const r = await fn(); console.log(`${label}: ${((Date.now() - t) / 1000).toFixed(1)}s ->`, r); }
  catch (e) { console.log(`${label}: ${((Date.now() - t) / 1000).toFixed(1)}s -> THREW ${e.message}`); }
}
const compact = async (n, ms = 240_000) => {
  const res = await fetch('http://127.0.0.1:8799/chat/compact', {
    method: 'POST', headers: H, body: JSON.stringify({ provider: 'lfm2.5-230m', messages: msgs(n) }),
    signal: AbortSignal.timeout(ms),
  });
  const body = await res.json();
  return `${res.status} ${JSON.stringify(body).slice(0, 90)}`;
};

// A: a big transcript
await timed('A compact 24 msgs ', () => compact(24));
await timed('A compact 100 msgs', () => compact(100));

// B: a normal chat turn, then compact — the local provider serialises turns
const chat = async (text, { abortAfter = 0 } = {}) => {
  const ctrl = new AbortController();
  if (abortAfter) setTimeout(() => ctrl.abort(), abortAfter);
  const res = await fetch('http://127.0.0.1:8799/chat', {
    method: 'POST', headers: H, signal: ctrl.signal,
    body: JSON.stringify({ provider: 'lfm2.5-230m', messages: [{ role: 'user', content: text }] }),
  });
  const reader = res.body.getReader();
  let frames = 0;
  try { for (;;) { const { done } = await reader.read(); if (done) break; frames += 1; } }
  catch (e) { return `aborted after ${frames} frames`; }
  return `${frames} frames`;
};
await timed('B chat             ', () => chat('Say hello in one short sentence.'));
await timed('B compact after    ', () => compact(24));

// C: a chat turn the user stops mid-stream, then compact
await timed('C chat, stopped    ', () => chat('Count slowly from one to two hundred in words.', { abortAfter: 1500 }));
await timed('C compact after    ', () => compact(24, 120_000));
