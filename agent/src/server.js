import { gatewayRoutes } from './routes/gateway.js';
import express from 'express';
import { hostname } from 'node:os';
import { healthRoutes } from './routes/health.js';
import { pairRoutes } from './routes/pair.js';
import { chatRoutes, compactStoredSession, fitForModel, fitOf, runChatTurn, validateBody } from './routes/chat.js';
import { providerRoutes } from './routes/providers.js';
import { keyRoutes } from './routes/keys.js';
import { panelRoutes } from './routes/panel.js';
import { requireAuth } from './middleware/auth.js';
import { originGuard } from './middleware/origin.js';
import { notFound, errorHandler } from './middleware/errors.js';
import { execRoutes } from './routes/exec.js';
import { readPairedOrigins, ensureToken, PairingWindow } from './token.js';
import { createRegistry } from './providers/index.js';
import { ensureKeyFiles } from './providers/keys.js';
import { createSessionStore } from './sessions/store.js';
import { createWsServer } from './ws/server.js';
import { sessionRoutes } from './routes/sessions.js';
import { createBrowserTabs } from './browser/tabs.js';
import { createDesktopCapture } from './desktop/capture.js';
import { createFilePicker } from './desktop/pick.js';
import { browserRoutes } from './routes/browser.js';
import { fileRoutes } from './routes/files.js';
import { boardRoutes } from './routes/boards.js';
import { uploadRoutes } from './routes/uploads.js';
import { desktopRoutes } from './routes/desktop.js';
import { policyRoutes } from './routes/policy.js';
import { loadSkills } from './skills/index.js';
import { resolveShells } from './shell/resolve.js';
import { createPolicy } from './shell/policy.js';
import { gzipJson } from './web/gzip.js';
import { createAudit } from './shell/audit.js';
import { createJobs } from './shell/jobs.js';
import { createTurns } from './chat/turns.js';
import { createCompactions } from './chat/compactions.js';
import { createKeepAwake } from './desktop/awake.js';
import { createWeb } from './web/routes.js';
import { remoteGuard } from './middleware/remote.js';
import { bridgeRoutes } from './routes/bridge.js';
import { createBridge } from './mcp/bridge.js';
import { mcpHttpRoutes } from './mcp/http.js';
import { relayRoutes } from './routes/relay.js';
import { createRelay } from './relay/relay.js';
import { createRelayTransport } from './relay/transport.js';
import { createFlow } from './flow/flow.js';
import { flowRoutes } from './routes/flow.js';
import { createSubs } from './subs/index.js';
import { subsRoutes, subsCallbackRoutes } from './routes/subs.js';
import { createScheduler } from './chat/scheduler.js';
import { createAgentQueue } from './chat/agent-queue.js';
import { schedulerRoutes } from './routes/scheduler.js';
import { createLimitsRefresher } from './subs/refresh.js';
import { manageRoutes } from './routes/manage.js';
import { electronPageRoutes, debugPortRoutes } from './routes/electron.js';
import { createElectronSockets } from './electron/debug.js';
import { moveFromConfig } from './electron/apps.js';
import { apiRoutes } from './routes/api.js';
import { netProxyRoutes } from './routes/net-proxy.js';
import { createNetProxy } from './net/index.js';
import { mcpServerRoutes } from './routes/mcp-server.js';
import { createMcpServerManager } from './mcp/tunnels.js';
import { tunnelRoutes } from './routes/tunnel.js';
import { createPanelTunnel } from './tunnel/index.js';
import { log } from './logger.js';

export const VERSION = '0.0.1';

/**
 * Build the request context. Kept separate from listening so tests can drive
 * the app in-process without binding a port.
 */
/**
 * @param {{ pairing?: object, shells?: object }} deps
 *   `shells` is injectable so tests can describe a machine rather than being
 *   run on one — a suite that only passes where PowerShell happens to be
 *   installed is a suite that tests the developer's laptop.
 */
export function createContext(config, { pairing, shells, peerAddress, firewall, mcpServer: mcpServerOptions = {}, tunnel: tunnelOptions = {} } = {}) {
  let paired = readPairedOrigins(config.home);
  // The web panel is served from the agent's own origin, so it is same-origin
  // by construction — and `originGuard` now says so for any address it is
  // opened at. These two stay listed so the allowlist still names the
  // loopback forms explicitly rather than leaning on that rule alone.
  const portalOrigins = [`http://127.0.0.1:${config.port}`, `http://localhost:${config.port}`];

  // Probing for a shell costs a process spawn, so skip it when execution is
  // disabled everywhere — which is the default, and the common case in tests.
  const shellEnabled =
    config.shellMode !== 'off' || config.mcpShellMode !== 'off' || config.webShellMode !== 'off';
  // Every shell this machine has, probed once. `config.defaultShell` is a
  // request rather than an override: naming a shell that is not installed must
  // not leave the machine with none at all.
  const resolvedShells = shells !== undefined
    ? shells
    : resolveShells({ preferred: config.defaultShell ?? null, probeShells: shellEnabled });

  const policy = createPolicy(config);
  const audit = createAudit(config.home);

  // The Antigravity subscription is a provider whether or not it is signed in:
  // seeded here so its models can share the Chat dropdown, and told which
  // `.aida` to read the connection and selection from. Usability is live — the
  // adapter reads the store on every list — so connecting on the Subs tab makes
  // its models appear without a restart. A `model` a person already picked
  // (persisted to config.json by the Chat picker) is carried through.
  config.providers = { ...(config.providers ?? {}) };
  config.providers.antigravity = { type: 'antigravity', ...config.providers.antigravity, home: config.home };
  config.providers['antigravity-cli'] = { type: 'antigravity-cli', ...config.providers['antigravity-cli'], home: config.home };
  config.providers.codex = { type: 'codex', ...config.providers.codex, home: config.home };
  config.providers.claude = { type: 'claude', ...config.providers.claude, home: config.home };

  // A named, empty slot per hosted provider, so "where does the key go?" is
  // answered by a file that is already there. Created before the registry so a
  // key written into one at any point is picked up ([D90](../../SUMMARIZE.md)).
  // No `home` argument on purpose: every other key operation — read, save,
  // status — defaults to `aidaHome()`, and a slot created somewhere other than
  // where the key is read from would be worse than no slot at all.
  ensureKeyFiles(
    Object.entries(config.providers ?? {})
      .filter(([, entry]) => entry?.type === 'openai-compat' || entry?.type === 'anthropic')
      .map(([name]) => name),
  );

  // Built before the context so the turn registry can be handed it: a turn has
  // to be able to pause a pending approval when its last reader leaves.
  const jobs = createJobs({ config, policy, audit, shells: resolvedShells });
  const awake = createKeepAwake();

  const ctx = {
    version: VERSION,
    config,
    token: ensureToken(config.home),
    pairing: pairing ?? new PairingWindow({ windowMinutes: config.pairingWindowMinutes }),
    providers: createRegistry(config),
    // Read once at startup, like config. A malformed skill is recorded in
    // `broken` and skipped rather than throwing, so one bad folder cannot stop
    // the agent from serving everything else.
    skills: loadSkills(),
    // Conversations, their settings and their memory. Read from disk once, the
    // same as config and skills — and for the same reason a session exists at
    // all: an MV3 worker is restarted constantly, so nothing that has to
    // outlive a page can live in the panel.
    sessions: createSessionStore({ home: config.home }),
    // Subscriptions signed into rather than configured: their models and quota
    // come back from the provider. The store side is stateless files under
    // `.aida/subs/`, so the registry only needs the merged config.
    subs: createSubs(config),
    // Tabs read through the debug port instead of through `<all_urls>`. Also
    // the only way to see a *second* browser's tabs, which an extension cannot.
    browser: createBrowserTabs(config),
    // Screens rather than pages. A panel action only — it is not in
    // `toolsFor`, and no model can reach it.
    desktop: createDesktopCapture({ shells: resolvedShells }),
    // The machine's own file dialog. A panel action too, and for a stronger
    // reason than capture's: a browser cannot learn a path at all, so this is
    // the only way Attach can name a file the shell will be able to read.
    picker: createFilePicker({ shells: resolvedShells }),
    // What this machine can run. `powershell` is kept beside it because two
    // callers still mean PowerShell specifically rather than "a shell", and
    // collapsing them would make that distinction unsayable.
    shells: resolvedShells,
    powershell: resolvedShells.found?.powershell ?? null,
    policy,
    audit,
    jobs,
    // Chat turns, which own their own loop. Kept apart from `jobs` on purpose:
    // one turn's tool calls each become a shell job, so a single key for both
    // would make "which id is this" unanswerable in a log line.
    //
    // It is given the job registry because a turn with a command awaiting
    // approval and no reader has to park it — nothing may run unattended that
    // needed a human, whatever else a detached turn is allowed to do.
    // Every device hears a turn start and end, for Manage's running dot.
    turns: createTurns({
      jobs,
      awake,
      onChange: (sessionId) => {
        ctx.live?.announceActivity?.(sessionId, 'turn');
        // A turn ending may free a conversation for its queue (D459).
        ctx.agentQueue?.wake?.();
      },
      // Stop on a conversation stops its agents' running tasks and pauses the rest (D570).
      onStop: (sessionId, { by }) => ctx.agentQueue?.stopFor?.(sessionId, { by }),
    }),
    // Which conversations are being compacted. On the context because two
    // routes need it: `/chat/compact` holds one while it runs, and the
    // session sync route answers with it so a device that was not connected
    // when it started still finds the conversation locked (D236).
    compactions: createCompactions(),
    // The agent's own hold on the machine. `chrome.power` needs a browser, and
    // a turn that outlives Chrome has none — so a run left going overnight was
    // being slept underneath with nothing on the record to say so.
    awake,
    bridge: createBridge(),
    allowedOrigins: () => [...paired, ...portalOrigins],
    pairedOrigins: () => paired,
    refreshOrigins: () => {
      paired = readPairedOrigins(config.home);
      return paired;
    },
  };

  // The relay speaks one interface; how each peer is reached is config.
  const relayTransport = createRelayTransport(config, { bridge: ctx.bridge });
  ctx.relayTransport = relayTransport;
  ctx.relay = createRelay({ bridge: relayTransport, config, skills: ctx.skills });
  ctx.flow = createFlow({ transport: ctx.bridge, jobs: ctx.jobs, config, skills: ctx.skills, shells: resolvedShells });
  ctx.web = createWeb(ctx);
  /**
   * Chat's second transport, and the rooms that keep two devices in step.
   *
   * Built here so the whole context has it — the session routes announce a
   * transcript change through it — but it is not connected to anything until
   * `attach()` is handed the listening server in `index.js`. An in-process
   * test therefore has `admit` and `announce` without opening a port.
   */
  ctx.live = createWsServer(ctx, { peerAddress });
  // `/electron/<port>`'s socket (D503), handed its upgrades by `ctx.live`.
  ctx.electron = createElectronSockets(ctx, { peerAddress });
  // D503 kept the ports in config.json; they live in .aida now (D505).
  if (Array.isArray(config.electronPorts)) moveFromConfig({ home: config.home, configFile: config.configFile, ports: config.electronPorts });
  /**
   * Scheduled tasks, sent into their conversations by the agent rather than
   * by a panel. Built here, after the sessions, the providers and the live
   * announcer it uses, and **not started**: `index.js` starts the loop once
   * the agent is listening, so an in-process test has the routes and steps
   * the loop itself, one tick at a time.
   */
  /**
   * A subscription's saved model list, fetched again when a ticked model has
   * no entry in it (D307), so a model the backend added later gets its Fast
   * switch and its context without a trip to the Subs tab.
   */
  ctx.subLimits = createLimitsRefresher(ctx);
  // A conversation compacted first when its next request no longer fits the
  // model (D467), for the turns no panel drives: scheduled, agents', the API's.
  ctx.fitForModel = (session, provider, model, options) => fitForModel(ctx, session, provider, model, options);
  // Only measured (D591): whether a message the queue holds fits now.
  ctx.fitOf = (session, provider, model) => fitOf(ctx, session, provider, model);
  ctx.scheduler = createScheduler(ctx, {
    runTurn: (options) => runChatTurn(ctx, options),
    validate: validateBody,
    // A conversation a scheduled prompt filled is compacted here (D394).
    compact: (id, options) => compactStoredSession(ctx, id, options),
  });
  /**
   * Queued agent tasks and the answers they send back (D459). Built here and
   * started by `index.js`, like the scheduler; it is also woken by every turn
   * ending, hold or summary ending, and every change to a queue, which is
   * all an in-process test needs.
   */
  ctx.agentQueue = createAgentQueue(ctx, {
    runTurn: (options) => runChatTurn(ctx, options),
    validate: validateBody,
    compact: (id, options) => compactStoredSession(ctx, id, options),
  });
  /**
   * Manage → Net Proxy (D588): Outgoing put into effect here, before any
   * request is made (the `fetch` wrapper is installed and its settings
   * applied); Incoming started by `index.js` once the agent listens. The
   * firewall's commands go through `firewall`, which tests replace.
   */
  ctx.net = createNetProxy({
    home: config.home,
    log,
    announce: () => ctx.live?.announceActivity?.('net-proxy', 'net-proxy'),
    agentPort: config.port,
    ...(firewall ? { firewall } : {}),
  });
  /**
   * Manage → MCP → "As MCP Server" (D613): the local switch, and the
   * Cloudflare tunnels with the MCP-only listener they point at. Nothing
   * starts here; a tunnel runs only once Start is pressed, and stops with the
   * agent. Tests pass a fake cloudflared through `mcpServer`.
   */
  ctx.mcpServer = createMcpServerManager(ctx, {
    home: config.home,
    agentPort: config.port,
    log,
    announce: () => ctx.live?.announceActivity?.('mcp-server', 'mcp-server'),
    ...mcpServerOptions,
  });
  /**
   * Manage → Tunnel (D649): the web panel through Cloudflare, on a listener
   * of its own that treats every caller as another machine. Apart from the
   * MCP tunnels above; the same rule, that nothing starts until Start is
   * pressed. `createApp` hands it the app it serves.
   */
  ctx.tunnel = createPanelTunnel(ctx, {
    home: config.home,
    agentPort: config.port,
    log,
    announce: () => ctx.live?.announceActivity?.('tunnel', 'tunnel'),
    ...tunnelOptions,
  });
  // Tests connect over loopback and describe a network caller through this;
  // production never passes it and the socket decides.
  ctx.peerAddress = peerAddress;
  return ctx;
}

export function createApp(ctx) {
  const app = express();
  app.disable('x-powered-by');
  // No body-size limit: a Flow reply carrying a long plan is one JSON body, and
  // a cap here rejects it as a bare 413 that surfaces as an opaque bridge
  // failure rather than anything the model can act on.
  //
  // `limit` must be passed explicitly — **omitting it does not remove it**,
  // body-parser falls back to its own 100kb default, which is stricter than the
  // 1mb this replaces.
  //
  // The cost, accepted deliberately: this parser runs before the auth
  // middleware below, so any local process can make the agent buffer an
  // arbitrarily large body. That is a memory-exhaustion foot-gun on a loopback
  // port. It is tolerable here because the port is single-user and loopback-only
  // (§6.1), and it is the price of not truncating the thing Flow exists to move.
  // A network caller (with `host: "0.0.0.0"`) reaches the web panel and nothing
  // else. First, so nothing below — not even body parsing — runs for a request
  // it refuses.
  app.use(remoteGuard(ctx, ctx.peerAddress ? { peerAddress: ctx.peerAddress } : {}));
  // Nothing served here is meant to be framed: the panel is a page of buttons
  // that approve commands, which is the exact target clickjacking is for.
  app.use((req, res, next) => {
    // One exception (D441): the panel's chat-only view, framed by the agent's
    // own drawboard page and nothing else, so no other site can frame it.
    const boardChat = req.method === 'GET' && req.path === '/' && req.query?.embed === 'board';
    res.setHeader('Content-Security-Policy', boardChat ? "frame-ancestors 'self'" : "frame-ancestors 'none'");
    res.setHeader('X-Frame-Options', boardChat ? 'SAMEORIGIN' : 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });
  // `inflate: false`: a compressed body (`Content-Encoding: br`, `gzip`,
  // `deflate`) is refused with 415 rather than decompressed. Nothing AIDA ships
  // sends one, and this parser runs before every password and token check, so
  // inflating here put Node's Brotli decoder in front of anyone who can reach
  // the port — CVE-2026-111497 was an out-of-bounds write in that decoder.
  app.use(express.json({ limit: Infinity, inflate: false }));
  // What goes out is gzipped to a client that takes it (D480); what comes in
  // is still never inflated, above.
  app.use(gzipJson());

  // Public: no token yet by definition.
  app.use(ctx.web.router);
  // An app's DevTools (D503): opened by navigating, so on the web session,
  // which it checks itself, as the panel's pages do.
  app.use(electronPageRoutes(ctx));
  app.use(healthRoutes(ctx));
  app.use(pairRoutes(ctx));
  // The OAuth callback carries no bearer token — it is Google's browser
  // redirect — so it is public like the pairing routes it sits beside.
  app.use(subsCallbackRoutes(ctx));
  // The chat API answers to the aida password, not to a paired origin or the
  // token, so it sits out here and checks the password itself.
  app.use(apiRoutes(ctx));
  // A download link from Manage → Files: the single-use ticket in its path
  // is the credential, since a navigation cannot carry the bearer token.
  const uploads = uploadRoutes(ctx);
  app.use(uploads.publicRouter);

  // Everything below requires a paired origin *and* a valid token. Order
  // matters — reject an unknown origin before doing any token work.
  app.use(originGuard(ctx));
  app.use(requireAuth(ctx));
  app.use(gatewayRoutes(ctx));
  app.use(ctx.web.tokenRouter);

  app.get('/whoami', (req, res) => {
    res.json({
      ok: true,
      origin: req.aidaOrigin,
      // The computer the agent runs on, for the panel's wordmark: with the
      // web panel open on a phone, which PC is answering is the first thing
      // worth knowing. Here rather than on `/health`, which answers anyone.
      machine: hostname(),
      shellMode: ctx.config.shellMode,
      webShellMode: ctx.config.webShellMode,
      visiblePowerShell: ctx.config.visiblePowerShell,
      flowKeepAwake: ctx.config.flowKeepAwake,
      flowResultAsFile: ctx.config.flowResultAsFile,
      flowScriptDirectory: ctx.config.flowScriptDirectory,
    });
  });
  app.use(providerRoutes(ctx));
  app.use(keyRoutes(ctx));
  app.use(panelRoutes(ctx));
  app.use(sessionRoutes(ctx));
  app.use(schedulerRoutes(ctx));
  app.use(manageRoutes(ctx));
  app.use(debugPortRoutes(ctx));
  app.use(netProxyRoutes(ctx));
  app.use(mcpServerRoutes(ctx));
  app.use(tunnelRoutes(ctx));
  app.use(browserRoutes(ctx));
  app.use(fileRoutes(ctx, { issueLink: uploads.issueLink }));
  app.use(boardRoutes(ctx));
  app.use(uploads.router);
  app.use(desktopRoutes(ctx));
  app.use(policyRoutes(ctx));
  app.use(chatRoutes(ctx));
  app.use(execRoutes(ctx));
  app.use(bridgeRoutes(ctx));
  app.use(mcpHttpRoutes(ctx));
  app.use(relayRoutes(ctx));
  app.use(flowRoutes(ctx));
  app.use(subsRoutes(ctx));

  app.use(notFound);
  app.use(errorHandler());

  ctx.tunnel?.serve(app);
  return app;
}
