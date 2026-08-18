import { readFileSync } from 'node:fs';
const TOKEN = readFileSync('C:/Users/Xdeck/AppData/Local/Temp/aida-scratch-home/token', 'utf8').trim();
const H = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' };
const msgs = Array.from({ length: 24 }, (_, i) => (i % 2 === 0
  ? { role: 'user', content: `Question ${i}: what did we decide about item ${i}?` }
  : { role: 'assistant', content: `On item ${i} we kept the approach; file src/module${i}.js, owner team-${i}.` }));

for (const provider of ['minicpm5-1b', 'qwen3.5-0.8b']) {
  const t = Date.now();
  try {
    const res = await fetch('http://127.0.0.1:8799/chat/compact', {
      method: 'POST', headers: H, body: JSON.stringify({ provider, messages: msgs }),
      signal: AbortSignal.timeout(420_000),
    });
    const body = await res.text();
    console.log(`${provider}: ${((Date.now() - t) / 1000).toFixed(1)}s  ${res.status}  ${body.slice(0, 120)}`);
  } catch (e) {
    console.log(`${provider}: ${((Date.now() - t) / 1000).toFixed(1)}s  THREW ${e.name}`);
  }
}
