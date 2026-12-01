import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The files an `agy` run reads from AIDA's conversation folder (D514), the
 * one place AIDA writes for `agy` (Q5): nothing global is touched, and the
 * person's own `agy` sessions elsewhere never see any of it.
 *
 *   .agents/agents/aida.md   the agent each run is started as (`--agent aida`):
 *                            `tools: []`, so none of `agy`'s 60 own tools —
 *                            measured, `run_command` and `search_web` "not
 *                            available", MCP tools still callable — and the
 *                            conversation's system text as its body, which
 *                            `agy` takes as the system prompt of a conversation
 *                            it starts and keeps for that conversation's life
 *   .agents/plugins.json     `{ "exclude": [every installed plugin] }`, so the
 *                            person's plugins stay out of AIDA's runs (Q11):
 *                            measured, 58 skills became `agy`'s own 6
 *   .agents/mcp_config.json  the relay `agy` starts as MCP server `aida` (D515),
 *                            when the turn has AIDA tools to offer
 *   .aida-agy.json           what AIDA last sent the conversation it is in
 */

export const AGENT_NAME = 'aida';
const STATE_FILE = '.aida-agy.json';

export const hashOf = (value) => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value ?? null)).digest('hex');

/** The agent file: no tools of `agy`'s own, `system` as its prompt. */
export function agentFile(system, { tools = [] } = {}) {
  return [
    '---',
    `name: ${AGENT_NAME}`,
    'description: AIDA conversation. Only AIDA\'s tools, through its MCP server.',
    `tools: [${tools.join(', ')}]`,
    'mainAgent: true',
    'subagent: false',
    '---',
    String(system ?? '').trim(),
    '',
  ].join('\n');
}

/** Every plugin installed for the person, by folder name. */
export function installedPlugins({ userHome = homedir() } = {}) {
  try {
    return readdirSync(join(userHome, '.gemini', 'config', 'plugins'), { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort();
  } catch {
    return [];
  }
}

/** The relay `agy` starts as MCP server `aida` (D515), on the agent's own Node. */
export const RELAY = fileURLToPath(new URL('../mcp/agy-stdio.js', import.meta.url));
export const MCP_SERVER = 'aida';

/** `.agents/mcp_config.json`: the relay only. No token or address: those come in the run's environment. */
export function mcpConfig({ node = process.execPath, relay = RELAY } = {}) {
  return { mcpServers: { [MCP_SERVER]: { command: node, args: [relay] } } };
}

/**
 * Write the agent and the plugin list into `dir` for the next run. Plugins
 * stay out unless `config.agy.plugins` is true, which removes the list. With
 * `mcp`, the relay is declared; without, the declaration goes.
 */
export function prepareWorkspace(dir, { system = '', config = {}, tools = [], mcp = false, userHome } = {}) {
  const agents = join(dir, '.agents', 'agents');
  mkdirSync(agents, { recursive: true });
  writeFileSync(join(agents, `${AGENT_NAME}.md`), agentFile(system, { tools }), 'utf8');
  const servers = join(dir, '.agents', 'mcp_config.json');
  if (mcp) writeFileSync(servers, `${JSON.stringify(mcpConfig(), null, 2)}\n`, 'utf8');
  else rmSync(servers, { force: true });
  const manifest = join(dir, '.agents', 'plugins.json');
  if (config.agy?.plugins === true) {
    rmSync(manifest, { force: true });
  } else {
    writeFileSync(manifest, `${JSON.stringify({ exclude: installedPlugins(userHome ? { userHome } : {}) }, null, 2)}\n`, 'utf8');
  }
  return dir;
}

/** What AIDA last sent the `agy` conversation this folder's conversation is in, or null. */
export function readState(dir) {
  try {
    const raw = JSON.parse(readFileSync(join(dir, STATE_FILE), 'utf8'));
    return raw && typeof raw.conversationId === 'string' ? raw : null;
  } catch {
    return null;
  }
}

export function writeState(dir, state) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, STATE_FILE), `${JSON.stringify(state, null, 2)}\n`, 'utf8');
}
