import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { newSecret, portProblem as basePortProblem, readSettings as readMcpSettings } from '../mcp/settings.js';

/**
 * Manage → Tunnel's settings (D649), in `.aida/tunnel.json`, mode 0600, and
 * apart from Manage → MCP's `.aida/mcp-server.json`: the two features share
 * nothing but the way cloudflared is found and run.
 *
 *   port          the listener cloudflared points at, 127.0.0.1 only
 *   quick.secret  a new one on every start of the quick tunnel
 *   named         { token, hostname, secret }: your own tunnel, optional;
 *                 the secret stays until "New secret"
 */

export const FILE = 'tunnel.json';
export const DEFAULT_PORT = 8790;

const text = (value) => (typeof value === 'string' && value ? value : null);

export function readSettings(home) {
  let parsed = null;
  try {
    parsed = JSON.parse(readFileSync(join(home, FILE), 'utf8'));
  } catch { /* none yet, or unreadable: the defaults */ }
  const named = parsed?.named;
  return {
    port: Number.isInteger(parsed?.port) ? parsed.port : DEFAULT_PORT,
    quick: { secret: text(parsed?.quick?.secret) },
    named: text(named?.token) && text(named?.hostname)
      ? { token: named.token, hostname: named.hostname, secret: text(named.secret) ?? newSecret() }
      : null,
  };
}

export function writeSettings(home, saved) {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const path = join(home, FILE);
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(saved, null, 2), { mode: 0o600 });
  try { chmodSync(temp, 0o600); } catch { /* Windows keeps its own ACL */ }
  renameSync(temp, path);
}

/** As the MCP listener's port is checked, and not the MCP listener's own. */
export function portProblem(value, { agentPort, home }) {
  const problem = basePortProblem(value, agentPort);
  if (problem) return problem;
  if (Number(value) === readMcpSettings(home).tunnel.port) return `${Number(value)} is Manage → MCP's tunnel port.`;
  return null;
}
