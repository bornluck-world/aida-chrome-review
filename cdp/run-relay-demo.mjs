import { createCdpTransport } from '../agent/src/relay/cdp-transport.js';

const transport19222 = createCdpTransport({ relay: { sites: { chatgpt: { port: 19222 } } } });
const transport19223 = createCdpTransport({ relay: { sites: { chatgpt: { port: 19223 } } } });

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

console.log('=== Real Relay Run: Port 19222 ⇄ AIDA Agent ⇄ Port 19223 ===\n');

// 1. Initial Goal to Peer 19222
const initialGoal = 'In exactly 1-2 sentences, state the primary benefit of automated testing.';
console.log(`[Goal -> 19222]: "${initialGoal}"`);

const sub19222 = await safeSubmit(transport19222, 'chatgpt', initialGoal);
const reply19222 = await waitForReply(transport19222, 'chatgpt', sub19222.before);

console.log(`\n[Peer 19222 Response]:\n"${reply19222}"\n`);

// 2. Handover to Peer 19223
const promptTo19223 = `My partner AI stated: "${reply19222}". In 1-2 sentences, build upon this point with another key benefit.`;
console.log(`[AIDA Baton -> 19223]: Relaying Turn 1 response to 19223...`);

const sub19223 = await safeSubmit(transport19223, 'chatgpt', promptTo19223);
const reply19223 = await waitForReply(transport19223, 'chatgpt', sub19223.before);

console.log(`\n[Peer 19223 Response]:\n"${reply19223}"\n`);

console.log('✅ Real Relay Run Successful (19222 ⇄ AIDA ⇄ 19223)!');
