import { join } from 'node:path';

import { ProviderError, doneEvent, errorEvent, textEvent, thinkingEvent } from '../providers/base.js';
import { estimateTokens } from '../providers/tokenizer.js';
import { readSub, subLimits, subSelection } from '../subs/store.js';
import { log } from '../logger.js';
import { aidaHome } from '../config.js';
import { planTurn } from './message.js';
import { AGENT_NAME, MCP_SERVER, prepareWorkspace, readState, writeState } from './workspace.js';
import { serveTurnTools, toolsGuide } from './tools.js';
import { PICTURES_IN, drawnEvents, pickUpDrawn, picturesToFiles } from './pictures.js';
import { DEFAULT_MAX_RUNS, streamAgy, takeSlot } from './run.js';
import { AGY_PART_CHARS, MESSAGE_CHARS, fitMessage } from './fit.js';
import { READ_HANDOVER, handoverText, readHandover, readHandoverTool } from '../chat/handover.js';
import { AGY_ID } from './status.js';

/**
 * Google's `agy` as a chat provider (D514, docs/agy.md).
 *
 * One `agy` run per turn, in the conversation's own folder, as the `aida`
 * agent (no tools of `agy`'s own, the conversation's system text as its
 * prompt), on the ticked model, with the message on stdin. `agy` holds the
 * conversation; `message.js` decides whether this turn continues it or
 * starts one, and the id `agy` makes is kept as the record's `trajectoryId`
 * through `adoptTrajectory`, which the chat turn hands in.
 *
 * Its stream-json lines become AIDA's events:
 *   - `agent_response` steps' `text_delta` → `text`;
 *   - each finished model step's `usage`, summed → the `done` usage, the
 *     last step's prompt kept as the window reading;
 *   - thinking: `agy` gives no thinking text anywhere (measured, in `-p`,
 *     its logs, its database and ACP), only a count, said as such;
 *   - an `ERROR` result → an `error`, "authentication required" as signed
 *     out, a quota or rate-limit refusal as `rate_limited` so the
 *     conversation's fallback takes over (D385).
 */

const RATE_LIMITED = /quota|rate.?limit|resource.?exhausted|\b429\b|limit (?:has been |was )?reached|exhausted/i;
const SIGNED_OUT = /authentication required|not (?:logged|signed) in|unauthenticated/i;
const NOT_FOUND = /conversation "[^"]+" not found/i;

/** Room in each message for the line saying which part it is (D558). */
const PIECE_ROOM = 400;

/**
 * Text in pieces of at most `limit` characters, each ending at a line break
 * where one falls in its second half (D558), in order, nothing left out.
 */
export function textPieces(text, limit) {
  const pieces = [];
  let rest = text;
  while (rest.length > limit) {
    const at = rest.lastIndexOf('\n', limit);
    const cut = at > limit / 2 ? at + 1 : limit;
    pieces.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  pieces.push(rest);
  return pieces;
}

/** The usage of one finished model step, as AIDA counts a call. */
function addStep(sum, usage) {
  if (!usage) return;
  const input = Number(usage.input_tokens) || 0;
  const cached = Number(usage.cache_read_tokens) || 0;
  sum.calls += 1;
  sum.prompt += input + cached;
  sum.cached += cached;
  sum.out += Number(usage.output_tokens) || 0;
  sum.thinking += Number(usage.thinking_tokens) || 0;
  sum.last = input + cached;
}

/** The `done` usage: the turn's totals for spending, the last call's prompt for the window. */
function doneUsage(sum) {
  return {
    turnCalls: sum.calls,
    turnPrompt: sum.prompt,
    turnCompletion: sum.out,
    turnCached: sum.cached,
    prompt_tokens: sum.last,
    completion_tokens: sum.out,
    ...(sum.cached ? { cache_read_input_tokens: sum.cached } : {}),
  };
}

/** What a failed run says, as an AIDA error event. */
export function failureEvent(text) {
  const said = String(text ?? '').trim() || 'agy stopped without an answer.';
  if (SIGNED_OUT.test(said)) {
    return errorEvent({ code: 'not_connected', message: 'agy is not signed in: press Connect on its card in Subs.' });
  }
  if (RATE_LIMITED.test(said)) return errorEvent({ code: 'rate_limited', message: `Rate limited by agy — ${said.slice(0, 400)}` });
  return errorEvent({ code: 'agy_failed', message: `agy: ${said.slice(0, 600)}` });
}

export function createAgyProvider({ name = AGY_ID, config = {} } = {}) {
  const home = config.home;
  const storeOpts = home ? { home } : {};
  const account = config.account ?? name;
  let active = typeof config.model === 'string' ? config.model : null;
  // The whole agent config is what `agy` is found and limited by.
  const agentConfig = config.agentConfig ?? config;

  const connected = () => Boolean(readSub(account, storeOpts));
  const offered = () => (connected() ? subSelection(account, storeOpts) : []);
  const limitsFor = (model) => subLimits(account, model, storeOpts) ?? {};
  const currentModel = () => {
    const list = offered();
    if (active && list.includes(active)) return active;
    return list[0] ?? active ?? null;
  };

  async function* stream(req = {}) {
    const model = req.model || currentModel();
    if (!connected()) {
      yield errorEvent({ code: 'not_connected', message: 'agy is not signed in: press Connect on its card in Subs.' });
      return;
    }
    if (!model) {
      yield errorEvent({ code: 'no_model', message: 'No agy model is ticked: tick one on its card in Subs.' });
      return;
    }
    if (!req.workdir) {
      yield errorEvent({ code: 'no_workdir', message: 'agy runs in the conversation\'s own folder, and none is set up (flowScriptDirectory).' });
      return;
    }
    // A ping (D363) runs apart, in a folder of its own, so it never touches
    // the conversation's `agy` conversation or its agent.
    const dir = req.oneOff ? join(req.workdir, '.aida-ping') : req.workdir;
    const release = await takeSlot(agentConfig.agy?.maxRuns ?? DEFAULT_MAX_RUNS, { signal: req.signal });
    // AIDA's tools for this turn (D515), served to the relay `agy` starts, and
    // allowed by name for this run only: `agy` asks before any MCP tool, and a
    // run with no one to ask refuses it.
    const offering = !req.oneOff && Array.isArray(req.tools) && req.tools.length > 0 && typeof req.executeTool === 'function';
    const partChars = agentConfig.agy?.handoverPartChars ?? AGY_PART_CHARS;
    const offeredNames = new Set(offering ? req.tools.map((t) => t?.name) : []);
    // `read_handover` for a message too long for `agy` (D524), read from this
    // run's folder; a handover of the turn's own (D525) is the turn's tool.
    const runTool = async ({ name, input }) => {
      if (name === READ_HANDOVER) {
        const id = String(input?.id ?? '').trim().replace(/\.md$/i, '');
        if (handoverText(dir, id) !== null || !offeredNames.has(READ_HANDOVER)) return readHandover(dir, input, { partChars });
      }
      return req.executeTool({ name, input });
    };
    const serve = (tools) => serveTurnTools({ tools, executeTool: runTool, ...(agentConfig.agy?.toolWaitMs ? { waitMs: agentConfig.agy.toolWaitMs } : {}) });
    let served = null;
    try {
      // Pictures in a message, as files `ready_images` reads (D516).
      const messages = picturesToFiles(req.messages, join(req.workdir, PICTURES_IN));
      // With the Image setting on Default the chat's own model draws (Q10):
      // here `agy`, with its own `generate_image` as the agent's one tool.
      const agentTools = req.drawsItself && !req.oneOff ? ['generate_image'] : [];
      // The agent's prompt: the conversation's system text, and, with AIDA's
      // tools on offer, a guide naming each one's arguments (D518).
      const guide = offering ? toolsGuide(req.tools) : '';
      const agentSystem = [req.system ?? '', guide].filter(Boolean).join('\n\n');
      let plan = planTurn({
        sessionId: req.sessionId,
        trajectoryId: req.trajectoryId,
        system: agentSystem,
        agentTools,
        messages,
        saved: req.oneOff ? null : readState(dir),
        oneOff: req.oneOff,
      });
      for (let attempt = 0; attempt < 2; attempt += 1) {
        // The agent is written before every run; `agy` reads its prompt only
        // when it starts a conversation, so a continued one keeps its own.
        // Too long for one `agy` message: the recap, or the whole of it, as a
        // handover `agy` reads with `read_handover` (D524).
        const fitted = fitMessage(plan.message, { workdir: dir, now: plan.now ?? null, limit: agentConfig.agy?.messageChars ?? MESSAGE_CHARS, partChars });
        // The turn's tools, and `read_handover` only for a run that has one,
        // so a turn without is served exactly as before. Served again if a
        // second attempt (a conversation gone) needs it and the first did not.
        if (served && fitted.handover && !served.names.includes(READ_HANDOVER)) {
          await served.close();
          served = null;
        }
        if (!served && (offering || fitted.handover)) {
          served = await serve([
            ...(offering ? req.tools.filter((t) => !fitted.handover || t?.name !== READ_HANDOVER) : []),
            ...(fitted.handover ? [readHandoverTool] : []),
          ]);
        }
        if (fitted.handover) log.info('agy_handover', { sessionId: req.sessionId ?? null, chars: fitted.handover.chars, parts: fitted.handover.parts });
        const env = served ? { ...process.env, AIDA_AGY_URL: served.url, AIDA_AGY_TURN: served.token } : req.env;
        prepareWorkspace(dir, { system: agentSystem, config: agentConfig, tools: agentTools, mcp: Boolean(served) });
        // A new conversation opened with a recap: what `agy` was given, shown
        // folded on the turn, so it can be read (D516) — with a handover, the
        // file it was pointed to rather than the whole of it.
        if (!plan.conversation && plan.recap) {
          yield* contextSent(fitted.handover
            ? `${fitted.message}\n\n[${fitted.handover.path} · ${fitted.handover.chars.toLocaleString('en-US')} characters · ${fitted.handover.parts} part${fitted.handover.parts === 1 ? '' : 's'}]`
            : plan.message);
        }
        const startedAt = Date.now();
        const args = ['--input-format', 'stream-json', '--output-format', 'stream-json', '--agent', AGENT_NAME, '--model', model];
        if (plan.conversation) args.push('--conversation', plan.conversation);
        if (served) args.push('--settings', JSON.stringify({ permissions: { allow: served.names.map((n) => `mcp(${MCP_SERVER}/${n})`) } }));
        log.info('agy_run', { sessionId: req.sessionId ?? null, model, continues: Boolean(plan.conversation), why: plan.why });

        const sum = { calls: 0, prompt: 0, cached: 0, out: 0, thinking: 0, last: 0 };
        let conversationId = plan.conversation;
        let result = null;
        let lastError = '';
        let exit = null;
        let spoke = false;
        let took = false;
        for await (const item of streamAgy(args, { config: agentConfig, cwd: dir, env, message: fitted.message, signal: req.signal, home: home ?? aidaHome() })) {
          if (item.exit) { exit = item.exit; break; }
          const ev = item.event;
          if (!ev) continue;
          if (ev.event === 'init') {
            conversationId = ev.conversation_id ?? conversationId;
            // `agy` took the run: from here it has the message (D518).
            took = true;
            continue;
          }
          if (ev.event === 'step_update') {
            const s = ev.step_update ?? {};
            if (s.step_type === 'agent_response' && typeof s.text_delta === 'string' && s.text_delta) {
              spoke = true;
              yield textEvent(s.text_delta);
            }
            if (s.state === 'DONE' && s.usage) addStep(sum, s.usage);
            if (s.step_type === 'error_message' && typeof s.text_delta === 'string') lastError = s.text_delta;
            // `agy` condensing its own context (D517): marked where it happened.
            if (s.step_type === 'checkpoint' && s.state === 'DONE') yield* checkpointMark(s.text_delta);
            continue;
          }
          if (ev.event === 'result') { result = ev.result ?? null; continue; }
          // A run refused before it starts (no sign-in, no such conversation)
          // answers with the bare envelope, no `event`, as `-p` does.
          if (!ev.event && typeof ev.status === 'string') { result = ev; continue; }
          log.debug?.('agy_event_skipped', { event: ev.event ?? null });
        }
        if (req.signal?.aborted) { yield doneEvent('aborted'); return; }

        const failed = !result || result.status !== 'SUCCESS';
        const said = result?.error || lastError || exit?.stderr || '';
        // Safety net: a conversation `agy` no longer has starts again, once.
        if (failed && plan.conversation && !spoke && NOT_FOUND.test(said) && attempt === 0) {
          log.warn('agy_conversation_gone', { sessionId: req.sessionId ?? null });
          plan = planTurn({ sessionId: req.sessionId, trajectoryId: null, system: agentSystem, agentTools, messages });
          continue;
        }
        // The id `agy` made, kept as the conversation's (D514), and what was sent, for the next turn.
        // Only once `agy` took the run: a run it refused (signed out, no
        // such conversation) never had the message, and a Try again sends it.
        if (!req.oneOff && took && conversationId && plan.state) {
          if (!plan.conversation) req.adoptTrajectory?.(conversationId);
          writeState(dir, plan.state(conversationId));
        }
        if (agentTools.length && conversationId) {
          const made = await pickUpDrawn(conversationId, startedAt, { home, sessionId: req.sessionId ?? null, model });
          for (const e of drawnEvents(made)) yield e;
        }
        if (sum.thinking > 0) yield thinkingEvent('', `Thought for ${sum.thinking.toLocaleString('en-US')} tokens; agy does not show its reasoning.`);
        if (failed) {
          yield failureEvent(said);
          return;
        }
        yield doneEvent('end_turn', doneUsage(sum));
        return;
      }
    } finally {
      await served?.close();
      release();
    }
  }

  function* checkpointMark(text) {
    const jobId = `agy-${Date.now().toString(36)}-cp`;
    const said = typeof text === 'string' && text.trim() ? text : 'agy condensed its context here.';
    yield { type: 'tool_started', jobId, command: 'agy: checkpoint' };
    yield { type: 'tool_finished', jobId, exitCode: 0, note: 'agy condensed its context here', output: said };
  }

  /**
   * The compaction's summary, written by `agy` in its own conversation (D517):
   * one more turn there, asking for the summary, with no tools of any kind.
   * `agy` has its whole context — its own tool output included, which AIDA's
   * record holds only in part — and right after a turn most of it is cached.
   * Answers `{ summary, conversationId }`, or `{ error, detail }` when there
   * is no `agy` conversation this folder holds, or the turn fails.
   */
  async function summarise({ sessionId = null, trajectoryId, workdir, model = null, signal, instruction, progress = null }) {
    const saved = workdir ? readState(workdir) : null;
    if (!connected()) return { error: 'not_connected', detail: 'agy is not signed in.' };
    if (!trajectoryId || !saved || saved.conversationId !== trajectoryId) return { error: 'no_agy_conversation', detail: 'agy holds no conversation for it.' };
    const release = await takeSlot(agentConfig.agy?.maxRuns ?? DEFAULT_MAX_RUNS, { signal });
    try {
      // No MCP server and no tool of agy's own for this turn.
      prepareWorkspace(workdir, { system: '', config: agentConfig, tools: [], mcp: false });
      const args = ['--input-format', 'stream-json', '--output-format', 'stream-json', '--agent', AGENT_NAME,
        '--model', model || currentModel(), '--conversation', trajectoryId];
      let text = '';
      let result = null;
      let stderr = '';
      const sum = { calls: 0, prompt: 0, cached: 0, out: 0, thinking: 0, last: 0 };
      for await (const item of streamAgy(args, { config: agentConfig, cwd: workdir, message: instruction, signal, home: home ?? aidaHome() })) {
        if (item.exit) { stderr = item.exit.stderr ?? ''; break; }
        const ev = item.event;
        const step = ev?.event === 'step_update' ? ev.step_update ?? {} : null;
        // Shown in the chat as it is written (D563); of its reasoning, only how much.
        if (step?.state === 'DONE' && step.usage) { addStep(sum, step.usage); progress?.thought(sum.thinking); }
        if (step?.step_type === 'agent_response' && typeof step.text_delta === 'string') { text += step.text_delta; progress?.text(step.text_delta); }
        else if (step?.step_type === 'checkpoint' && step.state === 'DONE') progress?.step('agy condensed its own context');
        else if (ev?.event === 'result') result = ev.result;
        else if (ev && !ev.event && typeof ev.status === 'string') result = ev;
      }
      // The steps agy finished, as it counted them (D620), on every answer.
      const counted = (answer) => (sum.calls ? { ...answer, usage: doneUsage(sum) } : answer);
      if (signal?.aborted) return counted({ error: 'compact_stopped', detail: 'Stopped.' });
      if (!result || result.status !== 'SUCCESS' || !text.trim()) {
        return counted({ error: 'agy_failed', detail: result?.error || stderr.trim().split(/\r?\n/).pop() || 'agy wrote no summary.' });
      }
      log.info('agy_summarised', { sessionId, chars: text.length });
      return counted({ summary: text.trim(), conversationId: trajectoryId });
    } finally {
      release();
    }
  }

  function* contextSent(message) {
    const jobId = `agy-${Date.now().toString(36)}`;
    yield { type: 'tool_started', jobId, command: 'agy: a new conversation, opened with the conversation so far' };
    yield { type: 'tool_output', jobId, stream: 'stdout', text: message };
    yield { type: 'tool_finished', jobId, exitCode: 0, note: 'Context sent to agy', output: message };
  }

  async function test() {
    return connected() ? { ok: true } : { ok: false, code: 'not_connected', detail: 'agy is not signed in.' };
  }

  function setModel(next) {
    if (typeof next !== 'string' || !next.trim()) throw new ProviderError('invalid_model', 'model must be a non-empty string');
    if (!offered().includes(next)) throw new ProviderError('model_not_offered', `agy is not showing "${next}" — tick it on the Subs tab first.`);
    active = next;
    return active;
  }

  /**
   * A summary from AIDA's record (D558): the transcript fed to `agy` as one
   * message per ~150,000 characters, all in one run, so a part as big as the
   * window goes in whole. One message would be cut at ~192,000 characters
   * without a word, and several text blocks in one message are cut the same
   * way (measured 2026-12-03: two lines of 150,000 read whole, start to end;
   * two blocks of 150,000 in one message cut at ~192,000). Each line is a turn
   * in the same run: every one but the last is answered "OK", the last with
   * the summary. In a folder apart (`.aida-ping`), with AIDA's instruction as
   * the agent's prompt and no tools. A `checkpoint` step means `agy` condensed
   * what it had read, so the summary may miss some: answered as too long, and
   * the part is divided and asked again.
   */
  async function summariseText({ text, instruction, model = null, workdir, signal, progress = null }) {
    if (!connected()) return { status: 409, error: 'not_connected', detail: 'agy is not signed in.' };
    if (!workdir) return { status: 409, error: 'no_workdir', detail: 'agy runs in the conversation\'s own folder, and none is set up.' };
    const dir = join(workdir, '.aida-ping');
    const pieces = textPieces(String(text ?? ''), Math.max(1_000, (agentConfig.agy?.messageChars ?? MESSAGE_CHARS) - PIECE_ROOM));
    const messages = pieces.length === 1 ? pieces : pieces.map((piece, i) => (i < pieces.length - 1
      ? `Part ${i + 1} of ${pieces.length} of what to summarise. Read it and reply only with OK; the summary is asked for after part ${pieces.length}.\n\n${piece}`
      : `Part ${pieces.length} of ${pieces.length}, the last.\n\n${piece}\n\nThat was all of it. Now answer as your instructions say.`));
    const release = await takeSlot(agentConfig.agy?.maxRuns ?? DEFAULT_MAX_RUNS, { signal });
    try {
      prepareWorkspace(dir, { system: instruction ?? '', config: agentConfig, tools: [], mcp: false });
      const args = ['--input-format', 'stream-json', '--output-format', 'stream-json', '--agent', AGENT_NAME, '--model', model || currentModel()];
      let reply = '';
      let result = null;
      let stderr = '';
      let condensed = false;
      const read = new Set();
      const sum = { calls: 0, prompt: 0, cached: 0, out: 0, thinking: 0, last: 0 };
      for await (const item of streamAgy(args, { config: agentConfig, cwd: dir, messages, signal, home: home ?? aidaHome() })) {
        if (item.exit) { stderr = item.exit.stderr ?? ''; break; }
        const ev = item.event;
        const step = ev?.event === 'step_update' ? ev.step_update ?? {} : null;
        // Shown in the chat (D563): which message `agy` is on, its reply, how much it thought.
        if (step?.state === 'DONE' && step.usage) { addStep(sum, step.usage); progress?.thought(sum.thinking); }
        // Each line's turn starts with its own `user_input`: the reply kept is the last turn's.
        if (step?.step_type === 'user_input') {
          reply = '';
          // Once per message, by its step: a step may be told more than once as its state moves.
          const at = Number.isInteger(step.step_index) ? step.step_index : `n${read.size}`;
          if (!read.has(at)) {
            read.add(at);
            progress?.restart();
            if (messages.length > 1) progress?.step(`agy is reading message ${Math.min(read.size, messages.length)} of ${messages.length}`);
          }
        } else if (step?.step_type === 'agent_response' && typeof step.text_delta === 'string') { reply += step.text_delta; progress?.text(step.text_delta); }
        else if (step?.step_type === 'checkpoint' && step.state === 'DONE') { condensed = true; progress?.step('agy condensed its context while reading'); }
        else if (ev?.event === 'result') result = ev.result;
        else if (ev && !ev.event && typeof ev.status === 'string') result = ev;
      }
      // The steps agy finished, as it counted them (D620), on every answer.
      const counted = (answer) => (sum.calls ? { ...answer, usage: doneUsage(sum) } : answer);
      if (signal?.aborted) return counted({ status: 409, error: 'compact_stopped', detail: 'Stopped.' });
      if (condensed) return counted({ status: 502, error: 'agy_condensed', tooLong: true, detail: 'agy condensed its context while it read this part, so the summary could miss some of it.' });
      const said = result?.error || stderr.trim().split(/\r?\n/).pop() || '';
      if (!result || result.status !== 'SUCCESS') {
        return counted({ status: 502, error: RATE_LIMITED.test(said) ? 'rate_limited' : 'agy_failed', detail: said || 'agy stopped without an answer.' });
      }
      if (!reply.trim()) return counted({ status: 502, error: 'empty_summary', endedEarly: true, detail: 'agy wrote nothing.' });
      log.info('agy_summarised_text', { chars: text.length, messages: messages.length, summary: reply.length });
      return counted({ summary: reply.trim() });
    } finally {
      release();
    }
  }

  return {
    name,
    type: AGY_ID,
    count(text) { return estimateTokens(text); },
    get model() { return currentModel(); },
    get contextTokens() { return limitsFor(currentModel()).contextTokens ?? null; },
    // The longest message `agy` takes whole (D524), which a compaction's parts are sized to (D557).
    get messageChars() { return agentConfig.agy?.messageChars ?? MESSAGE_CHARS; },
    // One per ticked model, each with the window AIDA stored for it (Q3), so
    // the Chat picker offers them and the context line has a denominator.
    get models() {
      const stated = subLimits(account, null, storeOpts) ?? {};
      return offered().map((id) => ({ id, vendor: /^claude-/.test(id) ? 'anthropic' : 'google', contextTokens: stated[id]?.contextTokens ?? null }));
    },
    // AIDA's tools reach `agy` through MCP (D515): the turn's own, run by
    // its `executeTool`, so skills that need tools are offered too.
    supportsTools: true,
    // It sees pictures: a message's through `ready_images`, which returns
    // them as MCP images (D516), with Antigravity's limits.
    takesImages: true,
    get connected() { return connected(); },
    get options() { return { efforts: ['none'], effort: 'none' }; },
    describe({ model: forModel = null } = {}) {
      const model = forModel || currentModel();
      const stated = limitsFor(model);
      return { model, contextTokens: stated.contextTokens ?? null, maxTokens: stated.maxOutputTokens ?? null, via: 'agy' };
    },
    setModel,
    stream,
    summarise,
    summariseText,
    test,
  };
}
