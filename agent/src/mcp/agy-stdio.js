#!/usr/bin/env node
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

/**
 * The MCP server `aida` that Google's `agy` starts for an AIDA turn (D515).
 *
 * A relay and nothing more: it lists and calls the tools of the turn whose
 * address and token are in its environment (`AIDA_AGY_URL`,
 * `AIDA_AGY_TURN`), which `agy` hands down from the run AIDA started. The
 * tools themselves run in that chat turn (`agy/tools.js`).
 *
 * Started by `agy` from the conversation folder's `.agents/mcp_config.json`,
 * on the agent's own Node. Run any other way — no address, or a turn that has
 * ended — it lists no tools, and a call says why.
 *
 * stdout is the transport: nothing else may be written there.
 */

const url = process.env.AIDA_AGY_URL;
const token = process.env.AIDA_AGY_TURN;

async function ask(path, body) {
  if (!url || !token) throw new Error('no AIDA turn: this server only works inside an AIDA turn');
  const res = await fetch(`${url}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-aida-agy-turn': token },
    body: JSON.stringify(body ?? {}),
  });
  if (!res.ok) throw new Error(`the AIDA turn answered ${res.status}`);
  return res.json();
}

const server = new Server({ name: 'aida', version: '1.0.0' }, { capabilities: { tools: {} } });

server.setRequestHandler(ListToolsRequestSchema, async () => {
  try {
    return { tools: (await ask('/tools')).tools ?? [] };
  } catch {
    return { tools: [] };
  }
});

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  try {
    return await ask('/call', { name: request.params.name, arguments: request.params.arguments ?? {} });
  } catch (err) {
    return { content: [{ type: 'text', text: `Not run: ${err.message}` }], isError: true };
  }
});

server.connect(new StdioServerTransport()).catch((err) => {
  process.stderr.write(`aida relay failed: ${err?.stack ?? err}\n`);
  process.exit(1);
});
