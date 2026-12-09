import { mkdirSync, readFileSync, writeFileSync, renameSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

/**
 * Manage → MCP → "As MCP Server" (D613): everything this feature keeps, in
 * `.aida/mcp-server.json`, mode 0600 — never in `config.json`, which is in git
 * and would carry a tunnel's secret or a Cloudflare token into a commit.
 *
 *   local.enabled       the agent's own `/mcp` and the stdio server; `null`
 *                       until the tab sets it, and then `config.mcp.enabled`
 *                       (the older place) decides
 *   tunnel.port         the MCP-only listener cloudflared points at
 *   tunnel.browserTools / tunnel.shell
 *                       what a client that came through a tunnel may use
 *   tunnel.quick.secret a new one on every start of the quick tunnel
 *   tunnel.named        { token, hostname, secret }: your own tunnel, optional;
 *                       its secret is kept until "New secret"
 */

export const FILE = 'mcp-server.json';
export const DEFAULT_PORT = 8789;
export const SHELL_CHOICES = ['off', 'approve', 'auto'];

/** Ports the listener may not take: the agent's own and the two browsers'. */
const RESERVED = new Set([19222, 19223]);

export const newSecret = () => randomBytes(24).toString('base64url');

export function defaults() {
  return {
    local: { enabled: null },
    tunnel: { port: DEFAULT_PORT, browserTools: false, shell: 'off', quick: { secret: null }, named: null },
  };
}

export function readSettings(home) {
  const base = defaults();
  let parsed = null;
  try {
    parsed = JSON.parse(readFileSync(join(home, FILE), 'utf8'));
  } catch {
    return base;
  }
  const tunnel = parsed?.tunnel ?? {};
  const named = tunnel.named && typeof tunnel.named === 'object' && typeof tunnel.named.token === 'string' && typeof tunnel.named.hostname === 'string'
    ? { token: tunnel.named.token, hostname: tunnel.named.hostname, secret: typeof tunnel.named.secret === 'string' && tunnel.named.secret ? tunnel.named.secret : newSecret() }
    : null;
  return {
    local: { enabled: typeof parsed?.local?.enabled === 'boolean' ? parsed.local.enabled : null },
    tunnel: {
      port: Number.isInteger(tunnel.port) ? tunnel.port : DEFAULT_PORT,
      browserTools: tunnel.browserTools === true,
      shell: SHELL_CHOICES.includes(tunnel.shell) ? tunnel.shell : 'off',
      quick: { secret: typeof tunnel.quick?.secret === 'string' ? tunnel.quick.secret : null },
      named,
    },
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

/**
 * Whether the local MCP server is on: the tab's switch when it has been used,
 * otherwise `config.mcp.enabled` as before D613.
 */
export function localEnabled(config, home = config?.home) {
  const saved = home ? readSettings(home).local.enabled : null;
  return saved ?? config?.mcp?.enabled === true;
}

export function portProblem(value, agentPort = 8787) {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return 'The port is a number from 1024 to 65535.';
  if (port === Number(agentPort)) return `${port} is AIDA's own port.`;
  if (RESERVED.has(port)) return `${port} is a browser's debugging port.`;
  return null;
}

/** A public hostname as Cloudflare shows it: a name, no scheme, no path, no port. */
export function hostnameProblem(value) {
  const host = String(value ?? '').trim();
  if (!host) return 'Type the public hostname you gave the tunnel in Cloudflare.';
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(host)) return 'Type the hostname alone, without https://.';
  if (/[/:?#\s]/.test(host)) return 'Type the hostname alone: no path, port or spaces.';
  if (host.length > 253 || !/^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?)+$/i.test(host)) {
    return `"${host}" is not a hostname.`;
  }
  return null;
}

/** A tunnel token as Cloudflare gives it: one long base64 string. */
export function tokenProblem(value) {
  const token = String(value ?? '').trim();
  if (token.length < 40 || token.length > 4096) return 'That is not a tunnel token: paste the whole token Cloudflare shows for the tunnel.';
  if (!/^[A-Za-z0-9+/=_-]+$/.test(token)) return 'That is not a tunnel token: it should be one long string of letters and digits, with no spaces.';
  return null;
}
