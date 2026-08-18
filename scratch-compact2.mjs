import { readFileSync } from 'node:fs';
const TOKEN = readFileSync('C:/Users/Xdeck/AppData/Local/Temp/aida-scratch-home/token', 'utf8').trim();
const H = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' };
const msgs = (n) => Array.from({ length: n }, (_, i) => (i % 2 === 0
  ? { role: 'user', content: `Question ${i}: what did we decide about item ${i}?` }
  : { role: 'assistant', content: `On item ${i} we kept the approach; file src/module${i}.js, owner team-${i}.` }));

const timed = async (label, fn) => {
  const t = Date.now();
  try { const r = await fn(); console.log(`${label} ${((Date.now() - t) / 1000).toFixed(1)}s ->`, r); return r; }
  catch (e) { console.log(`${label} ${((Date.now() - t) / 1000).toFixed(1)}s -> THREW ${e.name}: ${e.message}`); }
};
const compact = async (ms) => {
  const res = await fetch('http://127.0.0.1:8799/chat/compact', {
    method: 'POST', headers: H, body: JSON.stringify({ provider: 'lfm2.5-230m', messages: msgs(24) }),
    signal: AbortSignal.timeout(ms),
  });
  return `${res.status} ${(await res.text()).slice(0, 60)}`;
};
const LONG = 'Write a numbered list of one hundred different kinds of fruit, one per line, with a sentence about each.';

// C': a turn genuinely stopped mid-stream, then compact
const ctrl = new AbortController();
const started = fetch('http://127.0.0.1:8799/chat', {
  method: 'POST', headers: H, signal: ctrl.signal,
  body: JSON.stringify({ provider: 'lfm2.5-230m', messages: [{ role: 'user', content: LONG }] }),
}).then(async (res) => {
  const reader = res.body.getReader();
  let n = 0;
  try { for (;;) { const { done } = await reader.read(); if (done) break; n += 1; } } catch { /* aborted */ }
  return n;
}).catch(() => 'aborted before headers');
await new Promise((r) => setTimeout(r, 900));
ctrl.abort();
console.log("C' chat aborted mid-stream after", await started, 'frames');
await timed("C' compact after abort ", () => compact(90_000));

// D: compact fired while a turn is still streaming
const ctrl2 = new AbortController();
const running = fetch('http://127.0.0.1:8799/chat', {
  method: 'POST', headers: H, signal: ctrl2.signal,
  body: JSON.stringify({ provider: 'lfm2.5-230m', messages: [{ role: 'user', content: LONG }] }),
}).then(async (res) => { const rd = res.body.getReader(); let n = 0;
  try { for (;;) { const { done } = await rd.read(); if (done) break; n += 1; } } catch {} return n; }).catch(() => 'x');
await new Promise((r) => setTimeout(r, 600));
await timed('D compact during a turn', () => compact(90_000));
ctrl2.abort();
await running;

// E: a client that vanishes without reading the stream at all
await fetch('http://127.0.0.1:8799/chat', {
  method: 'POST', headers: H, signal: AbortSignal.timeout(150),
  body: JSON.stringify({ provider: 'lfm2.5-230m', messages: [{ role: 'user', content: LONG }] }),
}).catch(() => {});
await timed('E compact after a drop', () => compact(90_000));
