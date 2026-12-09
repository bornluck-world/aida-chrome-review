import { createServer } from 'node:http';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';

import { createMcpServer } from './server.js';
import { effectiveMode } from '../shell/policy.js';
import {
  SHELL_CHOICES, hostnameProblem, newSecret, portProblem, readSettings, tokenProblem, writeSettings,
} from './settings.js';
import { findCloudflared, installHint, runTunnel } from './cloudflared.js';

/**
 * Manage → MCP → "As MCP Server" (D613).
 *
 * **Why a listener of its own.** cloudflared runs on this PC and reaches its
 * origin over 127.0.0.1, and the agent decides "this PC" by the connection's
 * address (`remoteGuard`). Pointed at the agent's port, every request from the
 * internet would arrive as a local one: pairing, the bridge, `/exec`. So the
 * tunnels point here instead — `127.0.0.1:<port>`, answering
 * `/mcp/<secret>` (or `/mcp` with `Authorization: Bearer <secret>`) and a bare
 * 404 to everything else.
 *
 * **Plain JSON, no event stream.** Cloudflare's quick tunnels do not carry
 * server-sent events, so replies are JSON (`enableJsonResponse`) and the
 * optional GET stream is refused with 405, which MCP's HTTP transport allows.
 *
 * **One secret per tunnel.** A secret works only while its tunnel runs. The
 * quick tunnel gets a new one on every start (its address changes anyway);
 * the named tunnel keeps its until "New secret". A change to what a tunnel
 * client may use closes every tunnel session, so the next request starts a
 * new one with the tools as they are now.
 */

export const KINDS = ['quick', 'named'];
const MAX_BODY = 4 * 1024 * 1024;
const MAX_SESSIONS = 32;
const ACTIVE = new Set(['starting', 'on']);
const STDIO = fileURLToPath(new URL('./stdio.js', import.meta.url));

const same = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
};

const mask = (token) => (token ? `••••${token.slice(-4)}` : '');

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const parts = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error('too large'), { status: 413 }));
        req.destroy();
        return;
      }
      parts.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(parts).toString('utf8')));
    req.on('error', reject);
  });
}

function reply(res, status, body = null, headers = {}) {
  if (res.headersSent) return;
  res.writeHead(status, { 'content-type': body === null ? 'text/plain' : 'application/json', ...headers });
  res.end(body === null ? '' : JSON.stringify(body));
}

export function createMcpServerManager(ctx, {
  home,
  agentPort = 8787,
  findBinary = () => findCloudflared(),
  spawn = undefined,
  connectMs = undefined,
  announce = () => {},
  log = null,
} = {}) {
  let saved = readSettings(home);
  const runs = { quick: null, named: null };
  const status = { quick: { state: 'off' }, named: { state: 'off' } };
  let listener = null;
  let listenerError = null;
  const sessions = new Map();
  const waiting = new Map();

  const save = () => writeSettings(home, saved);
  const changed = () => {
    try { announce(); } catch { /* nobody listening */ }
  };
  const active = (kind) => ACTIVE.has(status[kind].state);

  /** The tunnel a presented secret belongs to, among those running. */
  function kindFor(secret) {
    if (!secret) return null;
    if (active('quick') && saved.tunnel.quick.secret && same(secret, saved.tunnel.quick.secret)) return 'quick';
    if (active('named') && saved.tunnel.named?.secret && same(secret, saved.tunnel.named.secret)) return 'named';
    return null;
  }

  function profileFor(kind) {
    return {
      name: `tunnel-${kind}`,
      via: kind,
      origin: 'tunnel',
      browserTools: saved.tunnel.browserTools,
      shell: saved.tunnel.shell !== 'off',
      // Read at each call: a change in the tab applies to the next command.
      mode: () => saved.tunnel.shell,
    };
  }

  function closeSessions(kind = null) {
    for (const [id, entry] of sessions) {
      if (kind && entry.kind !== kind) continue;
      sessions.delete(id);
      entry.transport.close?.().catch?.(() => {});
    }
  }

  function trimSessions() {
    if (sessions.size <= MAX_SESSIONS) return;
    const oldest = [...sessions.entries()].sort((a, b) => a[1].used - b[1].used);
    for (const [id, entry] of oldest.slice(0, sessions.size - MAX_SESSIONS)) {
      sessions.delete(id);
      entry.transport.close?.().catch?.(() => {});
    }
  }

  async function handle(req, res) {
    const path = new URL(req.url, 'http://tunnel').pathname;
    const match = path.match(/^\/mcp(?:\/([A-Za-z0-9_-]{16,128}))?\/?$/);
    const bearer = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? '')?.[1] ?? null;
    const kind = match ? kindFor(match[1] ?? bearer) : null;
    if (!kind) return reply(res, 404);
    if (req.method === 'GET') return reply(res, 405, null, { allow: 'POST, DELETE' });
    if (req.method !== 'POST' && req.method !== 'DELETE') return reply(res, 405, null, { allow: 'POST, DELETE' });
    if (req.headers['content-encoding']) return reply(res, 415);

    let body;
    if (req.method === 'POST') {
      try {
        body = JSON.parse(await readBody(req));
      } catch (err) {
        if (err?.status === 413) return reply(res, 413);
        return reply(res, 400, { jsonrpc: '2.0', error: { code: -32700, message: 'Parse error' }, id: null });
      }
    }

    const sessionId = req.headers['mcp-session-id'];
    let entry = sessionId ? sessions.get(sessionId) : null;
    if (sessionId && (!entry || entry.kind !== kind)) {
      return reply(res, 404, { jsonrpc: '2.0', error: { code: -32001, message: 'Session not found' }, id: null });
    }
    if (!entry) {
      const { server } = createMcpServer(ctx, { profile: profileFor(kind) });
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        enableJsonResponse: true,
        onsessioninitialized: (id) => {
          sessions.set(id, { transport, server, kind, used: Date.now() });
          trimSessions();
        },
      });
      transport.onclose = () => {
        if (transport.sessionId) sessions.delete(transport.sessionId);
      };
      await server.connect(transport);
      entry = { transport };
    } else {
      entry.used = Date.now();
    }
    await entry.transport.handleRequest(req, res, body);
  }

  async function openListener() {
    if (listener) return null;
    const port = saved.tunnel.port;
    const server = createServer((req, res) => {
      handle(req, res).catch((err) => {
        log?.warn?.('mcp_tunnel_request_failed', { message: err?.message });
        reply(res, 500);
      });
    });
    server.headersTimeout = 30_000;
    server.requestTimeout = 10 * 60_000;
    try {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => {
          server.off('error', reject);
          resolve();
        });
      });
    } catch (err) {
      listenerError = err?.code === 'EADDRINUSE'
        ? `Port ${port} is in use: choose another port.`
        : `Could not listen on 127.0.0.1:${port}: ${err?.message ?? err}`;
      return listenerError;
    }
    listener = { server, port };
    listenerError = null;
    return null;
  }

  async function closeListener({ force = false } = {}) {
    if (!listener) return;
    if (!force && KINDS.some(active)) return;
    const { server } = listener;
    listener = null;
    closeSessions();
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(() => resolve()));
  }

  async function start(kind) {
    if (!KINDS.includes(kind)) return { error: `The tunnel is one of ${KINDS.join(', ')}.` };
    if (kind === 'named' && !saved.tunnel.named) return { error: 'Fill in the token and the hostname first.' };
    if (active(kind)) return { ok: true };
    const bin = findBinary();
    if (!bin) return { error: 'cloudflared is not installed. Install it with the line shown, then press Start again.' };
    const problem = await openListener();
    if (problem) {
      status[kind] = { state: 'error', error: problem };
      changed();
      return { error: problem };
    }
    if (kind === 'quick') {
      saved.tunnel.quick.secret = newSecret();
      save();
    }
    closeSessions(kind);
    const run = {};
    runs[kind] = run;
    status[kind] = { state: 'starting', lines: [] };
    run.handle = runTunnel({
      bin,
      kind,
      port: listener.port,
      token: saved.tunnel.named?.token ?? null,
      ...(spawn ? { spawn } : {}),
      ...(connectMs ? { connectMs } : {}),
      onState: (s) => {
        if (runs[kind] !== run) return;
        status[kind] = {
          state: s.state,
          base: kind === 'quick' ? s.url : `https://${saved.tunnel.named?.hostname}`,
          error: s.error ?? null,
          lines: s.lines ?? [],
        };
        if (s.state === 'error' || s.state === 'off') {
          runs[kind] = null;
          closeSessions(kind);
          closeListener().catch(() => {});
        }
        log?.info?.('mcp_tunnel', { kind, state: s.state });
        changed();
      },
    });
    changed();
    return { ok: true };
  }

  async function stop(kind) {
    if (!KINDS.includes(kind)) return { error: `The tunnel is one of ${KINDS.join(', ')}.` };
    const run = runs[kind];
    runs[kind] = null;
    run?.handle?.stop();
    status[kind] = { state: 'off' };
    closeSessions(kind);
    await closeListener();
    changed();
    return { ok: true };
  }

  async function stopAll() {
    for (const kind of KINDS) {
      const run = runs[kind];
      runs[kind] = null;
      run?.handle?.stop();
      status[kind] = { state: 'off' };
    }
    await closeListener({ force: true });
  }

  /** Stop what runs, then start it again: a new port, a new token or hostname. */
  async function restart(kinds) {
    for (const kind of kinds) await stop(kind);
    const problems = [];
    for (const kind of kinds) {
      const done = await start(kind);
      if (done.error) problems.push(done.error);
    }
    return problems;
  }

  function saveLocal(body = {}) {
    if (typeof body.enabled !== 'boolean') return { error: 'enabled is true or false.' };
    saved.local.enabled = body.enabled;
    save();
    changed();
    return { ok: true };
  }

  async function saveTunnel(body = {}) {
    const next = { ...saved.tunnel };
    if (body.port !== undefined) {
      const problem = portProblem(body.port, agentPort);
      if (problem) return { error: problem };
      next.port = Number(body.port);
    }
    if (body.browserTools !== undefined) {
      if (typeof body.browserTools !== 'boolean') return { error: 'browserTools is true or false.' };
      next.browserTools = body.browserTools;
    }
    if (body.shell !== undefined) {
      if (!SHELL_CHOICES.includes(body.shell)) return { error: `shell is one of ${SHELL_CHOICES.join(', ')}.` };
      next.shell = body.shell;
    }
    const moved = next.port !== saved.tunnel.port;
    const running = KINDS.filter(active);
    saved.tunnel = next;
    save();
    // What a tunnel client may use changed: its sessions start again, so the
    // tool list it holds is the one that applies.
    closeSessions();
    let problems = [];
    if (moved && running.length) {
      await closeListener({ force: true });
      problems = await restart(running);
    }
    changed();
    return problems.length ? { ok: true, warning: problems.join(' ') } : { ok: true };
  }

  async function saveNamed(body = {}) {
    const hostname = String(body.hostname ?? '').trim().toLowerCase();
    const problem = hostnameProblem(hostname);
    if (problem) return { error: problem };
    const typed = String(body.token ?? '').trim();
    const old = saved.tunnel.named;
    if (!typed && !old) return { error: 'Paste the tunnel token Cloudflare shows for the tunnel.' };
    if (typed) {
      const bad = tokenProblem(typed);
      if (bad) return { error: bad };
    }
    const token = typed || old.token;
    const differs = !old || old.token !== token || old.hostname !== hostname;
    saved.tunnel.named = { token, hostname, secret: old?.secret ?? newSecret() };
    save();
    let problems = [];
    if (differs && active('named')) problems = await restart(['named']);
    changed();
    return problems.length ? { ok: true, warning: problems.join(' ') } : { ok: true };
  }

  async function removeNamed() {
    await stop('named');
    saved.tunnel.named = null;
    save();
    changed();
    return { ok: true };
  }

  function renewSecret(kind) {
    if (kind !== 'named') return { error: 'The quick tunnel gets a new secret every time it starts.' };
    if (!saved.tunnel.named) return { error: 'There is no named tunnel.' };
    saved.tunnel.named.secret = newSecret();
    save();
    closeSessions('named');
    changed();
    return { ok: true };
  }

  /** An MCP client's command waiting for the user (D613); the returned call clears it. */
  function awaiting(job, { peer = null, via = null, purpose = '' } = {}) {
    waiting.set(job.id, {
      jobId: job.id,
      command: job.command,
      shell: job.shellLabel ?? job.shellId ?? null,
      peer,
      via,
      purpose: purpose || null,
      at: Date.now(),
    });
    changed();
    return () => {
      if (waiting.delete(job.id)) changed();
    };
  }

  function localEnabled() {
    return saved.local.enabled ?? ctx.config?.mcp?.enabled === true;
  }

  function tunnelView(kind, { isLocal }) {
    const s = status[kind];
    const secret = kind === 'quick' ? saved.tunnel.quick.secret : saved.tunnel.named?.secret;
    const url = isLocal && s.state === 'on' && s.base && secret ? `${s.base}/mcp/${secret}` : null;
    return {
      state: s.state,
      url,
      claudeCode: url ? `claude mcp add --transport http aida ${url}` : null,
      error: s.error ?? null,
      lines: isLocal ? (s.lines ?? []) : [],
    };
  }

  function view({ local: isLocal = true } = {}) {
    const bin = findBinary();
    const named = saved.tunnel.named;
    return {
      isLocal,
      local: {
        enabled: localEnabled(),
        http: `http://127.0.0.1:${agentPort}/mcp`,
        stdio: `node "${STDIO}"`,
        claudeCode: `claude mcp add aida -- node "${STDIO}"`,
      },
      tunnel: {
        port: saved.tunnel.port,
        browserTools: saved.tunnel.browserTools,
        shell: saved.tunnel.shell,
        ownShell: ctx.config?.shellMode ?? 'off',
        effectiveShell: effectiveMode(ctx.config ?? {}, 'tunnel', saved.tunnel.shell),
        cloudflared: { path: isLocal ? bin : (bin ? 'installed' : null), install: installHint() },
        listener: { port: listener?.port ?? null, error: listenerError },
        quick: tunnelView('quick', { isLocal }),
        named: named
          ? { ...tunnelView('named', { isLocal }), hostname: named.hostname, token: mask(named.token), service: `http://127.0.0.1:${saved.tunnel.port}` }
          : null,
      },
      waiting: [...waiting.values()].filter((w) => {
        const job = ctx.jobs?.get?.(w.jobId);
        return !job || job.state === 'awaiting_approval';
      }),
    };
  }

  return {
    view,
    localEnabled,
    saveLocal,
    saveTunnel,
    saveNamed,
    removeNamed,
    renewSecret,
    start,
    stop,
    stopAll,
    awaiting,
    /** For tests: the port the listener is on, or null. */
    get listeningPort() { return listener?.port ?? null; },
  };
}
