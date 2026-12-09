#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { loadConfig } from '../config.js';
import { createContext } from '../server.js';
import { createMcpServer } from './server.js';
import { localEnabled } from './settings.js';

/**
 * stdio entrypoint — what a desktop MCP client spawns.
 *
 * Authorization is implicit: whoever can spawn this process is already the
 * user. There is no token exchange, unlike the HTTP transport.
 *
 * Nothing may be written to stdout except MCP frames — stdout *is* the
 * transport. Diagnostics go to stderr.
 *
 * Browser tools read over CDP, so they work here as long as Chrome is running
 * with a debug port — no agent or extension bridge needed. With no such
 * Chrome they fail fast with `browser_not_connected` rather than hanging.
 * Shell tools work standalone.
 */
async function main() {
  const config = loadConfig();
  // The same switch as the agent's `/mcp` (D613): Manage → MCP, or
  // `config.mcp.enabled` until the tab is used. Off, nothing is offered.
  if (!localEnabled(config)) {
    process.stderr.write('aida mcp: AIDA\'s MCP server is off. Turn it on in AIDA: Manage → MCP → As MCP Server.\n');
    process.exit(1);
  }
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
