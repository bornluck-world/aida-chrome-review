import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { STATE } from '../shell/jobs.js';
import { commandScriptName } from '../shell/scripts.js';
import { VERSION } from '../server.js';
import { log } from '../logger.js';

/**
 * Tool registration, shared by both transports (§12.1) so the tool set can
 * never drift between stdio and HTTP.
 *
 * Capability is scoped **per peer** (§12.4, D7), not globally. Which tools a
 * caller sees is decided here, at registration, rather than filtered later —
 * a tool that was never registered cannot be called by mistake.
 */

const ok = (text) => ({ content: [{ type: 'text', text }] });
const fail = (text) => ({ content: [{ type: 'text', text }], isError: true });

/** Resolve what this peer is allowed to do. Unknown peers get the defaults. */
export function peerProfile(config, clientName) {
  const mcp = config.mcp ?? {};
  const peers = mcp.peers ?? {};
  const profile = peers[clientName] ?? {};
  return {
    name: clientName ?? 'unknown',
    // Browser tools carry the user's full logged-in authority, so they are
    // opt-in per peer rather than on by default.
    browserTools: profile.browserTools ?? mcp.browserTools ?? false,
    shell: profile.shell ?? mcp.shell ?? true,
  };
}

/**
 * `profile` given outright is a tunnel client's (D613): its permissions come
 * from Manage → MCP, not from `config.mcp.peers`, and its shell jobs carry
 * origin `tunnel` with the tab's mode, read at each call.
 */
export function createMcpServer(ctx, { clientName, profile: given = null } = {}) {
  const profile = given ?? peerProfile(ctx.config, clientName);
  const server = new McpServer({ name: 'aida', version: VERSION });

  log.info('mcp_session', { peer: profile.name, browserTools: profile.browserTools, shell: profile.shell });

  if (profile.shell) registerShellTools(server, ctx, profile);
  if (profile.browserTools) registerBrowserTools(server, ctx, profile);

  return { server, profile };
}

function registerShellTools(server, ctx, profile) {
  // Described from what this machine has, not from a literal. An MCP peer is a
  // model in somebody else's process with no way to see the tool fail and
  // adjust — so the shells it may name, and the dialect it should write, have
  // to be in the schema rather than discovered by getting it wrong.
  const shellIds = ctx.shells.ids;
  const defaultShell = ctx.shells.defaultId;
  const defaultLabel = ctx.shells.found[defaultShell]?.label ?? defaultShell ?? 'shell';
  const shellNames = ctx.shells.list().map((s) => `${s.id} (${s.label})`).join(', ') || 'none';

  server.registerTool(
    'run_shell',
    {
      title: 'Run a shell command',
      description:
        `Run a ${defaultLabel} command on the user's machine and return its output. ` +
        `Shells available here: ${shellNames}. Write the command in that shell's own language. ` +
        'Subject to the user\'s execution policy: the command may require their ' +
        'approval before it runs, and may be refused. Long-running commands ' +
        'return a job id — poll get_job_output for the result.',
      inputSchema: {
        command: z.string().describe(`The command to run, written for ${defaultLabel} unless another shell is named.`),
        shell: shellIds.length
          ? z.enum(shellIds).optional().describe(`Which shell to use. Defaults to ${defaultShell}.`)
          : z.string().optional().describe('No shell is installed on this machine.'),
        purpose: z.string().optional().describe('One short sentence shown to the user with the approval prompt.'),
      },
    },
    async ({ command, shell = null, purpose = '' }) => {
      if (shell && !ctx.shells.found[shell]) {
        return fail(`Refused: ${shell} is not available on this machine. Shells here: ${shellIds.join(', ') || 'none'}.`);
      }
      // Through a script file, the same as a chat command
      // ([D156](../../../SUMMARIZE.md#d156)). That was written for the chat tool
      // and this call site was left handing the command to the shell as an argv
      // entry — so the command-line ceiling it removed was still there for an
      // MCP peer, and an over-long command still died as `ENAMETOOLONG`. The
      // exposure is if anything larger here: an external model composes the
      // command, and nothing in this process bounds how long it may be.
      //
      // The shared root rather than a conversation directory, because an MCP
      // peer has no conversation — which is where Flow's own scripts sat before
      // runs were given a directory each. Named from `purpose` for the same
      // reason a chat script is; there is no round to number it by.
      const job = ctx.jobs.create({
        command,
        shell,
        origin: profile.origin ?? 'mcp',
        mode: typeof profile.mode === 'function' ? profile.mode() : (profile.mode ?? null),
        scriptDirectory: ctx.config?.flowScriptDirectory ?? null,
        scriptName: commandScriptName({ purpose }),
      });

      // Same omission the chat tool had: `create` decides, `start` spawns, and
      // a job allowed outright arrives RUNNING with nothing having started it.
      // Approval calls `start` itself; auto and allowlist do not, so without
      // this an allowed command hangs the peer's turn forever.
      if (job.state === STATE.RUNNING) ctx.jobs.start(job);

      if (job.state === STATE.DENIED) {
        return fail(
          job.reason === 'execution_disabled'
            ? 'Refused: shell execution is disabled for external clients. The user must enable it in AIDA.'
            : `Refused: ${job.reason}.`,
        );
      }

      // No shell on the machine at all. There is nothing here for a peer to
      // retry, so it is said plainly rather than reported as a command failure.
      if (job.state === STATE.FAILED) {
        return fail(`Refused: ${job.error}.`);
      }

      if (job.state === STATE.AWAITING_APPROVAL) {
        // Fail closed when nobody can answer. An approval request that no
        // human can see must not become an approval — §12.4.3.
        if (!ctx.bridge.connected) {
          ctx.jobs.decide(job.id, { approved: false, by: 'no_approver' });
          return fail(
            'Refused: this command needs the user\'s approval, but no AIDA front-end is connected to ask.',
          );
        }
        // Shown in Manage → MCP's "Waiting for your OK" (D613): nothing else
        // in the panel lists an MCP client's command, so without this it
        // waited unseen until the approval timed out.
        const done = ctx.mcpServer?.awaiting?.(job, { peer: profile.name, via: profile.via ?? null, purpose });
        const approved = await ctx.jobs.awaitDecision(job);
        done?.();
        if (!approved) return fail('The user declined to run this command.');
      }

      // `awaitCommandExit`: a visible job's console waits at a close prompt
      // long after the command is done, and a peer's turn must not wait on a
      // keypress. Everything reported below is final at `awaiting_close`.
      const result = await ctx.jobs.awaitCommandExit(job);
      const output = ctx.jobs.output(job).trim();
      return {
        content: [
          {
            type: 'text',
            text: [
              `job: ${job.id}`,
              `shell: ${job.shellLabel ?? job.shellId ?? 'unknown'}`,
              `exit code: ${result.exitCode ?? 'none'}`,
              result.truncated ? 'output truncated' : null,
              result.killed ? 'stopped before finishing' : null,
              '',
              output || '(no output)',
            ]
              .filter((l) => l !== null)
              .join('\n'),
          },
        ],
        isError: result.exitCode !== 0,
      };
    },
  );

  server.registerTool(
    'get_job_output',
    {
      title: 'Get job output',
      description: 'Read the current state and output of a command started by run_shell.',
      inputSchema: { job_id: z.string().describe('The job id returned by run_shell.') },
    },
    async ({ job_id: id }) => {
      const job = ctx.jobs.get(id);
      if (!job) return fail(`No job ${id}.`);
      const snap = ctx.jobs.snapshot(job);
      return ok(`state: ${snap.state}\nexit code: ${snap.exitCode ?? 'none'}\n\n${ctx.jobs.output(job) || '(no output)'}`);
    },
  );

  server.registerTool(
    'kill_job',
    {
      title: 'Kill job',
      description: 'Stop a running command started by run_shell.',
      inputSchema: { job_id: z.string() },
    },
    async ({ job_id: id }) => {
      const killed = ctx.jobs.kill(id);
      return killed ? ok(`Stopped ${id}.`) : fail(`Job ${id} is not running.`);
    },
  );
}

function registerBrowserTools(server, ctx) {
  /*
   * Over CDP, the same way the panel's Page and Tabs buttons read — not over
   * the extension bridge, which these tools used to need. That made them fail
   * in `aida mcp` over stdio, a process with no bridge of its own, and tied
   * them to an extension that has no other reason to read pages.
   */
  const viaBrowser = async (work, render) => {
    try {
      return ok(render(await work()));
    } catch (err) {
      // Browser tools are the ones that can be structurally unavailable —
      // no Chrome with a debug port. Say which, so a calling model stops
      // retrying something that cannot work right now.
      return fail(err.message ?? String(err));
    }
  };

  server.registerTool(
    'get_page_content',
    {
      title: 'Get page content',
      description:
        'Read the browser tab in front: URL, title, any selected text, and the readable page text. ' +
        'Requires Chrome running with a debug port, as the AIDA launcher starts it.',
      inputSchema: {},
    },
    () =>
      viaBrowser(() => ctx.browser.read({}), (p) =>
        [
          `url: ${p.url}`,
          `title: ${p.title}`,
          p.selection ? `\nselection:\n${p.selection}` : '',
          `\ntext${(p.chars ?? 0) > (p.text ?? '').length ? ' (truncated)' : ''}:\n${p.text ?? ''}`,
        ].join('\n'),
      ),
  );

  server.registerTool(
    'list_tabs',
    {
      title: 'List tabs',
      description:
        'List the open browser tabs; * marks a tab in front of its window. ' +
        'Requires Chrome running with a debug port, as the AIDA launcher starts it.',
      inputSchema: {},
    },
    () =>
      viaBrowser(() => ctx.browser.list({}), ({ tabs }) =>
        tabs.map((t) => `${t.focused || t.visible ? '*' : ' '} [${t.id}] ${t.title} — ${t.url}`).join('\n') || '(no tabs)',
      ),
  );

  server.registerTool(
    'open_url',
    {
      title: 'Open URL',
      description: 'Open an http(s) URL in a new browser tab.',
      inputSchema: { url: z.string().describe('An http or https URL.') },
    },
    ({ url }) => viaBrowser(() => ctx.browser.open({ url }), (t) => `Opened tab ${t.id}: ${t.url}`),
  );
}
