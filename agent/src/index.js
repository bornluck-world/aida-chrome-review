import { aidaHome, loadConfig } from './config.js';
import { createApp, createContext, VERSION } from './server.js';
import { reportAccelerators } from './providers/accelerators.js';
import { refreshApiCatalog } from './providers/api-catalog.js';
import { log } from './logger.js';
import { hasPassword } from './web/password.js';
import { webPanelUrls } from './web/urls.js';
import { reapLeftovers } from './agy/run.js';
import { moveOlderAll } from './chat/move-older.js';

function banner(ctx) {
  const { host, port, home, shellMode } = ctx.config;
  const mins = Math.round((ctx.pairing.expiresAt - Date.now()) / 60_000);

  log.print('');
  log.print(`  AIDA agent ${VERSION}`);
  log.print(`  http://${host}:${port}   state: ${home}`);
  log.print(`  shell: ${shellMode}${shellMode === 'off' ? '  (set AIDA_SHELL_MODE=approve to enable)' : ''}`);
  log.print('');
  const passwordSet = hasPassword(home);
  log.print(`  Web panel${passwordSet ? '' : ' (locked: NO PASSWORD SET, set one in the extension Options > Web access)'}:`);
  for (const { url, label } of webPanelUrls(ctx.config)) log.print(`      ${url}   ${label}`);
  if (host === '0.0.0.0') {
    log.print('  Listening on every interface. Network callers reach the web panel only.');
    if (!passwordSet) log.print('  WARNING: NO WEB PASSWORD. The panel is locked until one is set.');
  }
  log.print('');
  // Must be pairedOrigins, not allowedOrigins — the latter always contains
  // the portal's own loopback aliases, so using it makes a fresh install look
  // paired and silently withholds the pairing code.
  const paired = ctx.pairedOrigins();
  if (paired.length) {
    log.print(`  paired with ${paired.length} front-end(s)`);
    log.print(`  Pairing code (if you need to re-pair): ${ctx.pairing.code}`);
  } else {
    log.print('  Not paired yet. Open the AIDA extension options and enter:');
    log.print('');
    log.print(`      ${ctx.pairing.code}`);
    log.print('');
    log.print(`  Code expires in ${mins} minutes. Restart the agent for a new one.`);
  }
  log.print('');
}

function main() {
  let config;
  try {
    config = loadConfig();
  } catch (err) {
    log.error('config_invalid', { message: err.message });
    process.exitCode = 1;
    return;
  }

  const ctx = createContext(config);
  // `agy` runs an agent that died mid-turn left running (D518).
  reapLeftovers({ home: config.home ?? aidaHome() });
  const app = createApp(ctx);

  const server = app.listen(config.port, config.host, () => {
    banner(ctx);
    log.info('listening', { host: config.host, port: config.port });

    // After the banner and not awaited: enumerating compute devices costs
    // about half a second, and nothing should wait on it to start pairing or
    // to run a Flow turn. The line arrives a moment later, under the banner.
    reportAccelerators()
      .then((info) => log.info('accelerators', {
        selected: info.selected,
        backends: info.backends,
        npu: info.npu.present ? info.npu.name : null,
      }))
      .catch(() => {});

    // Same shape, and for the same reason: a vendor's output cap is a fact
    // that can change, and no turn should wait on the network to learn it.
    // The measured values in the catalogue answer until this comes back.
    refreshApiCatalog({ log }).catch(() => {});
  });
  // Node gives a whole request five minutes by default, body included, and an
  // upload from the web panel may be a gigabyte over a slow link. An hour for
  // the body; the headers keep their own shorter limit, which is the part a
  // connection held open on purpose would abuse.
  server.requestTimeout = 60 * 60 * 1000;
  // Chat's WebSocket, on the one bind this process makes. An upgrade never
  // enters Express, so `ws/server.js` applies the origin, remote and auth
  // rules itself — see its head for why two of them are stricter there.
  ctx.live.attach(server);
  // The scheduler's loop, ticking once a second from here on. Its first
  // window opens at this moment, so a task due while the agent was off is
  // missed rather than sent late.
  ctx.scheduler.start();
  // Saved model lists missing a ticked model are fetched again (D307).
  ctx.subLimits.check();
  // Queued agent tasks and their answers (D459), from where they were.
  ctx.agentQueue.start();
  // Manage → Net Proxy's Incoming (D588), listening if it was on. A port
  // already taken is said on the page and in the log; the agent runs anyway.
  ctx.net.start().catch((err) => log.warn('net_proxy_start_failed', { message: err?.message }));
  // Past 32 compactions, the older ones' messages move to the `.jsonl`
  // (D583): every conversation checked once at start, one at a time, not awaited.
  moveOlderAll(ctx)
    .then((records) => { if (records) log.info('sessions_moved_at_start', { records }); })
    .catch((err) => log.warn('sessions_move_at_start_failed', { message: err?.message }));

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      log.error('port_in_use', { port: config.port, hint: 'set AIDA_PORT to another port' });
    } else {
      log.error('listen_failed', { message: err.message });
    }
    process.exitCode = 1;
  });

  const shutdown = (signal) => {
    log.info('shutting_down', { signal });
    ctx.scheduler.stop();
    // Manage → MCP's tunnels (D613) do not outlive the agent.
    ctx.mcpServer?.stopAll().catch(() => {});
    // Nor do Manage → Tunnel's (D649).
    ctx.tunnel?.stopAll().catch(() => {});
    // Conversations are written in the background now, so the last save of a
    // turn that ended a moment ago may still be queued. Waited on before the
    // process goes, and not waited on *forever* — the 3s fuse below covers a
    // disk that is not answering as well as a wedged connection.
    ctx.sessions.flushAll?.().catch((err) => log.error('shutdown_flush_failed', { message: err?.message }));
    ctx.scheduler.flush().catch((err) => log.error('shutdown_flush_failed', { message: err?.message }));
    server.close(() => process.exit(0));
    // Don't hang forever on a wedged connection.
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main();
