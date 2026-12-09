/**
 * Execution policy (PLAN.md §4, D4).
 *
 *   off        nothing runs. The default.
 *   approve    every command needs an explicit human decision.
 *   allowlist  commands matching a configured pattern run unattended;
 *              everything else falls back to `approve`.
 *   auto       every valid command runs unattended.
 *
 * There is deliberately **no blocklist**. On a language with
 * `Invoke-Expression`, encoded commands, and aliasing, enumerating "bad"
 * commands is decoration — the control is that nothing runs unless something
 * explicitly permits it.
 */

export const DECISION = { ALLOW: 'allow', ASK: 'ask', DENY: 'deny' };

/**
 * Callers other than the local human get their own, never-weaker mode
 * (§12.4). An external agent is not covered by the user's own comfort with
 * `allowlist`.
 *
 * `hosted` is the fourth of these, and the newest: a chat turn answered by a
 * model running on somebody else's machine. It is still the local user asking
 * — which is why it is not `web` — but the command is *composed* by a vendor's
 * model from a prompt, and with the browser skill enabled it can reach a
 * browser holding live sessions. `local` covers a model running in this
 * process on weights on this disk; `hosted` covers everything else.
 */
const RANK = { off: 0, approve: 1, allowlist: 2, auto: 3 };

const REMOTE_MODE = {
  web: 'webShellMode',
  hosted: 'hostedShellMode',
};

export function effectiveMode(config, origin, requestedMode = null) {
  const local = config.shellMode ?? 'off';
  if (origin === 'local') return local;

  // A client that came in through Manage → MCP's tunnel (D613): its mode is
  // the tab's choice, passed in as the request, never `mcpShellMode` from
  // `config.json`. Missing or unknown is off; the clamp below still applies.
  const remote = origin === 'tunnel'
    ? (RANK[requestedMode] !== undefined ? requestedMode : 'off')
    : config[REMOTE_MODE[origin] ?? 'mcpShellMode'] ?? 'off';
  const requested = requestedMode && RANK[requestedMode] !== undefined
    ? requestedMode
    : remote;
  // Clamp: a remote mode can never be more permissive than the local one.
  return [local, remote, requested].reduce((strictest, mode) =>
    RANK[mode] < RANK[strictest] ? mode : strictest);
}

const NEVER = () => false;

function toMatcher(pattern) {
  if (typeof pattern === 'string') {
    // A plain string is a prefix match on the trimmed command.
    return (command) => command.startsWith(pattern);
  }
  if (pattern && typeof pattern === 'object' && typeof pattern.regex === 'string') {
    try {
      const re = new RegExp(pattern.regex, pattern.flags ?? '');
      return (command) => re.test(command);
    } catch {
      // A malformed pattern must fail closed — never match — rather than
      // throwing out of policy construction and taking startup down with it.
      return NEVER;
    }
  }
  return NEVER;
}

export function createPolicy(config) {
  const matchers = (config.allowlist ?? []).map(toMatcher);

  return {
    /**
     * @param {string} command
     * @param {'local'|'mcp'|'web'} origin
     * @returns {{decision: string, mode: string, reason: string}}
     */
    decide(command, origin = 'local', requestedMode = null) {
      const mode = effectiveMode(config, origin, requestedMode);

      if (mode === 'off') {
        return { decision: DECISION.DENY, mode, reason: 'execution_disabled' };
      }
      if (mode === 'allowlist') {
        const hit = matchers.some((m) => {
          try {
            return m(command.trim());
          } catch {
            return false;
          }
        });
        return hit
          ? { decision: DECISION.ALLOW, mode, reason: 'allowlist_match' }
          : { decision: DECISION.ASK, mode, reason: 'no_allowlist_match' };
      }
      if (mode === 'auto') {
        return { decision: DECISION.ALLOW, mode, reason: 'auto_mode' };
      }
      return { decision: DECISION.ASK, mode, reason: 'approve_mode' };
    },
  };
}
