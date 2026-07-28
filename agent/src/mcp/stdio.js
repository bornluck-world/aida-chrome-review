#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { loadConfig } from '../config.js';
import { createContext } from '../server.js';
import { createMcpServer } from './server.js';

/**
 * stdio entrypoint — what a desktop MCP client spawns.
 *
 * Authorization is implicit: whoever can spawn this process is already the
 * user. There is no token exchange, unlike the HTTP transport.
 *
 * Nothing may be written to stdout except MCP frames — stdout *is* the
 * transport. Diagnostics go to stderr.
 *
 * Browser tools are unavailable here unless an agent is separately running
 * and holding the extension bridge; a spawned stdio process has no bridge of
 * its own, so those tools fail fast with `browser_not_connected` rather than
 * hanging. Shell tools work standalone.
 */
async function main() {
  const config = loadConfig();
  const ctx = createContext(config);

  const clientName = process.env.AIDA_MCP_CLIENT ?? 'stdio';
  const { server, profile } = createMcpServer(ctx, { clientName });

  process.stderr.write(
    `aida mcp (stdio) — peer=${profile.name} shell=${profile.shell ? config.mcpShellMode : 'off'} browser=${profile.browserTools}\n`,
  );

  await server.connect(new StdioServerTransport());
}

main().catch((err) => {
  process.stderr.write(`aida mcp failed: ${err?.stack ?? err}\n`);
  process.exit(1);
});
