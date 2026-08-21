import { Router } from 'express';
import { openStream } from '../sse.js';
import { errorEvent } from '../providers/base.js';
import { buildShellTool, canonicalToolName, runShellTool, SHELL_TOOL_NAME } from '../tools/shell-tool.js';
import { createLoopGuard, stuckMessage, REPEAT_LIMIT } from '../tools/loop-guard.js';
import { contentProblem, contentChars, flatten, hasImage } from '../providers/content.js';
import { skillsFor, composeSkills } from '../skills/index.js';
import { sessionWorkdir } from '../sessions/workdir.js';
// Imported, not re-declared. There were two of these — one here and one in the
// store — with the same value and nothing keeping them equal. `contentProblem`
// is shared between these two routes precisely so they cannot disagree about
// what a message is; the count was left duplicated, and a transcript one
// accepts and the other rejects is a conversation you can hold and never send.
import { MAX_MESSAGES } from '../sessions/store.js';
import { lowestEffort } from '../providers/api-catalog.js';
import { log } from '../logger.js';

/**
 * The weight of one request, images included — `contentChars` counts decoded
 * image *bytes*, so a screenshot spends this and not just its own space.
 *
 * Raised from 400,000, which one full-page capture could fill on its own, and
 * which then reported the whole conversation as too large. Like `MAX_MESSAGES`
 * this is a backstop rather than the working limit: compaction at 90% of the
 * model's window is what keeps a long conversation sendable, and it knows the
 * model's real capacity where a character count cannot.
 *
 * Not removed, because that 90% needs a provider that reports a window. One
 * that reports none gets no usage line and no auto-compaction, and this is all
 * that stands between it and a request nothing will accept.
 */
const MAX_CHARS = 4_000_000;
/**
 * From here on the panel says which round it is on, so a long agentic run is
 * visible rather than a Stop button and silence. Below it the count is noise —
 * three tool calls is an ordinary answer.
 */
const ROUNDS_WORTH_SAYING = 8;

/**
 * How long compaction gets before it is called off.
 *
 * Measured on this machine, same 24-message transcript: LFM2.5-230M finished in
 * 1.8s, MiniCPM5-1B in 55.7s, and Qwen3.5-0.8B ran for **179 seconds** and then
 * produced nothing at all — it spent the whole token budget thinking. The panel
 * disables the button and writes "Compacting…" for the duration, so on two of
 * the three local models the honest description of the feature was that it
 * hangs.
 *
 * Two minutes rather than one, and the difference matters. A minute cuts off
 * MiniCPM at 52s with barely any margin — and failing to compact is worse than
 * compacting slowly, because the conversation is still too long afterwards and
 * that model has no faster path. The deadline is here to bound the hopeless
 * case, not to police the slow one.
 *
 * What makes the wait bearable is the panel's counter rather than the number
 * here: a label ticking 1s, 2s, 3s is a machine working, where a frozen one is
 * a machine broken, and they looked identical.
 */
const COMPACT_DEADLINE_MS = 120_000;

/**
 * The checks every conversation must pass, whatever is being done with it.
 *
 * Deliberately without "the last message must be from the user": that rule
 * belongs to *asking* a model something, not to holding a transcript.
 */
function validateTranscript(body) {
  const messages = body?.messages;
  if (!Array.isArray(messages) || messages.length === 0) return 'messages must be a non-empty array';
  if (messages.length > MAX_MESSAGES) return `messages must be at most ${MAX_MESSAGES} entries`;

  let chars = 0;
  let pictureBytes = 0;
  for (const m of messages) {
    if (m?.role !== 'user' && m?.role !== 'assistant') return 'each message needs role user|assistant';
    const bad = contentProblem(m.content);
    if (bad) return `each message needs valid content — ${bad}`;
    chars += contentChars(m.content);
    if (Array.isArray(m.content)) pictureBytes += contentChars(m.content.filter((p) => p?.type === 'image'));
  }
  // Named, because "conversation too large" describes the conversation and the
  // cause is often one attachment: images are counted as decoded bytes and share
  // this budget with the words, so a couple of screenshots can fill it while the
  // transcript itself is short. A message about the wrong thing sends someone
  // deleting history that was never the problem.
  if (chars > MAX_CHARS) {
    const share = pictureBytes > chars / 2
      ? ` — most of it is attached images (${Math.round(pictureBytes / 1024)} KB of ${Math.round(chars / 1024)} KB)`
      : '';
    return `conversation too large: ${Math.round(chars / 1024)} KB against a ${Math.round(MAX_CHARS / 1024)} KB limit${share}`;
  }
  if (body.system !== undefined && typeof body.system !== 'string') return 'system must be a string';
  return null;
}

function validateBody(body) {
  const invalid = validateTranscript(body);
  if (invalid) return invalid;
  // A turn is a question: the model answers whatever came last, so the last
  // thing has to be the user's. Summarising has no such requirement — and a
  // finished conversation ends with the *assistant*, which is exactly when
  // Compact is pressed. Sharing this rule made the button fail every time it
  // was actually useful.
  if (body.messages.at(-1).role !== 'user') return 'the last message must be from the user';
  return null;
}

/**
 * Only offer the shell tool when it could actually run *and* the provider can
 * use it. Handing tools to an adapter that drops them produces a model that
 * describes commands in prose instead of calling anything.
 *
 * `requested` is what the enabled skills asked for. It can only ever *narrow*
 * this list: a skill may request a tool and can never grant one, so the policy
 * ceiling and the provider's own capability still decide.
 */
/**
 * Which ceiling a turn's commands answer to.
 *
 * A local model runs in this process on weights on this disk; anything else is
 * a vendor's model on somebody else's machine composing commands for yours.
 * The distinction is the whole reason `hostedShellMode` exists.
 */
function shellOrigin(provider) {
  return provider.type === 'local' ? 'local' : 'hosted';
}

function toolsFor(ctx, provider, requested = null, selected = null) {
  // Built per call rather than held as a constant: the enum of shells is
  // measured from the machine, so the definition is a fact about *this* agent
  // and not a literal. `null` when nothing is installed, which is the honest
  // answer — a tool that can only ever fail is worse than an absent one.
  const shellTool = buildShellTool(ctx.shells);
  const enabled = ctx.config.shellMode !== 'off' && shellTool && provider.supportsTools;
  if (!enabled) return [];
  let available = [shellTool];
  // Names from a skill manifest or a saved session may predate the rename, and
  // both of these lists only ever *narrow*. A stale `run_powershell` matching
  // nothing would switch a capability off silently, which is the one failure
  // shape [D116](../../../SUMMARIZE.md#d116) exists to stop.
  const asked = requested?.map(canonicalToolName);
  const ticked = Array.isArray(selected) ? selected.map(canonicalToolName) : null;
  if (asked) available = available.filter((tool) => asked.includes(tool.name));
  // A session's tick-boxes, and the same rule as everywhere else: narrowing
  // only. `null` is "no opinion"; an empty array is "none", which is what
  // unticking every box means and must not be read as unset.
  if (ticked) available = available.filter((tool) => ticked.includes(tool.name));
  return available;
}

/** Every tool the panel could offer to tick, before any narrowing. */
export function allToolNames() {
  return [SHELL_TOOL_NAME];
}

/**
 * What a session remembers, as the model sees it.
 *
 * Long-term is the standing context and short-term is what just happened, so
 * they arrive in that order. Both are plain text under headings rather than a
 * format: this is read by a 230M local model as often as by a hosted one, and
 * anything structured would be spent on syntax it has to parse rather than on
 * facts.
 */
/**
 * Where this conversation's commands run, and the model being told so.
 *
 * A model that does not know its working directory writes to wherever the
 * agent happens to have been started — the repository root — and two
 * conversations working at once overwrite each other's `output.csv`. Saying it
 * costs three lines of prompt and turns the directory into somewhere work can
 * accumulate between turns, which is the actual point.
 *
 * Only when the shell tool is on the table: an instruction about a directory,
 * to a model with no way to write to one, is context spent on nothing.
 */
function workdirBlock(ctx, session, tools) {
  if (!session || tools.length === 0) return '';
  const dir = sessionWorkdir(ctx.config, session.id);
  return [
    `## Working directory\n`,
    `Commands run in ${dir}, which belongs to this conversation.`,
    'Anything written with a relative path lands there, and files you create stay for the next command.',
    'Use an absolute path when the user names somewhere else.',
  ].join('\n');
}

function memoryBlock(ctx, sessionId) {
  if (!sessionId || !ctx.sessions) return '';
  const { long, short } = ctx.sessions.memoryFor(sessionId);
  return [
    long ? `## What AIDA remembers\n\n${long}` : '',
    short ? `## Conversation so far\n\n${short}` : '',
  ].filter(Boolean).join('\n\n');
}

/**
 * The system prompt the model actually sees: the caller's, plus the
 * instructions from every skill enabled for this surface and provider.
 *
 * Skills come *after* the caller's system text so a skill cannot silently
 * override what the front-end asked for.
 */
function composeSystem(ctx, provider, requestSystem, session = null) {
  const chosen = skillsFor({
    skills: ctx.skills.skills,
    config: ctx.config,
    surface: 'chat',
    provider: provider.name,
    // What this machine can run, so a skill whose commands are one shell's
    // language is left out on a machine that speaks the other.
    shells: ctx.shells.ids,
    // The session's own tick-boxes, when it has an opinion. Narrowing only.
    selected: session?.skills ?? null,
    // What this provider can actually do, so a skill can ask for a capability
    // rather than naming every model that happens to have it.
    //
    // **`contextSize` first, and that ordering is the whole correctness of the
    // gate.** A local provider exposes the window AIDA actually opens as
    // `contextSize` and only the *model card's* number on `meta.contextTokens`,
    // and D75 separates them deliberately because they are far apart: LFM2.5's
    // card says 128,000 against an allocated 32,768, MiniCPM5's says 131,072
    // against 16,384. Reading the card would measure a floor against a window
    // four to eight times larger than the one the model is running in — for
    // exactly the models a floor exists to keep a large skill away from. It
    // would also look right, because the hosted models the gate is *for* report
    // the same number either way.
    capability: {
      contextTokens: provider.contextSize
        ?? provider.contextTokens
        ?? provider.meta?.contextTokens
        ?? null,
      supportsTools: Boolean(provider.supportsTools),
    },
  });

  // Order matters, and it is: what the caller asked for, then what AIDA
  // remembers, then how to do things. The caller's text stays first so nothing
  // added here can quietly override it; memory is *facts* and sits next to
  // them; skills are procedure and come last, as they always have.
  const memory = memoryBlock(ctx, session?.id);
  if (chosen.length === 0) {
    return { system: [requestSystem, memory].filter(Boolean).join('\n\n'), tools: null, used: [], trimmed: [] };
  }

  const { text, tools, trimmed } = composeSkills(chosen);
  const system = [requestSystem, memory, text].filter(Boolean).join('\n\n');
  // `used` is what actually went in, not what was chosen. A skill over the
  // character budget is skipped whole — `composeSkills` does not truncate it —
  // so reporting the chosen list made Overview name a skill that was not in the
  // prompt it claimed to be showing. A preview that lies is worse than none.
  return {
    system,
    tools,
    used: chosen.map((sk) => sk.id).filter((id) => !trimmed.includes(id)),
    trimmed,
  };
}

/** The session a request names, or null. A bad id is not an error here — it is no session. */
function sessionOf(ctx, id) {
  return id && ctx.sessions ? ctx.sessions.get(id) : null;
}

/**
 * The composition, in one place, so the preview and the real turn cannot differ.
 *
 * The working directory is appended *after* tools are resolved rather than
 * inside `composeSystem`, because whether to mention it depends on whether
 * there is a tool to use it — and that is only known once the skills have
 * asked and the policy has answered.
 */
function composeTurn(ctx, provider, requestSystem, session) {
  const { system, tools: requested, used, trimmed } = composeSystem(ctx, provider, requestSystem, session);
  const tools = toolsFor(ctx, provider, requested, session?.tools ?? null);
  const workdir = workdirBlock(ctx, session, tools);
  return { system: [system, workdir].filter(Boolean).join('\n\n'), tools, used, trimmed };
}

export function chatRoutes(ctx) {
  const router = Router();

  /**
   * Exactly what a turn would send, without sending it.
   *
   * The panel cannot work this out for itself: which skills apply depends on
   * the provider's capabilities and on config, and both live here. Composing a
   * second, approximate version in the panel would produce a preview that
   * drifts from the real thing — and a preview that lies is worse than none.
   *
   * Same functions the real request uses, so there is one composition and this
   * is a view of it.
   */
  /**
   * The knobs a turn carries, beside the text it carries.
   *
   * Asked of the adapter rather than assembled here: the values are per
   * dialect, and a second resolution in the route is a second thing to keep in
   * step. An adapter that does not answer gets `null` and the panel says so —
   * an unreported parameter must not read as an absent one
   * ([D73](../../../SUMMARIZE.md#d73)).
   */
  function describeTurn(provider, tools) {
    const described = provider.describe?.();
    if (!described) return null;
    // The tool count belongs to the composition, not to the adapter: it is
    // what *this* turn was narrowed down to, and the names are already beside
    // it in the same pane.
    return { ...described, tools: tools.length };
  }

  router.post('/chat/preview', (req, res) => {
    let provider;
    try {
      provider = ctx.providers.resolve(req.body?.provider);
    } catch (err) {
      return res.status(400).json({ error: err.code, detail: err.message });
    }
    if (req.body?.system !== undefined && typeof req.body.system !== 'string') {
      return res.status(400).json({ error: 'invalid_request', detail: 'system must be a string' });
    }

    const session = sessionOf(ctx, req.body?.sessionId);
    const { system, tools, used, trimmed } = composeTurn(ctx, provider, req.body?.system, session);
    res.json({
      provider: provider.name,
      model: provider.model,
      // What the request carries besides its words: the output cap, the
      // reasoning effort actually being sent, the thinking toggle. Resolved by
      // the same code the turn runs, so this is a view of the request rather
      // than a second opinion about it.
      parameters: describeTurn(provider, tools),
      system: system ?? '',
      skills: used,
      // Chosen for this turn and then dropped for want of room. Named rather
      // than swallowed: a skill that is enabled, applies, and still is not in
      // the prompt is otherwise invisible until the model stops doing something.
      trimmedSkills: trimmed ?? [],
      tools: tools.map((t) => t.name),
      // Everything that *could* be ticked, so the Tools panel can draw the
      // boxes rather than guess at the list. Separate from `tools`, which is
      // what this turn would actually be offered after every narrowing.
      availableTools: allToolNames(),
      // Which conversation this preview is of. A preview that silently belongs
      // to no session would show the wrong memory and nobody could tell.
      sessionId: session?.id ?? null,
      workdir: session ? sessionWorkdir(ctx.config, session.id) : null,
      // What the caller sent, so the panel can show which part is theirs and
      // which the agent added.
      ownSystem: req.body?.system ?? '',
    });
  });

  /**
   * Summarise a conversation so it can be dropped.
   *
   * The summary goes back to the caller rather than being applied here: the
   * agent holds no conversation state — the panel owns the history and sends
   * it whole on every turn — so compaction is the panel replacing what it
   * keeps, and this is the one step it cannot do itself.
   */
  router.post('/chat/compact', async (req, res) => {
    const invalid = validateTranscript(req.body);
    if (invalid) return res.status(400).json({ error: 'invalid_request', detail: invalid });
    // What the previous compaction of this conversation produced, if there was
    // one. Optional, and checked like anything else that arrives over HTTP.
    if (req.body.summary !== undefined && typeof req.body.summary !== 'string') {
      return res.status(400).json({ error: 'invalid_request', detail: 'summary must be a string' });
    }

    let provider;
    try {
      provider = ctx.providers.resolve(req.body.provider);
    } catch (err) {
      return res.status(400).json({ error: err.code, detail: err.message });
    }

    /**
     * The earlier summary at the head of the transcript, under its own label.
     *
     * A compaction now supersedes the one before it rather than being appended
     * to it: the panel sends what the last one produced, and what comes back
     * stands for the whole conversation to date. Appending was a workaround for
     * this being absent — with no way to carry the first summary forward,
     * keeping both was the only way not to lose it.
     */
    const earlier = (req.body.summary ?? '').trim();
    const lines = req.body.messages
      .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content}`)
      .join('\n\n');
    const transcript = earlier
      ? `Summary of earlier conversation:\n${earlier}\n\nConversation since:\n\n${lines}`
      : lines;

    let summary = '';
    let thought = 0;
    // Wall clock, not a token count. The budget below is about how much the
    // model may *write*; this is about how long the user may be left looking at
    // a disabled button, and only the second one was unbounded.
    const deadline = AbortSignal.timeout(ctx.compactDeadlineMs ?? COMPACT_DEADLINE_MS);
    const startedAt = Date.now();
    const tooSlow = () => ({
      error: 'compact_timeout',
      detail: `${provider.model} did not finish a summary within ${Math.round((Date.now() - startedAt) / 1000)}s. `
        + 'Compact a shorter conversation, or switch to a faster model for this.',
    });
    try {
      for await (const event of provider.stream({
        signal: deadline,
        messages: [{ role: 'user', content: transcript }],
        system:
          'Summarise the conversation below so it can replace the full transcript. '
          + 'Keep decisions, facts established, file paths, names and numbers exactly. '
          + 'Drop pleasantries and repetition. Write it as notes, not prose, and do not '
          + 'add anything that is not in the transcript.'
          // Evidence is on the wire now, so it is in front of this model: a
          // turn carries what it ran and what came back. The distinction is
          // the whole value of having it here — "checked the node version" is
          // the note a summariser writes by default, and "node v22.14.0" is
          // the one that stops the next turn running the command again.
          + ' Where a turn records a command it ran, keep what the output'
          + ' established — the version, the path, the error — rather than'
          + ' noting that a command was run.'
          + (earlier
            // Superseding, not describing. Without this the model writes "the
            // earlier summary covered setup", and one compaction later the
            // conversation has forgotten what setup was.
            ? ' The transcript opens with a summary of earlier conversation.'
              + ' Carry its facts forward into your summary; do not describe it'
              + ' or refer to it as a summary.'
            : ''),
        // No tools: this is a summarisation turn and a model reaching for the
        // shell here would be acting on a conversation rather than describing
        // it.
        tools: [],
        /**
         * The least reasoning the model offers, and a budget four times what it
         * was.
         *
         * `max_tokens` on this dialect counts **reasoning tokens too**. Luna's
         * standing effort is `max`, so a 1,024-token budget was spent thinking
         * about the summary and the request ended with `content` empty — which
         * surfaced as "openai/gpt-5.6-luna returned nothing", a true statement
         * about the wire and a useless one about the cause.
         *
         * Summarising is the wrong place to spend a reasoning budget anyway:
         * the facts are all in the transcript and the task is to compress them,
         * not to work anything out. An override, so the model's own setting is
         * untouched for the next real turn.
         */
        effort: lowestEffort(provider.options?.efforts),
        maxTokens: 4_096,
      })) {
        if (event.type === 'text') summary += event.text;
        if (event.type === 'thinking') thought += event.text?.length ?? 0;
      }
    } catch (err) {
      // An abort here is the deadline, not the user: this route has no client
      // stream to disconnect. Reporting it as a provider failure would blame
      // the model for a rule we imposed.
      if (deadline.aborted) {
        log.warn('compact_timeout', { provider: provider.name, model: provider.model, ms: Date.now() - startedAt });
        return res.status(504).json(tooSlow());
      }
      log.warn('compact_failed', { provider: provider.name, code: err?.code, message: err?.message });
      return res.status(502).json({ error: err?.code ?? 'compact_failed', detail: err?.message });
    }

    // A local adapter turns an abort into a normal `done` rather than a throw,
    // so the deadline has to be checked on the way out as well as in the catch.
    // Whatever it wrote before the bell is *discarded*: compaction replaces the
    // transcript, and half a summary cut mid-sentence is worse than no summary
    // — it looks complete and is missing whatever came after the cut.
    if (deadline.aborted) {
      log.warn('compact_timeout', { provider: provider.name, model: provider.model, ms: Date.now() - startedAt });
      return res.status(504).json(tooSlow());
    }

    summary = summary.trim();
    if (!summary) {
      // Say which kind of nothing. A model that thought and never answered has
      // run out of budget mid-reasoning; one that produced nothing at all has a
      // different problem, and the two need different fixes.
      log.warn('compact_empty', { provider: provider.name, model: provider.model, thoughtChars: thought });
      return res.status(502).json({
        error: 'empty_summary',
        detail: thought
          ? `${provider.model} spent the whole reply thinking (${thought.toLocaleString()} characters of reasoning) and wrote no summary. Lower its reasoning effort in Tools, or compact a shorter conversation.`
          : `${provider.model} returned nothing.`,
      });
    }

    log.info('chat_compacted', { provider: provider.name, messages: req.body.messages.length, chars: summary.length });
    // Which model wrote it, so the compaction record can say. A summary that
    // lost half a conversation is first of all a question about who produced
    // it, and the picker has usually moved on by the time anyone asks.
    res.json({ summary, replaced: req.body.messages.length, model: provider.model ?? null });
  });

  router.post('/chat', async (req, res) => {
    const invalid = validateBody(req.body);
    if (invalid) return res.status(400).json({ error: 'invalid_request', detail: invalid });

    let provider;
    try {
      provider = ctx.providers.resolve(req.body.provider);
    } catch (err) {
      return res.status(400).json({ error: err.code, detail: err.message });
    }

    // Past this point the response is a stream, so errors are delivered as
    // events rather than status codes — the client has already had a 200.
    const stream = openStream(req, res);
    const started = Date.now();
    const session = sessionOf(ctx, req.body.sessionId);
    const { system, tools, used: skillsUsed } = composeTurn(ctx, provider, req.body.system, session);
    // Every command this turn runs lands in the conversation's own directory,
    // which is also what the prompt above told the model.
    const cwd = session ? sessionWorkdir(ctx.config, session.id) : null;
    const conversation = [...req.body.messages];
    // No round cap. A model working through a directory a file at a time is not
    // malfunctioning at the ninth file; a model asking the same thing three
    // times running is, and that is what this watches for.
    const guard = createLoopGuard();
    let textChars = 0;
    // Calls run by the adapter itself rather than handed back as tool_use.
    // Outside the loop because that runtime has no loop here to count with.
    let executed = 0;

    // Which model is answering, before it says anything. The panel labels the
    // reply with it, and that is most useful while the reply is being written
    // — `done` arrives too late to be worth showing.
    stream.send({
      type: 'start',
      provider: provider.name,
      model: provider.model,
      skills: skillsUsed,
      tools: tools.map((t) => t.name),
    });

    // Outside the loop, because the round that *ends* the turn is the one whose
    // reason matters and the loop discards its locals every pass.
    let stopReason = null;

    try {
      for (;;) {
        const toolCalls = [];
        let assistantContent = null;
        stopReason = null;

        for await (const event of provider.stream({
          messages: conversation,
          system,
          tools,
          effort: req.body.effort,
          signal: stream.signal,
          // For adapters whose runtime calls the tool itself rather than
          // handing back a `tool_use` event to be looped on. Anthropic ignores
          // this and keeps its own loop below; the local adapter closes over it
          // inside each function handler. Either way execution lands in the
          // same `runShellTool`, with the same approval card and ceiling.
          executeTool: async ({ name, input }) => {
            if (canonicalToolName(name) !== SHELL_TOOL_NAME) {
              return { content: `Unknown tool: ${name}`, isError: true };
            }
            return runShellTool({
              ctx,
              input,
              emit: (e) => stream.send(e),
              signal: stream.signal,
              origin: shellOrigin(provider),
              cwd,
              // Which round this call belongs to, so its script is named after
              // it. The loop guard counts rounds of the *other* path — the one
              // that hands `tool_use` back to be executed here — and never
              // advances on this one, so `guard.rounds + 1` named every script
              // in a five-call turn `r01`. Caught live on LFM2.5, which is the
              // only adapter that takes this path. A call is its own round
              // here: this runtime executes them one at a time as it goes,
              // and there is no round for it to belong to.
              round: (executed += 1),
            });
          },
        })) {
          if (stream.closed) break;

          if (event.type === 'tool_use') {
            toolCalls.push(event);
            continue; // surfaced as approval_required instead
          }
          if (event.type === 'done') {
            stopReason = event.stopReason;
            assistantContent = event.content ?? null;
            // Withhold `done` until the loop actually ends, so the client
            // doesn't mark the turn complete midway through a tool call.
            if (toolCalls.length === 0) stream.send(event);
            continue;
          }
          if (event.type === 'text') textChars += event.text.length;
          stream.send(event);
        }

        if (stream.closed || toolCalls.length === 0) break;

        const seen = guard.saw(toolCalls);
        // `ms` from the top of the turn, not since the last round. What the
        // reader is deciding is whether to keep waiting, and that is a question
        // about the whole turn — on an hour-long run the round number alone
        // says a lot is happening and nothing about how long it has been.
        if (seen.round >= ROUNDS_WORTH_SAYING) {
          stream.send({ type: 'tool_round', round: seen.round, ms: Date.now() - started });
        }
        if (seen.stuck) {
          log.warn('tool_loop_stuck', {
            provider: provider.name, round: seen.round, repeats: seen.repeats,
            tools: [...new Set(toolCalls.map((c) => c.name))],
          });
          stream.send(errorEvent({ code: 'tool_loop_stuck', message: stuckMessage(toolCalls, REPEAT_LIMIT) }));
          break;
        }

        const results = [];
        for (const call of toolCalls) {
          if (stream.closed) break;
          const result =
            canonicalToolName(call.name) === SHELL_TOOL_NAME
              ? await runShellTool({
                ctx,
                input: call.input,
                emit: (e) => stream.send(e),
                signal: stream.signal,
                origin: shellOrigin(provider),
                cwd,
                round: seen.round,
              })
              : { content: `Unknown tool "${call.name}".`, isError: true };

          results.push({
            type: 'tool_result',
            tool_use_id: call.id,
            content: result.content,
            ...(result.isError ? { is_error: true } : {}),
          });
        }

        if (stream.closed) break;

        // Replay the assistant turn verbatim — thinking blocks included, which
        // the API requires — then hand back every result in one user turn.
        conversation.push({ role: 'assistant', content: assistantContent ?? [] });
        conversation.push({ role: 'user', content: results });

        log.info('tool_iteration', { n: guard.rounds, calls: toolCalls.length, stopReason });
      }
    } catch (err) {
      if (err?.code !== 'aborted') {
        log.warn('chat_failed', { provider: provider.name, code: err?.code, message: err?.message });
        stream.send(errorEvent(err));
      }
    } finally {
      // `stopReason` and `aborted` together are what tell a turn that *ended*
      // from a turn that was *cut*, and the four silent `break`s above make
      // that distinction impossible to draw from anywhere else. A run that
      // stops with no error is one of these two, and the log used to name
      // neither: `aborted: true` is the client going away — an MV3 worker
      // killed mid-run takes its port, and its fetch, with it — while
      // `max_tokens` with `aborted: false` is the model running out of output
      // budget, which in a tool loop reads as a decision to stop.
      log.info('chat_finished', {
        provider: provider.name,
        model: provider.model,
        ms: Date.now() - started,
        chars: textChars,
        toolIterations: guard.rounds,
        stopReason,
        aborted: stream.closed,
      });
      stream.close();
    }
  });

  return router;
}
