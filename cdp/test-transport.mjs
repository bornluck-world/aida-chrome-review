import { createCdpTransport } from '../agent/src/relay/cdp-transport.js';

/** Exercise the CDP transport directly, outside the relay loop. */
const transport = createCdpTransport({
  relay: { sites: { chatgpt: { port: 19222 }, claude: { port: 19223 } } },
});

const site = process.argv[2] ?? 'claude';
const prompt = process.argv[3] ?? 'Reply with exactly: transport ok';

console.log('probe  ', JSON.stringify(await transport.call('webchat.probe', { site })));

const submitted = await transport.call('webchat.submit', { site, prompt });
console.log('submit ', JSON.stringify(submitted));

for (let i = 0; i < 30; i++) {
  await new Promise((r) => setTimeout(r, 1500));
  const state = await transport.call('webchat.poll', { site, before: submitted.before });
  process.stdout.write(`\r  poll ${i}: generating=${state.generating} started=${state.started} chars=${state.text.length}   `);
  if (!state.generating && state.started && state.text) {
    console.log(`\n\nreply: ${state.text.slice(0, 120)}`);
    break;
  }
}
