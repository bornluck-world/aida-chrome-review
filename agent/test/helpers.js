import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.js';
import { createApp, createContext } from '../src/server.js';
import { closeCallbackPorts } from '../src/subs/callback-port.js';
import { SHELLS } from '../src/shell/shells.js';
import { newHandoverId, saveHandover } from '../src/chat/handover.js';

/**
 * A machine's shells, described rather than probed.
 *
 * Every test about policy, approval, or which tool is offered is a test about
 * plumbing, and none of them should depend on what the developer happens to
 * have installed. Before this existed they did: `toolsFor` consulted a resolved
 * PowerShell, so the same suite offered a shell tool on Windows and no shell
 * tool on a Mac, and the assertions that noticed were the ones that had
 * hardcoded a tool name.
 *
 * Anything that actually *spawns* a process still needs a real shell and still
 * skips without one — a described shell has a `bin` that may not exist.
 *
 * @param {string[]} ids  which shells this fictional machine has, best first
 * @param {string} [bin]  what the binary is called, for tests that read it
 */
export function fakeShells(ids = ['bash'], bin = null) {
  const found = Object.fromEntries(ids.map((id) => [id, {
    id,
    label: SHELLS[id].label,
    bin: bin ?? SHELLS[id].candidates[0],
    major: 7,
  }]));
  return {
    found,
    ids: [...ids],
    defaultId: ids[0] ?? null,
    // Strict about a named shell, exactly as `resolveShells` is: asking for one
    // this machine does not have resolves to nothing rather than quietly to
    // another one.
    get(id) {
      if (id != null && id !== '' && !found[id]) return null;
      const wanted = id || ids[0];
      return wanted ? { ...SHELLS[wanted], bin: found[wanted].bin, major: found[wanted].major } : null;
    },
    list: () => ids.map((id) => ({ ...found[id] })),
  };
}

/** A machine with nothing to run commands with. */
export const NO_SHELLS = { found: {}, ids: [], defaultId: null, get: () => null, list: () => [] };

/**
 * Spin up the real app against a throwaway AIDA_HOME on an ephemeral port.
 * Tests exercise the actual middleware chain rather than a mock of it.
 */
export async function startTestAgent(overrides = {}, ctxOptions = {}) {
  // A home passed in is the caller's: the config is built *from* it — a
  // restart test needs what is stored there read back, not swapped in after
  // the fact — and it is left alone on close. Only a home made here is removed.
  const ownHome = overrides.home ? null : mkdtempSync(join(tmpdir(), 'aida-test-'));
  const home = overrides.home ?? ownHome;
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
  // `{ powershell: … }` is how tests said "this machine has a shell" before
  // there were two. Translated rather than swept, because the call sites read
  // correctly as they stand — a test named "approve mode waits for a decision"
  // is not about which shell — and because leaving them meant they silently
  // stopped injecting anything and picked up whatever the machine had.
  const { powershell, shells, ...rest } = ctxOptions;
  const resolved = shells ?? (powershell === undefined
    ? undefined
    : powershell
      ? fakeShells(['powershell'], powershell.bin)
      : NO_SHELLS);

  const ctx = createContext(config, { ...rest, ...(resolved === undefined ? {} : { shells: resolved }) });
  const app = createApp(ctx);

  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  // The same line `index.js` runs: an upgrade never enters Express, so the
  // socket has to be hung off the listening server by hand.
  ctx.live.attach(server);
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  return {
    ctx,
    base,
    /** Where a panel would open its socket. */
    wsUrl: `ws://127.0.0.1:${port}/ws/chat`,
    token: ctx.token,
    code: ctx.pairing.code,
    async fetch(path, init = {}) {
      return fetch(`${base}${path}`, init);
    },
    async close() {
      // server.close() only resolves once every socket is gone, and both
      // keep-alive connections and in-flight SSE streams hold sockets open —
      // without this the suite hangs instead of finishing.
      ctx.live.close();
      // A sign-in's own port (Codex's 1455), when a test opened one.
      closeCallbackPorts();
      // Net Proxy's Incoming listener, and Outgoing back to off (D588).
      await ctx.net?.close?.().catch(() => {});
      // Manage → MCP's tunnels and their listener (D613).
      await ctx.mcpServer?.stopAll?.().catch(() => {});
      // Manage → Tunnel's, likewise (D649).
      await ctx.tunnel?.stopAll?.().catch(() => {});
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
      // Conversations are written in the background; the home goes next line.
      await ctx.sessions.flushAll?.().catch(() => {});
      // And the scheduler's file, for the same reason.
      ctx.scheduler?.stop?.();
      await ctx.scheduler?.flush?.().catch(() => {});
      // Retried: on Windows a file another handle has only just let go of
      // (a save, a log, the virus scanner) makes the removal EPERM briefly.
      if (ownHome) rmSync(ownHome, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    },
  };
}

export const EXT_ORIGIN = `chrome-extension://${'a'.repeat(32)}`;
export const OTHER_EXT_ORIGIN = `chrome-extension://${'b'.repeat(32)}`;

/**
 * A user line's own words, without the update AIDA puts in front of a
 * question (D462). For stub models that answer what they were asked: the
 * tests they serve are about queues and schedules, not about the update.
 */
export function ownWords(content) {
  const strip = (text) => text.replace(/\[update\] What has changed since the start of these instructions[\s\S]*?\n\[\/update\](?:\n\n)?/, '');
  if (typeof content === 'string') return strip(content);
  if (Array.isArray(content)) {
    return content
      .map((p) => (p?.type === 'text' && typeof p.text === 'string' ? { ...p, text: strip(p.text) } : p))
      .filter((p) => !(p?.type === 'text' && p.text === ''));
  }
  return content;
}

/**
 * An `ask_agent` call as a parent makes it since D525: its handover written
 * first, in the parent's folder (the turn's `workdir`), and named in the
 * call. The task's words are the handover's. A call that already names one,
 * or names no agent, is left as it is.
 */
export function handedOver(workdir, input) {
  if (!workdir || !input || typeof input.handover === 'string' || typeof input.agent !== 'string') return input;
  const id = newHandoverId(workdir, input.agent);
  saveHandover(workdir, { id, text: `${input.task ?? ''}\n` });
  return { ...input, handover: id };
}

/** A stub's events with each `ask_agent` call handed over (`handedOver`), in its `done` too. */
export async function* handOverEvents(workdir, events) {
  const handed = new Map();
  for await (const e of events) {
    if (e?.type === 'tool_use' && e.name === 'ask_agent') {
      const input = handedOver(workdir, e.input);
      handed.set(e.id, input);
      yield { ...e, input };
    } else if (e?.type === 'done' && Array.isArray(e.content)) {
      yield { ...e, content: e.content.map((c) => (c?.type === 'tool_use' && handed.has(c.id) ? { ...c, input: handed.get(c.id) } : c)) };
    } else {
      yield e;
    }
  }
}

