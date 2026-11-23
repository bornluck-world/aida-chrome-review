import { startTestAgent, ownWords } from './helpers.js';
import { createScheduler } from '../src/chat/scheduler.js';
import { runChatTurn, validateBody } from '../src/routes/chat.js';
import { ProviderError } from '../src/providers/base.js';

/**
 * What the scheduler tests share: a real agent, stub providers, a
 * conversation bound to one of them, and a scheduler on a clock the test
 * moves. Not a test file itself — the suite only runs `*.test.js`.
 *
 * The loop is never started. A test moves the clock and calls `tick()`, so a
 * window, a grace period or a queue is exercised exactly, one tick at a time,
 * and a run that takes no real seconds can still cross sixty of them.
 */

export const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const TERMINAL = new Set(['done', 'stopped', 'failed']);

/**
 * A provider that answers every prompt with `reply`, records what it was
 * asked, and can be held: while `held` is set, a turn waits inside the
 * provider until `release()` is called, which is how a test keeps a
 * conversation busy with a real turn.
 */
export function stubProvider({ name = 'stub', model = 's-1', reply = (prompt) => `re: ${prompt}`, fail = null } = {}) {
  const asked = [];
  let gate = null;
  let open = null;
  const provider = {
    asked,
    name,
    type: 'stub',
    model,
    supportsTools: true,
    hold() {
      gate = new Promise((resolve) => { open = resolve; });
    },
    release() {
      open?.();
      gate = null;
      open = null;
    },
    async *stream({ messages, signal }) {
      // The person's words, without the update in front of them (D462).
      const last = ownWords(messages.at(-1)?.content);
      asked.push(typeof last === 'string' ? last : JSON.stringify(last));
      if (gate) await gate;
      if (signal?.aborted) return;
      if (fail) throw new ProviderError('upstream_failed', fail);
      yield { type: 'text', text: reply(last) };
      yield { type: 'done', stopReason: 'end_turn' };
    },
    async test() { return { ok: true }; },
  };
  return provider;
}

export function withProviders(agent, providers) {
  const byName = new Map(providers.map((p) => [p.name, p]));
  agent.ctx.providers = {
    size: providers.length,
    default: providers[0],
    resolve: (name) => {
      if (!name) return providers[0];
      const found = byName.get(name);
      if (!found) throw new ProviderError('unknown_provider', `No provider named "${name}".`);
      return found;
    },
    list: () => providers.map((p, i) => ({ name: p.name, type: p.type, model: p.model, ok: true, isDefault: i === 0 })),
  };
}

/**
 * A running agent with a fake-clocked scheduler and one bound conversation.
 *
 * `restart()` builds a fresh scheduler from the same file, as an agent
 * starting again would — its first window opening at the clock's now.
 */
export async function schedulerAgent({ providers = [stubProvider()], home, config, compact = null } = {}) {
  const agent = await startTestAgent(home ? { home } : {});
  if (config) Object.assign(agent.ctx.config, config);
  withProviders(agent, providers);
  const ctx = agent.ctx;
  // Whole seconds plus a half, so `at` values a whole number of seconds ahead
  // never land exactly on a tick.
  const clock = { t: Math.floor(Date.now() / 1_000) * 1_000 + 500 };
  const make = () => createScheduler(ctx, {
    runTurn: (options) => runChatTurn(ctx, options),
    validate: validateBody,
    ...(compact ? { compact } : {}),
    now: () => clock.t,
    every: null,
  });
  ctx.scheduler.stop();
  ctx.scheduler = make();
  /** Schedulers `restart()` replaced, flushed by `close()`. */
  const replaced = [];

  const conversation = (title = 'Scheduled', provider = providers[0]) => {
    const session = ctx.sessions.create({ title });
    if (provider) ctx.sessions.update(session.id, { provider: provider.name, model: provider.model });
    return session.id;
  };
  const sessionId = conversation();

  const busyTurns = () => ctx.turns.list().some((t) => !TERMINAL.has(t.state));
  const busyTasks = (ids) => ids.some((id) => ctx.scheduler.list(id).some((t) => t.state));

  return {
    agent,
    ctx,
    clock,
    sessionId,
    conversation,
    get scheduler() { return ctx.scheduler; },
    restart() {
      // The one replaced may still have a save of scheduler.json under way. It
      // is kept, so close() waits for it too: otherwise that save holds the file
      // open while close() removes the home, and Windows refuses with EPERM.
      ctx.scheduler.stop();
      replaced.push(ctx.scheduler);
      ctx.scheduler = make();
      return ctx.scheduler;
    },
    /** Move the clock and tick once. */
    advance(ms) {
      clock.t += ms;
      ctx.scheduler.tick();
    },
    /**
     * Tick, without moving the clock, until nothing is queued or running in
     * these conversations and no turn is live. An entry starts on a tick, so a
     * queue of three needs three; a fire needs the clock, which this never
     * moves.
     */
    async drain(ids = [sessionId], { ms = 5_000 } = {}) {
      const until = Date.now() + ms;
      for (;;) {
        ctx.scheduler.tick();
        await wait(5);
        if (!busyTurns() && !busyTasks(ids)) return;
        if (Date.now() > until) throw new Error('the scheduler did not drain');
      }
    },
    /** Wait for a condition the loop or a turn will make true. */
    async until(check, { ms = 5_000 } = {}) {
      const end = Date.now() + ms;
      while (!check()) {
        if (Date.now() > end) throw new Error('condition never held');
        await wait(5);
      }
    },
    /** The user lines in a conversation, as written. */
    asked(id = sessionId) {
      return (ctx.sessions.get(id)?.messages ?? []).filter((m) => m.role === 'user');
    },
    replies(id = sessionId) {
      return (ctx.sessions.get(id)?.messages ?? []).filter((m) => m.role === 'assistant');
    },
    async close() {
      await Promise.all(replaced.map((s) => s.flush().catch(() => {})));
      return agent.close();
    },
  };
}
