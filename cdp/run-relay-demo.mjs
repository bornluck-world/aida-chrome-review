import { createCdpTransport } from '../agent/src/relay/cdp-transport.js';

const transport9222 = createCdpTransport({ relay: { sites: { chatgpt: { port: 9222 } } } });
const transport9223 = createCdpTransport({ relay: { sites: { chatgpt: { port: 9223 } } } });

async function safeSubmit(transport, site, prompt) {
  try {
    return await transport.call('webchat.submit', { site, prompt });
  } catch (err) {
    if (/Promise was collected|context/i.test(err.message)) {
      // SPA navigated on submission — return before: 0 to start polling
      return { site, before: 0 };
    }
    throw err;
  }
}

async function waitForReply(transport, site, before = 0) {
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    try {
      const poll = await transport.call('webchat.poll', { site, before });
      process.stdout.write(`\r  [polling ${site}]: generating=${poll.generating} textLen=${poll.text?.length ?? 0}  `);
      if (!poll.generating && poll.started && poll.text) {
        console.log('');
        return poll.text;
      }
    } catch {
      // transient context reconnect during SPA load
    }
  }
  throw new Error(`Timeout waiting for reply from ${site}`);
}

console.log('=== Real Relay Run: Port 9222 ⇄ AIDA Agent ⇄ Port 9223 ===\n');

// 1. Initial Goal to Peer 9222
const initialGoal = 'In exactly 1-2 sentences, state the primary benefit of automated testing.';
console.log(`[Goal -> 9222]: "${initialGoal}"`);

const sub9222 = await safeSubmit(transport9222, 'chatgpt', initialGoal);
const reply9222 = await waitForReply(transport9222, 'chatgpt', sub9222.before);

console.log(`\n[Peer 9222 Response]:\n"${reply9222}"\n`);

// 2. Handover to Peer 9223
const promptTo9223 = `My partner AI stated: "${reply9222}". In 1-2 sentences, build upon this point with another key benefit.`;
console.log(`[AIDA Baton -> 9223]: Relaying Turn 1 response to 9223...`);

const sub9223 = await safeSubmit(transport9223, 'chatgpt', promptTo9223);
const reply9223 = await waitForReply(transport9223, 'chatgpt', sub9223.before);

console.log(`\n[Peer 9223 Response]:\n"${reply9223}"\n`);

console.log('✅ Real Relay Run Successful (9222 ⇄ AIDA ⇄ 9223)!');
