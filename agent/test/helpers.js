import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.js';
import { createApp, createContext } from '../src/server.js';

/**
 * Spin up the real app against a throwaway AIDA_HOME on an ephemeral port.
 * Tests exercise the actual middleware chain rather than a mock of it.
 */
export async function startTestAgent(overrides = {}, ctxOptions = {}) {
  const home = mkdtempSync(join(tmpdir(), 'aida-test-'));
  // Keep automated shell tests headless even though the product default is a
  // visible, user-closeable PowerShell window.
  const config = {
    // `configFile` inside the throwaway home, not the repository's real
    // config.json — otherwise every agent test would silently inherit whatever
    // shellMode the developer happens to have set, and the policy tests would
    // stop testing the default they exist to pin.
    ...loadConfig({ home, configFile: join(home, 'config.json') }),
    visiblePowerShell: false,
    flowScriptDirectory: join(home, 'aida-temp-script'),
    home,
    ...overrides,
  };
  const ctx = createContext(config, ctxOptions);
  const app = createApp(ctx);

  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  return {
    ctx,
    base,
    token: ctx.token,
    code: ctx.pairing.code,
    async fetch(path, init = {}) {
      return fetch(`${base}${path}`, init);
    },
    async close() {
      // server.close() only resolves once every socket is gone, and both
      // keep-alive connections and in-flight SSE streams hold sockets open —
      // without this the suite hangs instead of finishing.
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
      rmSync(home, { recursive: true, force: true });
    },
  };
}

export const EXT_ORIGIN = `chrome-extension://${'a'.repeat(32)}`;
export const OTHER_EXT_ORIGIN = `chrome-extension://${'b'.repeat(32)}`;
