import { createServer } from 'node:http';

import { findCloudflared, installHint, runTunnel } from '../mcp/cloudflared.js';
import { hostnameProblem, newSecret, tokenProblem } from '../mcp/settings.js';
import { markTunnel } from '../middleware/remote.js';
import { hasPassword, passwordStatus } from '../web/password.js';
import { admit, sendLink } from './gate.js';
import { portProblem, readSettings, writeSettings } from './settings.js';

/**
 * Manage → Tunnel (D649): the web panel from anywhere, through Cloudflare.
 *
 * **Why not the agent's own port.** cloudflared runs on this PC and reaches
 * its origin over 127.0.0.1, where the agent takes a caller for this PC:
 * pairing, the bridge, the token. So the tunnels point at a listener of their
 * own, `127.0.0.1:<port>` (8790 by default), which hands each request to the
 * same app marked as another machine's (`markTunnel`), so it gets what a LAN
 * or Tailscale caller gets and no more.
 *
 * **Two locks.** The secret link first (`gate.js`): without its cookie every
 * address is a bare 404. Then the web panel's own password; a tunnel does not
 * start until one is set.
 *
 * Apart from Manage → MCP's tunnels: another listener, other secrets, another
 * file. The quick tunnel gets a new secret on every start; the named one keeps
 * its until "New secret", which also drops what came in with the old one.
 */

export const KINDS = ['quick', 'named'];
const ACTIVE = new Set(['starting', 'on']);
/** Long enough for the answer to "New secret" to go out through the tunnel it ends. */
const DROP_AFTER_MS = 500;
const wrongKind = { error: `The tunnel is one of ${KINDS.join(', ')}.` };

const mask = (token) => (token ? `••••${token.slice(-4)}` : '');

export function createPanelTunnel(ctx, {
  home,
  agentPort = 8787,
  findBinary = () => findCloudflared(),
  spawn = undefined,
  connectMs = undefined,
  announce = () => {},
  log = null,
} = {}) {
  let saved = readSettings(home);
  let app = null;
  const runs = { quick: null, named: null };
  const status = { quick: { state: 'off' }, named: { state: 'off' } };
  /** Open connections, by the tunnel that last used each. */
  const sockets = new Map();
  let listener = null;
  let listenerError = null;

  const save = () => writeSettings(home, saved);
  const changed = () => {
    try { announce(); } catch { /* nobody listening */ }
  };
  const active = (kind) => ACTIVE.has(status[kind].state);
  const secretOf = (kind) => (kind === 'quick' ? saved.quick.secret : saved.named?.secret) ?? null;
  /** A secret works only while its tunnel runs. */
  const secrets = () => Object.fromEntries(KINDS.map((kind) => [kind, active(kind) ? secretOf(kind) : null]));

  function drop(kind) {
    for (const [socket, of] of sockets) if (of === kind) socket.destroy();
  }

  function noteSocket(socket, kind) {
    if (!sockets.has(socket)) socket.once('close', () => sockets.delete(socket));
    if (kind || !sockets.has(socket)) sockets.set(socket, kind);
  }

  function handle(req, res) {
    const verdict = admit(req, { secrets: secrets(), token: ctx.token });
    if (!verdict || !app) {
      res.writeHead(404, { 'content-type': 'text/plain', 'cache-control': 'no-store', 'x-robots-tag': 'noindex' });
      return res.end();
    }
    if (verdict.link) {
      log?.info?.('tunnel_link_opened', { kind: verdict.kind });
      return sendLink(res, verdict.link);
    }
    noteSocket(req.socket, verdict.kind);
    markTunnel(req, verdict.kind);
    return app(req, res);
  }

  function upgrade(req, socket, head) {
    // Nobody else listens yet, and a reset with no listener ends the process.
    socket.on('error', () => socket.destroy());
    const verdict = admit(req, { secrets: secrets(), token: ctx.token });
    if (!verdict?.pass || !ctx.live) {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      return socket.destroy();
    }
    noteSocket(socket, verdict.kind);
    markTunnel(req, verdict.kind);
    return ctx.live.upgrade(req, socket, head);
  }

  async function openListener() {
    if (listener) return null;
    const { port } = saved;
    const server = createServer(handle);
    server.on('upgrade', upgrade);
    // An upload may take its time, as on the agent's own port.
    server.requestTimeout = 60 * 60_000;
    // cloudflared keeps idle connections for 90 s and reuses them; closed here
    // first, one could be dropped just as a request is put on it.
    server.keepAliveTimeout = 100_000;
    server.headersTimeout = 110_000;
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
    server.on('error', (err) => log?.warn?.('tunnel_listener_error', { message: err?.message }));
    listener = { server, port };
    listenerError = null;
    return null;
  }

  async function closeListener({ force = false } = {}) {
    if (!listener) return;
    if (!force && KINDS.some(active)) return;
    const { server } = listener;
    listener = null;
    const closed = new Promise((resolve) => server.close(() => resolve()));
    server.closeAllConnections?.();
    // An upgraded socket is no longer the server's to close.
    for (const socket of sockets.keys()) socket.destroy();
    await closed;
  }

  async function start(kind) {
    if (!KINDS.includes(kind)) return wrongKind;
    if (kind === 'named' && !saved.named) return { error: 'Fill in the token and the hostname first.' };
    if (!hasPassword(home)) return { error: 'Set the web panel\'s password first: the extension\'s Options page → Web access.' };
    if (active(kind)) return { ok: true };
    const bin = findBinary();
    if (!bin) return { error: 'cloudflared is not installed. Install it with the line shown, then press Start again.' };
    // Claimed before the wait below, so a second Start does not run a second one.
    status[kind] = { state: 'starting', lines: [] };
    const run = {};
    runs[kind] = run;
    const problem = await openListener();
    if (runs[kind] !== run) {
      // Stopped meanwhile: nothing needs the listener this one opened.
      await closeListener();
      return { ok: true };
    }
    if (problem) {
      runs[kind] = null;
      status[kind] = { state: 'error', error: problem };
      changed();
      return { error: problem };
    }
    if (kind === 'quick') {
      saved.quick = { secret: newSecret() };
      save();
    }
    const hostname = saved.named?.hostname;
    run.handle = runTunnel({
      bin,
      kind,
      port: listener.port,
      token: saved.named?.token ?? null,
      ...(spawn ? { spawn } : {}),
      ...(connectMs ? { connectMs } : {}),
      onState: (s) => {
        if (runs[kind] !== run) return;
        status[kind] = {
          state: s.state,
          base: kind === 'quick' ? s.url : `https://${hostname}`,
          error: s.error ?? null,
          lines: s.lines ?? [],
        };
        if (s.state === 'error' || s.state === 'off') {
          runs[kind] = null;
          drop(kind);
          closeListener().catch(() => {});
        }
        log?.info?.('tunnel', { kind, state: s.state });
        changed();
      },
    });
    changed();
    return { ok: true };
  }

  async function stop(kind) {
    if (!KINDS.includes(kind)) return wrongKind;
    const run = runs[kind];
    runs[kind] = null;
    run?.handle?.stop();
    status[kind] = { state: 'off' };
    drop(kind);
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
    return problems.length ? { ok: true, warning: problems.join(' ') } : { ok: true };
  }

  async function savePort(value) {
    const problem = portProblem(value, { agentPort, home });
    if (problem) return { error: problem };
    const port = Number(value);
    const moved = port !== saved.port;
    saved.port = port;
    save();
    if (moved) listenerError = null;
    const running = KINDS.filter(active);
    const done = moved && running.length ? await restart(running) : { ok: true };
    changed();
    return done;
  }

  async function saveNamed(body = {}) {
    const hostname = String(body.hostname ?? '').trim().toLowerCase();
    const problem = hostnameProblem(hostname);
    if (problem) return { error: problem };
    const typed = String(body.token ?? '').trim();
    const old = saved.named;
    if (!typed && !old) return { error: 'Paste the tunnel token Cloudflare shows for the tunnel.' };
    if (typed) {
      const bad = tokenProblem(typed);
      if (bad) return { error: bad };
    }
    const token = typed || old.token;
    const differs = !old || old.token !== token || old.hostname !== hostname;
    saved.named = { token, hostname, secret: old?.secret ?? newSecret() };
    save();
    const done = differs && active('named') ? await restart(['named']) : { ok: true };
    changed();
    return done;
  }

  async function removeNamed() {
    await stop('named');
    saved.named = null;
    save();
    changed();
    return { ok: true };
  }

  /** The named tunnel's: the old link, its cookies and its open connections end. */
  function renewSecret() {
    if (!saved.named) return { error: 'There is no named tunnel.' };
    saved.named.secret = newSecret();
    save();
    const old = [...sockets].filter(([, of]) => of === 'named').map(([socket]) => socket);
    setTimeout(() => { for (const socket of old) socket.destroy(); }, DROP_AFTER_MS).unref?.();
    changed();
    return { ok: true };
  }

  function tunnelView(kind) {
    const s = status[kind];
    const secret = secretOf(kind);
    return {
      state: s.state,
      url: s.state === 'on' && s.base && secret ? `${s.base}/open/${secret}` : null,
      error: s.error ?? null,
      lines: s.lines ?? [],
    };
  }

  function view() {
    const { named, port } = saved;
    const password = passwordStatus(home);
    return {
      port,
      password: { set: password.set, locked: password.locked },
      ownShell: ctx.config?.shellMode ?? 'off',
      cloudflared: { path: findBinary(), install: installHint() },
      listener: { port: listener?.port ?? null, error: listenerError },
      quick: tunnelView('quick'),
      named: named
        ? { ...tunnelView('named'), hostname: named.hostname, token: mask(named.token), service: `http://127.0.0.1:${port}` }
        : null,
    };
  }

  return {
    /** The app it hands requests to, from `createApp`. */
    serve(handler) { app = handler; },
    view,
    savePort,
    saveNamed,
    removeNamed,
    renewSecret,
    start,
    stop,
    stopAll,
    /** For tests: the port the listener is on, or null. */
    get listeningPort() { return listener?.port ?? null; },
  };
}
