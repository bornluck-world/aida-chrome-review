import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { STATE } from '../shell/jobs.js';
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

export function createMcpServer(ctx, { clientName } = {}) {
  const profile = peerProfile(ctx.config, clientName);
  const server = new McpServer({ name: 'aida', version: VERSION });

  log.info('mcp_session', { peer: profile.name, browserTools: profile.browserTools, shell: profile.shell });

  if (profile.shell) registerShellTools(server, ctx, profile);
  if (profile.browserTools) registerBrowserTools(server, ctx, profile);

  return { server, profile };
}

function registerShellTools(server, ctx, profile) {
  server.registerTool(
    'run_powershell',
    {
      title: 'Run PowerShell',
      description:
        'Run a PowerShell command on the user\'s machine and return its output. ' +
        'Subject to the user\'s execution policy: the command may require their ' +
        'approval before it runs, and may be refused. Long-running commands ' +
        'return a job id — poll get_job_output for the result.',
      inputSchema: {
        command: z.string().describe('The PowerShell command to run.'),
        purpose: z.string().optional().describe('One short sentence shown to the user with the approval prompt.'),
      },
    },
    async ({ command }) => {
      const job = ctx.jobs.create({ command, origin: 'mcp' });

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

      if (job.state === STATE.AWAITING_APPROVAL) {
        // Fail closed when nobody can answer. An approval request that no
        // human can see must not become an approval — §12.4.3.
        if (!ctx.bridge.connected) {
          ctx.jobs.decide(job.id, { approved: false, by: 'no_approver' });
          return fail(
            'Refused: this command needs the user\'s approval, but no AIDA front-end is connected to ask.',
          );
        }
        const approved = await ctx.jobs.awaitDecision(job);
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
      description: 'Read the current state and output of a command started by run_powershell.',
      inputSchema: { job_id: z.string().describe('The job id returned by run_powershell.') },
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
      description: 'Stop a running command started by run_powershell.',
      inputSchema: { job_id: z.string() },
    },
    async ({ job_id: id }) => {
      const killed = ctx.jobs.kill(id);
      return killed ? ok(`Stopped ${id}.`) : fail(`Job ${id} is not running.`);
    },
  );
}

function registerBrowserTools(server, ctx) {
  const viaBridge = async (method, params, render) => {
    try {
      return ok(render(await ctx.bridge.call(method, params)));
    } catch (err) {
      // Browser tools are the ones that can be structurally unavailable —
      // Chrome closed, extension not paired. Say which, so a calling model
      // stops retrying something that cannot work right now.
      return fail(err.message ?? String(err));
    }
  };

  server.registerTool(
    'get_page_content',
    {
      title: 'Get page content',
      description:
        'Read the active browser tab: URL, title, any selected text, and the readable page text. ' +
        'Requires Chrome to be running with the AIDA extension connected.',
      inputSchema: {},
    },
    () =>
      viaBridge('page.content', {}, (p) =>
        [
          `url: ${p.url}`,
          `title: ${p.title}`,
          p.selection ? `\nselection:\n${p.selection}` : '',
          `\ntext${p.truncated ? ' (truncated)' : ''}:\n${p.text}`,
        ].join('\n'),
      ),
  );

  server.registerTool(
    'list_tabs',
    {
      title: 'List tabs',
      description: 'List the open browser tabs. Requires Chrome running with the AIDA extension connected.',
      inputSchema: {},
    },
    () =>
      viaBridge('tabs.list', {}, (tabs) =>
        tabs.map((t) => `${t.active ? '*' : ' '} [${t.id}] ${t.title} — ${t.url}`).join('\n') || '(no tabs)',
      ),
  );

  server.registerTool(
    'open_url',
    {
      title: 'Open URL',
      description: 'Open an http(s) URL in a new browser tab.',
      inputSchema: { url: z.string().describe('An http or https URL.') },
    },
    ({ url }) => viaBridge('tabs.open', { url }, (t) => `Opened tab ${t.id}: ${t.url}`),
  );
}
