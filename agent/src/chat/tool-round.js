import { AGENT_TOOL_NAME } from './delegate.js';

/**
 * Does this call run alongside the rest of its round, rather than in turn?
 *
 * Only `ask_agent`. Two subagents asked in one round are two separate
 * conversations, each with its own model and context, and neither can see
 * the other's work — so nothing is gained by making the second wait for the
 * first, and a round that asked three of them took the sum of their times
 * instead of the longest.
 *
 * **Everything else stays in order, deliberately.** A model's commands depend
 * on each other more often than not — `cd` then build, write then read — and a
 * command's approval card is a question put to a person, which is not one to
 * put three of at once.
 */
export function runsAlongside(name) {
  return name === AGENT_TOOL_NAME;
}

/**
 * Run one round of tool calls: agent calls together, everything else in turn.
 *
 * `calls` are `{ name, input }`, plus `ready` for a call whose result is
 * already known — an adapter that could not parse a call's arguments answers
 * it without running anything, and that answer keeps its place in the order.
 *
 * Returns one entry per call, **in the calls' order whatever order they
 * finished in**: `{ result }` for a call that ran, `null` for one never started
 * because `stopped()` said so. The order matters because every provider pairs a
 * result with its call by position or by id, and a model reading results
 * shuffled by speed would be reading a different conversation from the one it
 * wrote.
 *
 * **Every call that started is waited for, even when one throws.** A rejection
 * from `Promise.all` arrives while the rest are still running, and a subagent
 * still running after its parent's round has been abandoned is a turn nobody
 * is waiting on any more. So the round settles first, and the first failure is
 * thrown after, which is what the one-at-a-time loop this replaces did.
 */
export async function runToolRound(calls, run, { stopped = () => false } = {}) {
  const results = new Array(calls.length).fill(null);
  if (stopped()) return results;

  const together = [];
  calls.forEach((call, i) => {
    if (call.ready || !runsAlongside(call.name)) return;
    together.push((async () => {
      results[i] = { result: await run(call) };
    })());
  });

  let failure = null;
  for (let i = 0; i < calls.length; i += 1) {
    const call = calls[i];
    if (call.ready) {
      results[i] = { result: call.ready };
      continue;
    }
    if (runsAlongside(call.name)) continue;
    if (stopped()) break;
    try {
      results[i] = { result: await run(call) };
    } catch (err) {
      failure = err;
      break;
    }
  }

  const settled = await Promise.allSettled(together);
  const rejected = settled.find((s) => s.status === 'rejected');
  if (failure) throw failure;
  if (rejected) throw rejected.reason;
  return results;
}

/**
 * The same split for a runtime that starts the calls itself.
 *
 * node-llama-cpp starts every function handler the moment its call is parsed
 * and waits on them together, so on a local model the *opposite* of the other
 * adapters was true: two `run_shell` calls in one reply ran at once, and their
 * approval cards arrived together. This hands back an `executeTool` that puts
 * every non-agent call on one chain, in the order the calls arrive, while agent
 * calls skip the chain and run alongside. One per turn, so a chain never
 * outlives the reply it was ordering.
 */
export function queueInTurn(execute) {
  let chain = Promise.resolve();
  return (call) => {
    if (runsAlongside(call.name)) return execute(call);
    const next = chain.then(() => execute(call));
    chain = next.catch(() => {});
    return next;
  };
}
