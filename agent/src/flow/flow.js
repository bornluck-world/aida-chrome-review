import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { effectiveMode } from '../shell/policy.js';
import { STATE as JOB_STATE } from '../shell/jobs.js';
import { flowOutputPath, writeFlowOutput } from '../shell/scripts.js';
import { stripAnsi } from '../shell/ansi.js';
import { skillsFor, composeSkills } from '../skills/index.js';
import { flowWorkdir } from '../sessions/workdir.js';
import { log } from '../logger.js';
import { flowSetupPrompt, aidaResultPrompt, parseAidaCall, payloadIncomplete } from './protocol.js';

export const FLOW_STATE = {
  IDLE: 'idle',
  WAITING_REPLY: 'waiting_reply',
  CALL_DETECTED: 'call_detected',
  AWAITING_APPROVAL: 'awaiting_approval',
  RUNNING: 'running',
  PAUSING: 'pausing',
  PAUSED: 'paused',
  SENDING_RESULT: 'sending_result',
  STOPPED: 'stopped',
  FAILED: 'failed',
};

export const FLOW_MODES = new Set(['approve', 'allowlist', 'auto']);

/**
 * Sites Flow may be pointed at.
 *
 * Deliberately narrower than the relay's list, and enforced here rather than
 * only greyed out in the panel. Relaying a wrong-settled turn hands a peer some
 * truncated text; doing it here runs a command on this machine.
 *
 * **DeepSeek is proven end to end**: bind → setup prompt → `aida_call` →
 * approval → PowerShell → result → the model reading that result back. Getting
 * there needed the unfenced payload form, because DeepSeek truncates a rendered
 * code block in the DOM — see UNFENCED_SITES in protocol.js.
 *
 * The remaining sharp edge is that DeepSeek reports **no generating signal at all**
 * — sampled through a full reply: no stop control, no `aria-busy`, and
 * `.ds-loading` present only for ~400ms before the first token. So a turn there
 * settles on silence alone, held by `quietMs * 3` plus the incomplete-payload
 * hold. Do not wire `.ds-loading` up as `generating` to "fix" this: it would
 * set `candidateEverGenerating` and *shorten* the required quiet to `quietMs`
 * for the whole rest of the stream, which is strictly worse.
 *
 * **Gemini** needs the unfenced form too, but for the opposite failure — it
 * renders code blocks completely and then replaces the language tag with its
 * own label ("Code snippet"), so a fenced call arrives with no marker at all.
 * See UNFENCED_SITES in protocol.js. Two other measured facts shape a run here:
 *
 * - It is *slow*, and its text lands late and in bulk rather than streaming in.
 *   A one-line reply was observed taking around four minutes, with the message
 *   node empty for the first three. Text-stability alone would settle that turn
 *   many times over before a single character existed; what saves it is that
 *   `stop` is an honest generating signal — mounted throughout, gone on
 *   completion, with the response footer appearing at the same moment.
 * - **Its composer only works inside an existing conversation.** On a fresh
 *   /app the send control renders, reports enabled, and takes the pointer
 *   sequence without sending anything — verified twice, composer still holding
 *   the text and the URL still on /app. So bind Flow to a /app/<id> URL. This
 *   is why `newChat` is not a route into a Gemini run.
 */
export const FLOW_SITES = new Set(['chatgpt', 'deepseek', 'gemini']);

const DEFAULTS = {
  pollIntervalMs: 1_500,
  quietMs: 1_200,
  maxHistory: 100,
  // Mirrors config.flowResultMaxChars; kept here so a flow created without one
  // still splits rather than sending a message the composer will refuse.
  resultMaxChars: 8_000,
  // How long a *reading* failure may persist before the run parks. Sized for
  // the worst honest case rather than the typical one: an MV3 worker that dies
  // mid-run comes back on a keepalive alarm Chrome floors at 30s, and the
  // extension's own reconnect backs off to 30s as well, so anything under a
  // minute would give up while the browser is on its way back.
  transientGraceMs: 60_000,
  // How long an `aida_call` whose JSON has not closed may stay unchanged before
  // it is finally treated as a truncated reply rather than one still arriving.
  // Long on purpose: settling early costs a valid call, waiting costs seconds.
  incompleteQuietMs: 20_000,
  // How often a held keep-awake is renewed. Well inside the extension's 5
  // minute expiry, so a missed refresh or two costs nothing — and so the hold
  // lapses on its own if this process dies without releasing it.
  keepAwakeRefreshMs: 60_000,
};

/**
 * The only keep-awake level requested.
 *
 * `system` keeps the machine up, which is what an unattended run needs.
 * `display` would also keep the screen lit, and whether Chrome throttles a
 * background tab hard enough to break a turn once the monitor sleeps has not
 * been measured. Until it has, asking for it would be guessing with someone
 * else's laptop.
 */
const KEEP_AWAKE_LEVEL = 'system';

/**
 * Lines of output kept in the message when the rest goes into an attachment.
 *
 * Head and tail both, because the two answer different questions: the head says
 * what the command produced, the tail says how it ended. Twenty of each is
 * enough to read a verdict off without opening the file, and small enough that
 * it cannot be the reason a message is refused.
 */
const PREVIEW_LINES = 20;

const TERMINAL = new Set([FLOW_STATE.STOPPED, FLOW_STATE.FAILED]);
/** States that mean "the user has asked this run to stop advancing". */
const PAUSE_HOLDS = new Set([FLOW_STATE.PAUSING, FLOW_STATE.PAUSED]);
const CONVERSATION_ERRORS = new Set([
  'tab_closed',
  'no_tab',
  'not_chatgpt_tab',
  'conversation_changed',
  'browser_not_connected',
  'instance_not_connected',
  'browser_timeout',
  'page_unreachable',
]);

/**
 * Failures a **poll** may sit through rather than park on.
 *
 * A long run is mostly waiting, and waiting is where the browser half is least
 * stable: MV3 kills the worker, the bridge reconnects on an alarm floored at
 * 30s, Chrome discards a background tab and re-injects into it on the next
 * touch. Every one of those is over in seconds — but one missed poll used to
 * park the run in PAUSED until a human noticed and clicked Resume, which on an
 * unattended run means the whole thing stopped and nothing said so.
 *
 * The retry is safe here and **only** here. A poll is a read: repeating it
 * costs a round trip. `webchat.submit` is not — retrying one that may already
 * have landed sends the message twice, which is a trap this project has hit
 * before (PLAN §16, "Peer receives the same prompt twice"). So the submit paths
 * keep pausing on the first failure, and this set is consulted in the poll path
 * alone.
 *
 * Codes that mean a human has to act — the tab was closed, the conversation
 * changed underneath us — are deliberately absent: no amount of waiting fixes
 * them, and waiting a minute to say so is strictly worse.
 */
const TRANSIENT_POLL_ERRORS = new Set([
  'browser_timeout',
  'browser_not_connected',
  'instance_not_connected',
  'page_unreachable',
]);

const sleep = (ms) => new Promise((resolve) => {
  const timer = setTimeout(resolve, ms);
  timer.unref?.();
});

/**
 * What is worth keeping from a wire payload.
 *
 * Sizes and outcomes, never the prompt or the reply. Both are conversation
 * text -- one of them is the model's own output -- and a log is the wrong place
 * for it: too big to read, and it ends up in whatever the user pastes into an
 * issue. `chars` answers the question a log can usefully answer, which is
 * whether anything crossed at all.
 */
const wireOut = (params) => ({
  ...(typeof params?.prompt === 'string' ? { chars: params.prompt.length } : {}),
  ...(params?.tabId != null ? { tabId: params.tabId } : {}),
  ...(params?.conversationId ? { want: params.conversationId } : {}),
});

const wireIn = (result) => ({
  ...(typeof result?.text === 'string' ? { chars: result.text.length } : {}),
  ...(result?.started !== undefined ? { started: Boolean(result.started) } : {}),
  ...(result?.generating !== undefined ? { generating: Boolean(result.generating) } : {}),
  ...(result?.conversationId ? { conversationId: result.conversationId } : {}),
  ...(result?.tabId != null ? { tabId: result.tabId } : {}),
});

export function createFlow({ transport, jobs, config, skills = null, shells = null }) {
  /**
   * Skill text for the Flow surface, appended to the setup prompt.
   *
   * **Instructions only.** A skill's `tools` list is meaningless here: Flow
   * does not offer tools, it teaches a protocol, and every command still goes
   * through `aida_call` and the `webShellMode` ceiling. A skill cannot widen
   * what Flow may run.
   *
   * And this text is *disclosed to a third party* — it is typed into
   * chatgpt.com or gemini.google.com. That is exactly why `surfaces` has no
   * default and why a skill has to name `flow` to appear here.
   */
  function flowSkillText(site, shell = null) {
    if (!skills?.skills?.size) return '';
    const chosen = skillsFor({
      skills: skills.skills,
      config,
      surface: 'flow',
      provider: site,
      // The run's own shell, not the machine's list: a Flow run is pinned to
      // one, and a skill for the other one would be teaching commands this run
      // cannot execute.
      shells: shell ? [shell] : [],
      // A web model's window and tool support are the site's business, not
      // something the agent can measure, so capability gates never match here.
      capability: {},
    });
    if (chosen.length === 0) return '';
    const { text } = composeSkills(chosen);
    return text ? `

${text}` : '';
  }

  const runs = new Map();
  const limits = {
    ...DEFAULTS,
    ...(config.flowResultMaxChars ? { resultMaxChars: config.flowResultMaxChars } : {}),
    ...(config.flow ?? {}),
  };

  function snapshot(run) {
    const currentJob = run.currentJobId ? jobs.get(run.currentJobId) : null;
    return {
      id: run.id,
      site: run.site,
      siteLabel: run.siteLabel,
      shell: run.shell,
      shellLabel: run.shellLabel,
      state: run.state,
      stateSince: run.stateSince,
      mode: run.mode,
      visiblePowerShell: run.visiblePowerShell,
      keepAwake: run.keepAwake,
      resultAsFile: run.resultAsFile,
      /** Whether the option can actually do anything on this run's site. */
      canAttach: run.canAttach,
      scriptDirectory: run.scriptDirectory,
      instance: run.instance,
      tabId: run.tabId,
      conversationId: run.conversationId,
      currentCall: run.currentCall,
      // Survives delivery, where `currentCall` is cleared. The panel shows this
      // so the request stays on screen next to the output it produced — the
      // card used to blank at exactly the moment its result arrived, which is
      // when you most want to read the two together.
      lastCall: run.lastCall,
      // The plan, carried separately from the call that last set it so it
      // survives calls that omit it.
      toDoList: run.toDoList,
      currentJobId: run.currentJobId,
      currentOutput: currentJob ? jobs.output(currentJob) : '',
      currentScriptPath: currentJob?.scriptPath ?? null,
      currentScriptCreated: Boolean(currentJob?.scriptCreated),
      awaitingWindowClose: Boolean(currentJob?.awaitingWindowClose),
      pendingResult: Boolean(run.pendingResult),
      pendingCall: Boolean(run.pendingCall),
      pendingParts: run.pendingParts
        ? { callId: run.pendingParts.callId, sent: run.pendingParts.sent, parts: run.pendingParts.parts.length }
        : null,
      lastResult: run.lastResult,
      pauseReason: run.pauseReason,
      error: run.error,
      startedAt: run.startedAt,
      endedAt: run.endedAt,
      history: run.history,
      historyCount: run.historyCount,
    };
  }

  function emit(run, event) {
    run.events.emit('event', event);
  }

  /**
   * Move the run to a new state.
   *
   * A pause outranks every progress state, and that is the whole point of the
   * `force` flag. Previously this guarded only TERMINAL, so a run the user had
   * just paused was silently dragged back out of PAUSED by the next
   * `transition(CALL_DETECTED)` — the pause was lost, the guard two lines
   * later (`if (run.state === PAUSED) return`) could never fire, and the loop
   * ran on spawning a PowerShell window per call. Exactly one call site had
   * been hand-guarded against this; the rest had not, which is why it needs to
   * live here rather than at each caller.
   *
   * Only pause, resume, and the terminal states may cross a pause: pause to
   * deepen it, resume to leave it deliberately, stop/fail because a dead run
   * outranks a paused one.
   */
  function transition(run, state, { force = false } = {}) {
    if (TERMINAL.has(run.state)) return;
    if (!force && PAUSE_HOLDS.has(run.state) && !PAUSE_HOLDS.has(state) && !TERMINAL.has(state)) {
      return;
    }
    // Only on a real change. Several paths re-assert the state they are already
    // in (PAUSING → PAUSED lands on PAUSED from more than one caller), and
    // restarting the clock there would show a run that has been waiting an hour
    // as having waited two seconds — which is the exact question this answers.
    if (state !== run.state) run.stateSince = Date.now();
    run.state = state;
    emit(run, { type: 'state', state });
  }

  /**
   * One agent→browser exchange, logged in both directions.
   *
   * Flow is the feature where the two halves run in different processes and
   * every failure in either looks identical from the panel: a run that stops
   * advancing. These lines carry the run and call id so they can be matched
   * against the extension's own log of the same exchange — `[aida] bridge` in
   * the service-worker console, same method, same call.
   *
   * Polls are the exception. At `pollIntervalMs` they would bury everything
   * else within a minute, so an unchanged one is dropped. What is worth seeing
   * is the transitions — the reply starting, growing, stopping — and that is
   * exactly what survives.
   */
  async function wire(ctx, method, params, options) {
    const at = Date.now();
    const base = {
      method,
      run: ctx?.id ?? null,
      call: ctx?.currentCall?.id ?? ctx?.pendingCall?.id ?? null,
      instance: ctx?.instance ?? null,
    };
    const isPoll = method === 'webchat.poll';
    if (!isPoll) log.info('flow_wire', { dir: 'out', ...base, ...wireOut(params) });
    try {
      const result = await transport.call(method, params, options);
      if (!isPoll || pollChanged(ctx, result)) {
        log.info('flow_wire', { dir: 'in', ...base, ok: true, ms: Date.now() - at, ...wireIn(result) });
      }
      return result;
    } catch (err) {
      // Always logged, polls included: a failing poll is the whole story when a
      // run silently stops advancing.
      log.warn('flow_wire', {
        dir: 'in',
        ...base,
        ok: false,
        ms: Date.now() - at,
        code: err?.code ?? 'browser_error',
        detail: err?.message ?? String(err),
      });
      throw err;
    }
  }

  /** True when this poll says something the last logged one did not. */
  function pollChanged(run, result) {
    const now = {
      started: Boolean(result?.started),
      generating: Boolean(result?.generating),
      chars: typeof result?.text === 'string' ? result.text.length : 0,
    };
    const last = run?.wireLastPoll ?? null;
    if (run) run.wireLastPoll = now;
    return !last ||
      last.started !== now.started ||
      last.generating !== now.generating ||
      last.chars !== now.chars;
  }

  /**
   * Decide what a failed poll means: keep waiting, or stop waiting.
   *
   * Returns `null` to say "sit through it", or the error to act on. A
   * transient code inside the grace window is sat through; the same code still
   * failing at the end of it is returned decorated with how long it lasted, so
   * the pause names the outage rather than only the last symptom of it.
   */
  function tolerate(run, err) {
    if (!TRANSIENT_POLL_ERRORS.has(err?.code)) return err;

    const trouble = (run.pollTrouble ??= { since: Date.now(), count: 0 });
    trouble.count += 1;
    const held = Date.now() - trouble.since;
    if (held < limits.transientGraceMs) {
      // Once, not per poll. `browser_not_connected` fails instantly, so a minute
      // of it is forty attempts and forty identical history rows would bury the
      // run's actual events.
      if (trouble.count === 1) {
        record(run, { type: 'poll_degraded', code: err.code, message: err?.message ?? String(err) });
      }
      return null;
    }
    return Object.assign(
      new Error(`${err?.message ?? err} — still failing after ${trouble.count} polls over ${Math.round(held / 1000)}s.`),
      { code: err.code },
    );
  }

  /** A poll answered again. Say so, once, and forget the outage. */
  /**
   * Take, renew or drop the machine's keep-awake hold for this run.
   *
   * Best effort in every direction. A browser that cannot hold the hold is a
   * reason to log and carry on, never a reason to fail a run that is otherwise
   * working — the worst case is the machine sleeps, which is what happens today
   * anyway. Releasing is fire-and-forget for the same reason, and the hold
   * expires on its own if this process dies before it can let go.
   */
  async function setKeepAwake(run, hold) {
    if (!run.keepAwake) return;
    try {
      await transport.call(
        'power.keepAwake',
        { level: hold ? KEEP_AWAKE_LEVEL : null },
        { timeoutMs: 8_000, instance: run.instance || undefined },
      );
      run.keepAwakeAt = hold ? Date.now() : null;
      if (hold && !run.keepAwakeHeld) {
        run.keepAwakeHeld = true;
        record(run, { type: 'keep_awake', level: KEEP_AWAKE_LEVEL });
      }
      if (!hold) run.keepAwakeHeld = false;
    } catch (err) {
      log.warn('flow_keep_awake_failed', {
        id: run.id,
        hold,
        code: err?.code ?? 'browser_error',
        message: err?.message ?? String(err),
      });
      // Stop trying after a refusal on the way in. Retrying every minute for
      // the length of a run would bury the log to no purpose — the browser
      // said no once and will keep saying it.
      if (hold && !run.keepAwakeHeld) {
        run.keepAwake = false;
        record(run, { type: 'keep_awake_unavailable', code: err?.code ?? 'browser_error' });
      }
    }
  }

  function pollRecovered(run) {
    if (!run.pollTrouble) return;
    const { count, since } = run.pollTrouble;
    run.pollTrouble = null;
    record(run, { type: 'poll_recovered', polls: count, ms: Date.now() - since });
  }

  function record(run, entry) {
    run.history.push({ at: Date.now(), ...entry });
    // Counted separately from the retained window. `history` is trimmed to
    // maxHistory, so its length pins at the cap and stops being a measure of
    // anything — a long run sat at "100 events" forever, and the panel's
    // auto-scroll, which watches the same number for growth, stopped following
    // new events at exactly the point a run got long enough to need it.
    run.historyCount += 1;
    if (run.history.length > limits.maxHistory) run.history.shift();
    emit(run, { type: 'history', ...entry });
  }

  function assertMode(mode) {
    if (!FLOW_MODES.has(mode)) {
      throw Object.assign(new Error('mode must be approve, allowlist, or auto'), {
        code: 'invalid_flow_mode',
      });
    }
    const allowed = effectiveMode(config, 'web', mode);
    if (allowed !== mode) {
      throw Object.assign(
        new Error(
          `Flow mode "${mode}" is not allowed by shellMode=${config.shellMode} and webShellMode=${config.webShellMode}.`,
        ),
        { code: 'flow_mode_not_allowed', allowed },
      );
    }
  }

  async function start({
    site = 'chatgpt',
    mode = 'approve',
    instance = null,
    shell = null,
    visiblePowerShell = config.visiblePowerShell ?? false,
    keepAwake = config.flowKeepAwake ?? false,
    resultAsFile = config.flowResultAsFile ?? true,
  } = {}) {
    assertMode(mode);
    // Fixed for the run, not chosen per call. The page cannot name a shell for
    // the same reason it cannot name a cwd, a timeout or a policy mode
    // ([D38](../../../SUMMARIZE.md#d38)): those are the operator's settings, and
    // a payload that could pick its own interpreter would be choosing which
    // rules its command answers to. It is also the honest shape — the setup
    // prompt teaches one shell's syntax for the whole conversation, and a model
    // switching dialects mid-run against a prompt that says otherwise is a
    // failure with nothing to point at.
    const resolvedShell = shells?.get?.(shell) ?? null;
    if (!resolvedShell) {
      throw Object.assign(
        new Error(shell
          ? `${shell} is not installed on this machine`
          : 'no supported shell is installed on this machine'),
        { code: 'shell_not_found', shells: shells?.ids ?? [] },
      );
    }
    if (typeof visiblePowerShell !== 'boolean') {
      throw Object.assign(new Error('visiblePowerShell must be true or false'), {
        code: 'invalid_visible_powershell',
      });
    }
    if (!FLOW_SITES.has(site)) {
      throw Object.assign(
        new Error(`Flow cannot drive "${site}". Proven sites: ${[...FLOW_SITES].join(', ')}.`),
        { code: 'invalid_flow_site' },
      );
    }
    if (typeof keepAwake !== 'boolean') {
      throw Object.assign(new Error('keepAwake must be true or false'), {
        code: 'invalid_keep_awake',
      });
    }
    if (typeof resultAsFile !== 'boolean') {
      throw Object.assign(new Error('resultAsFile must be true or false'), {
        code: 'invalid_result_as_file',
      });
    }
    const live = [...runs.values()].find((run) => !TERMINAL.has(run.state));
    if (live) {
      throw Object.assign(new Error(`Flow ${live.id} is already active.`), {
        code: 'flow_already_active',
      });
    }

    const bound = await wire(
      { id: null, instance: instance || null },
      'webchat.bind',
      { site, requireConversation: true },
      { timeoutMs: 20_000, instance: instance || undefined },
    );
    if (!bound.conversationId) {
      throw Object.assign(
        new Error(`Flow requires a signed-in ${bound.site ?? site} conversation whose URL carries a conversation id.`),
        { code: 'conversation_required' },
      );
    }
    const run = {
      id: randomUUID(),
      /** Which chat site this run drives. Every wire call carries it. */
      site,
      /** Its display name, read back from the page rather than assumed. */
      siteLabel: bound.label ?? site,
      state: FLOW_STATE.IDLE,
      /**
       * When the run entered its current state.
       *
       * Flow has no turn timeout on purpose — you may want to type in the
       * conversation yourself, and a run that waits an hour for you is working
       * exactly as intended. The cost is that "idle because the model asked a
       * question" and "idle because something broke" look identical in the
       * panel. This is what tells them apart, without imposing a deadline on
       * either.
       */
      stateSince: Date.now(),
      mode,
      /** Which shell every call in this run is written for, and executed by. */
      shell: resolvedShell.id,
      shellLabel: resolvedShell.label,
      visiblePowerShell,
      /** Whether this run asks the browser to keep the machine awake. */
      keepAwake,
      /** When the hold was last renewed, so the loop can refresh it. */
      keepAwakeAt: null,
      keepAwakeHeld: false,
      /**
       * Whether a result the conversation refuses may be sent as a file instead.
       *
       * Only ever reached *after* a refusal, so leaving it on costs nothing on a
       * result that fits — which is almost all of them.
       */
      resultAsFile,
      /**
       * Whether this site can take a file at all, answered by the adapter via
       * the bind rather than by a list kept here. Two lists is one to forget.
       */
      canAttach: Boolean(bound.canAttach),
      /**
       * One directory per conversation, not one for all of Flow.
       *
       * Every run used to share `aida-temp-script`, so two runs writing
       * `output.csv` — or two calls named the same id in different
       * conversations — overwrote each other, and the only clue was a result
       * that made no sense. Named from the site and the conversation id, both
       * of which are stable for the life of the run and neither of which is
       * user text ([D98](../../SUMMARIZE.md#d98)).
       */
      scriptDirectory: flowWorkdir(config, {
        site,
        conversationId: bound.conversationId,
      }),
      instance: instance || null,
      tabId: bound.tabId,
      conversationId: bound.conversationId ?? null,
      baseline: bound.before,
      currentCall: null,
      currentJobId: null,
      pendingResult: null,
      pendingCall: null,
      lastResult: null,
      pauseReason: null,
      error: null,
      seenCallIds: new Set(),
      history: [],
      /** Everything ever recorded, including entries trimmed out of `history`. */
      historyCount: 0,
      events: new EventEmitter(),
      startedAt: Date.now(),
      endedAt: null,
      candidate: null,
      candidateEverGenerating: false,
      /** Whether this candidate's incomplete-payload hold has been recorded. */
      candidateHeld: false,
      quietSince: null,
      /** Last poll shape actually logged, so unchanged ones stay out of the log. */
      wireLastPoll: null,
      /**
       * The run of consecutive failing polls being sat through, if any:
       * `{ since, count }`. Null whenever the browser is answering.
       */
      pollTrouble: null,
      /**
       * The parted result currently being pulled: `{ callId, parts, sent }`.
       * Only ever one — a new command call supersedes it, because the model
       * moving on is the clearest possible signal it is done paging.
       */
      pendingParts: null,
      /** The most recent accepted call, kept after `currentCall` is cleared. */
      lastCall: null,
      /**
       * The model's plan, as last sent on a call: `[{ task, isDone }]`.
       *
       * Held on the run rather than read off `lastCall`, because a call may
       * legitimately omit it — a one-off command in the middle of a plan — and
       * reading it from the call would blank the plan on screen every time
       * that happened. A list that is sent replaces this one wholesale, which
       * is what the setup prompt asks for: a shorter list means the model
       * dropped steps, not that they finished.
       */
      toDoList: null,
    };
    runs.set(run.id, run);

    // Teach the web model the protocol in-band. A page cannot discover the
    // localhost API or bearer token, and it never receives either one.
    // Through the same busy-retry as every other submit. Start is where a
    // stuck Stop control is *most* likely to be met: the conversation has
    // usually just been used by hand, which is how it got left in that state.
    let submitted;
    try {
      submitted = await submitOnce(
        run,
        flowSetupPrompt({
          scriptDirectory: run.scriptDirectory,
          commandTimeoutMs: config.commandTimeoutMs,
          siteLabel: run.siteLabel,
          shell: resolvedShell,
        }) + flowSkillText(run.site, resolvedShell.id),
        null,
      );
    } catch (err) {
      fail(run, err);
      throw err;
    }
    run.baseline = submitted.before ?? run.baseline;
    run.conversationId ??= submitted.conversationId ?? null;
    transition(run, FLOW_STATE.WAITING_REPLY);
    record(run, {
      type: 'started',
      mode,
      shell: run.shell,
      shellLabel: run.shellLabel,
      visiblePowerShell,
      keepAwake,
      resultAsFile: run.resultAsFile && run.canAttach,
      scriptDirectory: run.scriptDirectory,
      conversationId: run.conversationId,
    });
    // After the run exists and its first message is out, so a failure to start
    // never leaves a hold behind. Not awaited: the machine's sleep timer is not
    // worth delaying the first poll for.
    setKeepAwake(run, true);
    loop(run).catch((err) => fail(run, err));
    return run;
  }

  /**
   * Report the ChatGPT conversation on the active tab without binding a run.
   *
   * `requireConversation` is deliberately **false** here. "This tab has no
   * conversation id" is the answer the caller is asking for, and start()
   * already refuses that case with its own message — so raising it as an error
   * again would leave the check able to confirm only what would have worked
   * anyway. The useful answer is the negative one.
   *
   * Read-only: it probes the page and reads the tab URL, exactly as start()
   * does, but creates no run and changes nothing.
   */
  async function detectConversation({ site = 'chatgpt', instance = null } = {}) {
    const bound = await wire(
      { id: null, instance: instance || null },
      'webchat.bind',
      { site, requireConversation: false },
      { timeoutMs: 20_000, instance: instance || undefined },
    );
    return {
      site: bound.site ?? site,
      tabId: bound.tabId ?? null,
      conversationId: bound.conversationId ?? null,
      instance: instance || null,
      at: Date.now(),
    };
  }

  function fail(run, err) {
    if (TERMINAL.has(run.state)) return;
    setKeepAwake(run, false);
    run.error = { code: err?.code ?? 'flow_failed', message: err?.message ?? String(err) };
    run.endedAt = Date.now();
    transition(run, FLOW_STATE.FAILED);
    record(run, { type: 'failed', ...run.error });
    log.error('flow_failed', { id: run.id, ...run.error });
  }

  function pauseForConversation(run, err) {
    run.pauseReason = 'conversation_unavailable';
    run.error = { code: err?.code ?? 'conversation_unavailable', message: err?.message ?? String(err) };
    transition(run, FLOW_STATE.PAUSED);
    record(run, { type: 'paused', reason: run.pauseReason, error: run.error });
  }

  /**
   * Put one message in the conversation and record where the transcript stood.
   *
   * Shared by the result path and the part path so both update `baseline` the
   * same way — a part sent without moving the baseline would leave the loop
   * re-reading the message that requested it.
   */
  async function submitToConversation(run, prompt, { attachment = null } = {}) {
    const submitted = await submitOnce(run, prompt, attachment);
    run.baseline = submitted.before ?? run.baseline;
    run.conversationId ??= submitted.conversationId ?? null;
    return submitted;
  }

  function rawSubmit(run, prompt, attachment) {
    return wire(
      run,
      'webchat.submit',
      {
        site: run.site,
        tabId: run.tabId,
        prompt,
        ...(attachment ? { attachment } : {}),
        conversationId: run.conversationId,
        focus: true,
      },
      // Longer when a file rides along: the upload is server-side and the
      // extension waits for the site to confirm it before typing anything.
      // Measured at 4.5s for 28,491 characters on an idle tab, and a
      // backgrounded tab is slower still.
      { timeoutMs: attachment ? 150_000 : 60_000, instance: run.instance || undefined },
    );
  }

  /**
   * Submit, and if the page says it is busy, reload it once and try again.
   *
   * A chat site that leaves its Stop control mounted on a finished reply pins
   * `generating` true for good: every submit is refused as `busy`, and the run
   * dies on a page that is doing nothing. Observed on ChatGPT here, and it is
   * [D22] for Claude. A reload is the only thing that clears it, and it is
   * exactly what a person does by hand before pressing Start again.
   *
   * **Retrying is safe here specifically, and nowhere else.** The general rule
   * is that a submit is never repeated, because one that already landed
   * double-sends the prompt (PLAN §16). That rule is about failures *after*
   * typing. `busy` is raised by a pre-flight check — `pageProbe` and
   * `stillWriting` both run before `pageAttach` and `pageSubmit` — so nothing
   * has been typed and nothing has been sent. There is no message to duplicate.
   *
   * Once only. A page that is still busy after a reload is genuinely busy, or
   * genuinely broken, and reloading in a loop would keep destroying the reply
   * it is waiting for.
   */
  async function submitOnce(run, prompt, attachment) {
    try {
      return await rawSubmit(run, prompt, attachment);
    } catch (err) {
      if (err?.code !== 'busy') throw err;

      record(run, { type: 'busy_reload', site: run.site });
      log.warn('flow_busy_reload', { id: run.id, site: run.site });

      try {
        await wire(
          run,
          'webchat.reload',
          { site: run.site, tabId: run.tabId },
          { timeoutMs: 60_000, instance: run.instance || undefined },
        );
      } catch (reloadErr) {
        // Say which step failed. "tab_closed" while reloading is a different
        // problem from a page that will not stop generating, and reporting the
        // busy error here would send someone looking at the wrong thing.
        throw reloadErr;
      }

      try {
        return await rawSubmit(run, prompt, attachment);
      } catch (again) {
        if (again?.code !== 'busy') throw again;
        // A distinct code, because the two mean different things: the first is
        // usually a stuck control, and this one means the page really is
        // working — or is broken in a way a reload does not fix.
        throw Object.assign(
          new Error(`${run.siteLabel} is still generating after a reload.`),
          { code: 'busy_after_reload' },
        );
      }
    }
  }

  async function deliverResult(run) {
    while (run.state === FLOW_STATE.PAUSED || run.state === FLOW_STATE.PAUSING) {
      if (TERMINAL.has(run.state)) return;
      await sleep(100);
    }
    if (!run.pendingResult || TERMINAL.has(run.state)) return;

    transition(run, FLOW_STATE.SENDING_RESULT);
    const result = run.pendingResult;

    // Split before sending, not after a refusal: a message the composer rejects
    // is a silent failure everywhere except the check added for it, and sizing
    // the payload up front is the cheaper half of the fix.
    // Colour is for the panel, which renders it. Strip before splitting, not
    // after: parts are sized against what actually crosses the wire, and escape
    // sequences would otherwise eat into a budget the model never sees the
    // benefit of. `run.lastResult` keeps the raw text, so the panel still has
    // its colour.
    const wire = typeof result.output === 'string'
      ? { ...result, output: stripAnsi(result.output) }
      : result;

    // Step 1: the whole thing, in the composer.
    //
    // It used to be pre-split at `resultMaxChars` whether or not the
    // conversation would have taken it whole, and that is what produced the
    // chains this ladder exists to avoid: at 8,000 characters a 256KB output is
    // 33 parts, so 33 messages from AIDA and 32 replies asking for the next.
    // The size limit belongs to the site and we do not know it, so stop
    // guessing and let the site answer — `send_rejected` is a real answer, and
    // it is cheap, because it is only reached by messages that were too big
    // anyway.
    try {
      await submitToConversation(run, aidaResultPrompt(wire, { siteLabel: run.siteLabel, shellLabel: run.shellLabel }));
      return settleDelivered(run, result, {});
    } catch (err) {
      if (CONVERSATION_ERRORS.has(err?.code)) {
        pauseForConversation(run, err);
        return;
      }
      if (err?.code !== 'send_rejected') throw err;
      record(run, { type: 'send_rejected', callId: result.callId, chars: err.chars ?? null });
    }

    // Step 2: too long for the composer, so stop using the composer for it.
    //
    // A file is not subject to whatever the message limit is, the model reads it
    // directly, and it costs one message instead of a chain. Only offered where
    // the adapter says the site can take one — `canAttach` comes back from the
    // bind rather than from a list kept here.
    if (run.resultAsFile && run.canAttach && wire.status !== 'rejected' && wire.output) {
      try {
        await submitToConversation(run, aidaResultPrompt(asFileResult(wire), { siteLabel: run.siteLabel, shellLabel: run.shellLabel }), {
          attachment: {
            name: attachmentName(result.callId),
            text: wire.output,
            mime: 'text/plain',
          },
        });
        return settleDelivered(run, result, { attached: true, chars: wire.output.length });
      } catch (err) {
        if (CONVERSATION_ERRORS.has(err?.code)) {
          pauseForConversation(run, err);
          return;
        }
        if (err?.code !== 'attach_failed' && err?.code !== 'send_rejected') throw err;
        // Not fatal, and deliberately not the end of the road: the output still
        // has to reach the model somehow, and the part chain below still works.
        record(run, { type: 'attach_failed', callId: result.callId, reason: err.detail ?? err.code });
      }
    }

    // Step 3: no file, so back to paging it through the composer.
    //
    // A rejection is AIDA talking, not command output: a short diagnostic that
    // must arrive whole. Parting one is both absurd and destructive — it would
    // replace the chain the model is still pulling with a two-part error
    // message, which is exactly what a mistyped part request used to do.
    const parts = wire.status === 'rejected'
      ? [wire]
      : splitResult(wire, limits.resultMaxChars);
    // Only ever *set* a chain here, never clear one. Chains end at their own
    // last part, at the next command, or at stop().
    if (parts.length > 1) run.pendingParts = { callId: result.callId, parts, sent: 0 };
    try {
      await submitToConversation(run, aidaResultPrompt(parts[0], { siteLabel: run.siteLabel, shellLabel: run.shellLabel }));
    } catch (err) {
      if (CONVERSATION_ERRORS.has(err?.code)) {
        pauseForConversation(run, err);
        return;
      }
      if (err?.code !== 'send_rejected') throw err;
      run.pendingParts = null;
      return deliverUndeliverable(run, result, err);
    }
    if (TERMINAL.has(run.state)) return;
    if (run.pendingParts) run.pendingParts.sent = 1;
    return settleDelivered(run, result, parts.length > 1 ? { part: 1, parts: parts.length } : {});
  }

  /** The bookkeeping every successful delivery does, whichever rung sent it. */
  function settleDelivered(run, result, extra) {
    if (TERMINAL.has(run.state)) return;
    run.pendingResult = null;
    run.lastResult = result;
    run.currentCall = null;
    run.currentJobId = null;
    record(run, { type: 'result_sent', callId: result.callId, status: result.status, ...extra });
    if (run.state === FLOW_STATE.PAUSING || run.state === FLOW_STATE.PAUSED) {
      transition(run, FLOW_STATE.PAUSED);
    } else {
      transition(run, FLOW_STATE.WAITING_REPLY);
    }
  }

  /**
   * The same result with its output moved out of the message and into the file.
   *
   * A short preview stays inline on purpose. The model can then tell what it is
   * looking at — and often answer — without opening the attachment at all, and
   * a result whose output is entirely elsewhere reads like a result that failed.
   */
  function asFileResult(wire) {
    const lines = wire.output.split('\n');
    const preview = lines.length <= PREVIEW_LINES * 2
      ? wire.output
      : [
        ...lines.slice(0, PREVIEW_LINES),
        `... ${lines.length - PREVIEW_LINES * 2} more lines in the attached file ...`,
        ...lines.slice(-PREVIEW_LINES),
      ].join('\n');
    return {
      ...wire,
      output: preview,
      outputChars: wire.output.length,
      outputLines: lines.length,
      attachedAs: attachmentName(wire.callId),
    };
  }

  const attachmentName = (callId) => `${String(callId ?? 'aida-result').replace(/[^\w.-]+/g, '-')}.txt`;

  /**
   * Last resort when even a halved part is refused.
   *
   * Sends a result carrying **no output at all** — just the verdict, the size,
   * and where the full text is on disk. That is the smallest honest message
   * that still lets the model continue: it knows the command ran, whether it
   * succeeded, and how to read the output itself.
   *
   * If even that is refused the run pauses rather than fails. The work is done
   * and the output is on disk; a failed run would throw away a recoverable
   * situation, and Resume retries the delivery once the user has cleared
   * whatever the conversation is unhappy about.
   */
  async function deliverUndeliverable(run, result, err) {
    run.pendingParts = null;
    const notice = {
      callId: result.callId,
      status: result.status,
      exitCode: result.exitCode ?? null,
      error: 'output_undeliverable',
      output: '',
      // The size the model would have received, so stripped: quoting a count
      // that includes escape sequences would overstate what it is missing.
      outputChars: stripAnsi(result.output ?? '').length,
      ...(result.outputPath ? { outputPath: result.outputPath } : {}),
      ...(result.scriptPath ? { scriptPath: result.scriptPath } : {}),
    };
    try {
      await submitToConversation(run, aidaResultPrompt(notice, { siteLabel: run.siteLabel, shellLabel: run.shellLabel }));
    } catch (noticeErr) {
      if (CONVERSATION_ERRORS.has(noticeErr?.code)) {
        pauseForConversation(run, noticeErr);
        return;
      }
      run.pauseReason = 'result_undeliverable';
      run.error = {
        code: 'result_undeliverable',
        message: `The conversation refused the result of "${result.callId}" (${err?.message ?? 'message rejected'}). The full output is on disk; Resume to try again.`,
      };
      transition(run, FLOW_STATE.PAUSED);
      record(run, { type: 'paused', reason: run.pauseReason, error: run.error });
      return;
    }
    if (TERMINAL.has(run.state)) return;
    run.pendingResult = null;
    run.lastResult = notice;
    run.currentCall = null;
    run.currentJobId = null;
    record(run, { type: 'result_sent', callId: result.callId, status: notice.status, outputOmitted: true });
    transition(run, run.state === FLOW_STATE.PAUSING ? FLOW_STATE.PAUSED : FLOW_STATE.WAITING_REPLY);
  }

  /**
   * Answer a part request.
   *
   * Anything that cannot be served is answered rather than ignored. A model that
   * asks for a part and hears nothing back waits forever, and "waits forever" is
   * the failure this whole feature exists to remove — so an unknown id, a stale
   * chain or an out-of-range index all come back as a rejected result the model
   * can read and recover from.
   */
  async function sendPart(run, request) {
    const pending = run.pendingParts;
    const reject = (error, detail) => {
      run.pendingResult = { callId: request.id, status: 'rejected', error, output: detail };
      record(run, { type: 'part_rejected', callId: request.id, part: request.part, reason: error });
      return deliverResult(run);
    };

    if (!pending || pending.callId !== request.id) {
      return reject(
        'unknown_part',
        `No parted result is waiting for call "${request.id}". Parts are only available for the result immediately before this request.`,
      );
    }
    if (request.part < 1 || request.part > pending.parts.length) {
      return reject(
        'unknown_part',
        `Call "${request.id}" has ${pending.parts.length} parts; part ${request.part} does not exist.`,
      );
    }

    const part = pending.parts[request.part - 1];
    transition(run, FLOW_STATE.SENDING_RESULT);
    try {
      await submitToConversation(run, aidaResultPrompt(part, { siteLabel: run.siteLabel, shellLabel: run.shellLabel }));
    } catch (err) {
      if (CONVERSATION_ERRORS.has(err?.code)) {
        pauseForConversation(run, err);
        return;
      }
      if (err?.code !== 'send_rejected') throw err;
      // A part sized to fit was still refused, so the configured size is wrong
      // for this conversation and re-sending the same chain would loop. Say so
      // once and point at the file, which does not go through the composer.
      record(run, { type: 'send_rejected', callId: request.id, part: request.part });
      run.pendingParts = null;
      return reject(
        'part_undeliverable',
        `Part ${request.part} was refused by the conversation as too long. Read the full output from outputPath instead: ${part.outputPath ?? '(not saved)'}`,
      );
    }
    if (TERMINAL.has(run.state)) return;
    pending.sent = Math.max(pending.sent, request.part);
    record(run, {
      type: 'part_sent',
      callId: request.id,
      part: request.part,
      parts: pending.parts.length,
    });
    // The chain is done once the last part is out. Holding the array after that
    // would let a much later request re-send stale output as if it were fresh.
    if (request.part >= pending.parts.length) run.pendingParts = null;
    if (run.state === FLOW_STATE.PAUSING || run.state === FLOW_STATE.PAUSED) {
      transition(run, FLOW_STATE.PAUSED);
    } else {
      transition(run, FLOW_STATE.WAITING_REPLY);
    }
  }

  function resultFor(run, job) {
    const output = jobs.output(job);
    if (job.state === JOB_STATE.DENIED) {
      return {
        callId: run.currentCall.id,
        status: 'denied',
        exitCode: null,
        output: '',
        truncated: false,
      };
    }
    if (job.state === JOB_STATE.FAILED) {
      return {
        callId: run.currentCall.id,
        status: 'failed',
        exitCode: null,
        output,
        error: job.error ?? 'job_failed',
        truncated: Boolean(job.truncated),
        scriptPath: job.scriptCreated ? job.scriptPath : null,
      };
    }
    // `commandExitCode` rather than `exitCode`: on a visible job the latter is
    // still null while the console sits at its close prompt, and reporting a
    // null code would turn every successful visible command into an "error".
    const exitCode = job.commandExitCode ?? job.exitCode;
    const outputPath = output.length > limits.resultMaxChars
      ? spillOutput(run, job, output)
      : null;
    return {
      callId: run.currentCall.id,
      status: exitCode === 0 ? 'ok' : 'error',
      exitCode,
      output,
      truncated: Boolean(job.truncated),
      killed: Boolean(job.killed),
      // Named, because otherwise it arrives as a non-zero exit with partial
      // output — which is what a *broken script* looks like. The model then
      // rewrites a command that was never wrong and hits the same wall again.
      // `killed` cannot carry this: it is equally true for a user stop and for
      // the output cap.
      ...(job.timedOut ? { error: 'timeout', timeoutMs: job.timeoutMs ?? null } : {}),
      scriptPath: job.scriptCreated ? job.scriptPath : null,
      ...(outputPath ? { outputPath } : {}),
    };
  }

  /**
   * Keep the whole output on disk before any of it is handed back.
   *
   * The chat window is a lossy channel — a part chain can be abandoned, a run
   * stopped, a message refused — and the job buffer dies with the agent. The
   * file is the copy that survives all three, and it gives the model a faster
   * route than pulling every part: read it with PowerShell instead.
   *
   * A failure to write is not a failure of the call. The command already ran;
   * refusing to report its result because a log file could not be created would
   * turn a working call into a broken one.
   */
  function spillOutput(run, job, output) {
    if (!run.scriptDirectory || !output) return null;
    try {
      const path = flowOutputPath(run.scriptDirectory, run.currentCall.id, job.id);
      // Stripped: this file exists to be read back with Get-Content, by the
      // model or by a person in an editor. Escape sequences would arrive as
      // gibberish in both.
      writeFlowOutput(path, stripAnsi(output));
      return path;
    } catch (err) {
      log.warn('flow_output_spill_failed', { id: run.id, message: err?.message ?? String(err) });
      return null;
    }
  }

  /**
   * Split a result whose output will not fit in one message.
   *
   * Returns the parts to send, newest-first delivery being the caller's job.
   * Only `output` is sliced — every part carries the full status, exit code and
   * paths, so a model that stops pulling early still knows what happened rather
   * than holding a fragment with no verdict attached.
   */
  function splitResult(result, maxChars) {
    const output = typeof result.output === 'string' ? result.output : '';
    if (output.length <= maxChars) return [{ ...result, part: 1, parts: 1 }];

    const chunks = [];
    for (let at = 0; at < output.length; at += maxChars) {
      chunks.push(output.slice(at, at + maxChars));
    }
    return chunks.map((chunk, index) => ({
      ...result,
      output: chunk,
      part: index + 1,
      parts: chunks.length,
      outputChars: output.length,
    }));
  }

  async function executeCall(run, call) {
    if (run.seenCallIds.has(call.id)) {
      run.pendingResult = {
        callId: call.id,
        status: 'rejected',
        error: 'duplicate_call_id',
        output: '',
      };
      record(run, { type: 'call_rejected', callId: call.id, reason: 'duplicate_call_id' });
      return deliverResult(run);
    }
    run.seenCallIds.add(call.id);
    // The model issued a new command, so it is finished with the previous
    // result's parts. Dropping them here is what stops a much later part request
    // from re-sending stale output as if it belonged to the current call.
    run.pendingParts = null;
    run.currentCall = call;
    run.lastCall = call;
    // Only when the call carried one. An omitted list means "no change", not
    // "the plan is finished" — see the field's note on the run.
    if (call.toDoList?.length) run.toDoList = call.toDoList;
    transition(run, FLOW_STATE.CALL_DETECTED);
    record(run, { type: 'call', callId: call.id, command: call.command, purpose: call.purpose });
    return runCurrentCall(run);
  }

  /**
   * Execute the accepted call, unless the run is paused.
   *
   * Split from executeCall so a pause here can be *resumed* rather than
   * dropped. The call is already in `seenCallIds`, so replaying it through
   * executeCall would bounce off the duplicate check and answer ChatGPT with
   * `duplicate_call_id` — and simply returning would leave the run waiting for
   * a message ChatGPT has already sent and will not repeat.
   */
  async function runCurrentCall(run) {
    const call = run.currentCall;
    if (!call || TERMINAL.has(run.state)) return;

    // PAUSING counts, not just PAUSED. "Finish the turn in flight, start
    // nothing new" is the whole contract, and there is no turn in flight yet.
    if (PAUSE_HOLDS.has(run.state)) {
      run.pendingCall = call;
      return;
    }
    run.pendingCall = null;

    const job = jobs.create({
      command: call.command,
      origin: 'web',
      mode: run.mode,
      // The run's shell, never the call's. Pinned at start with the prompt that
      // taught its syntax.
      shell: run.shell,
      visiblePowerShell: run.visiblePowerShell,
      scriptDirectory: run.scriptDirectory,
      scriptName: call.id,
      // Run *in* the script directory, so a relative path in a model-authored
      // command writes there rather than into the repository root. The setup
      // prompt tells the model this, and it has to be true before it is said.
      // The directory already exists by now: materializing the .ps1 creates it
      // before the process is spawned.
      cwd: run.scriptDirectory || undefined,
    });
    run.currentJobId = job.id;

    if (job.state === JOB_STATE.DENIED) {
      run.pendingResult = resultFor(run, job);
      return deliverResult(run);
    }

    if (job.state === JOB_STATE.AWAITING_APPROVAL) {
      transition(run, FLOW_STATE.AWAITING_APPROVAL);
      record(run, { type: 'approval_required', jobId: job.id, callId: call.id });
      const approved = await jobs.awaitDecision(job);
      if (TERMINAL.has(run.state)) return;
      if (!approved) {
        run.pendingResult = resultFor(run, job);
        return deliverResult(run);
      }
    } else {
      jobs.start(job);
    }

    if (run.state !== FLOW_STATE.PAUSING && run.state !== FLOW_STATE.PAUSED) {
      transition(run, FLOW_STATE.RUNNING);
    }
    record(run, {
      type: 'job_started',
      jobId: job.id,
      callId: call.id,
      scriptPath: job.scriptPath,
      scriptCreated: job.scriptCreated,
    });
    // The command, not the window. A visible console stays on the desktop at
    // its "press Enter to close" prompt for as long as the user wants to read
    // it, and waiting for that keypress would put a human in the middle of
    // every step of a chain that is meant to run on its own.
    await jobs.awaitCommandExit(job);
    if (TERMINAL.has(run.state)) return;

    run.pendingResult = resultFor(run, job);
    record(run, {
      type: 'job_finished',
      jobId: job.id,
      callId: call.id,
      exitCode: job.commandExitCode ?? job.exitCode,
      killed: job.killed,
      timedOut: Boolean(job.timedOut),
      windowOpen: Boolean(job.awaitingWindowClose),
    });
    if (run.state === FLOW_STATE.PAUSING || run.state === FLOW_STATE.PAUSED) {
      transition(run, FLOW_STATE.PAUSED);
      return;
    }
    await deliverResult(run);
  }

  /**
   * Look at the message once more before refusing it.
   *
   * A refusal is delivered by *sending a message*, and sending re-baselines the
   * run past everything currently on screen. So a message that had grown since
   * it was settled — the rest of a call that was still streaming — is not just
   * missed, it becomes unreachable: valid, present in the transcript, and
   * permanently behind the baseline. That is how call 137 disappeared.
   *
   * Polled against the baseline the run held *before* the settle, so the same
   * message reads as new and comes back in full. Best effort by design: a
   * failure here must not turn a refusal into a failed run, and the refusal
   * that follows is still correct — just about older text.
   */
  async function regrown(run, settled, priorBaseline) {
    if (!priorBaseline) return null;
    let state;
    try {
      state = await wire(
        run,
        'webchat.poll',
        { site: run.site, tabId: run.tabId, before: priorBaseline },
        { timeoutMs: 20_000, instance: run.instance || undefined },
      );
    } catch {
      return null;
    }
    const text = typeof state?.text === 'string' ? state.text : '';
    if (!state?.started || text.length <= settled.length) return null;
    run.baseline = state.before ?? run.baseline;
    return text;
  }

  async function consumeAssistant(run, text, priorBaseline = null) {
    let call;
    try {
      call = parseAidaCall(text);
    } catch (err) {
      // `priorBaseline` is passed only on the first attempt, so this can happen
      // at most once — a message that is still wrong when re-read is refused.
      const fuller = await regrown(run, text, priorBaseline);
      if (fuller) {
        record(run, { type: 'reread', was: text.length, now: fuller.length });
        return consumeAssistant(run, fuller);
      }
      record(run, { type: 'protocol_error', code: err.code, message: err.message });
      run.pendingResult = {
        callId: null,
        status: 'rejected',
        error: err.code,
        output: err.message,
      };
      await deliverResult(run);
      return;
    }
    if (!call) {
      record(run, { type: 'assistant_message', chars: text.length });
      return;
    }
    // A part request runs nothing and reuses the original id on purpose, so it
    // must bypass executeCall entirely — the duplicate-id guard there would
    // answer every request after the first with `duplicate_call_id`.
    if (call.kind === 'part_request') {
      record(run, { type: 'part_requested', callId: call.id, part: call.part });
      await sendPart(run, call);
      return;
    }
    await executeCall(run, call);
  }

  async function loop(run) {
    for (;;) {
      if (TERMINAL.has(run.state)) return;
      // Renewed here rather than on a timer of its own, and above the pause
      // check on purpose: a pause is someone stepping away from the desk, which
      // is exactly when the machine must not go to sleep underneath the run.
      if (run.keepAwake && run.keepAwakeAt &&
          Date.now() - run.keepAwakeAt >= limits.keepAwakeRefreshMs) {
        await setKeepAwake(run, true);
      }
      if (run.state === FLOW_STATE.PAUSED || run.state === FLOW_STATE.PAUSING) {
        await sleep(100);
        continue;
      }
      if (run.pendingResult) {
        await deliverResult(run);
        continue;
      }
      // A call accepted just as the user paused. Run it now rather than going
      // back to polling: ChatGPT has already spoken and will not say it again.
      if (run.pendingCall) {
        await runCurrentCall(run);
        continue;
      }

      await sleep(limits.pollIntervalMs);
      if (run.state === FLOW_STATE.PAUSED || run.state === FLOW_STATE.PAUSING || TERMINAL.has(run.state)) {
        continue;
      }
      let state;
      try {
        state = await wire(
          run,
          'webchat.poll',
          { site: run.site, tabId: run.tabId, before: run.baseline },
          { timeoutMs: 20_000, instance: run.instance || undefined },
        );
      } catch (err) {
        // Transient first: `browser_timeout` and friends are in both sets, and
        // in the poll path the grace window wins. The submit paths consult
        // CONVERSATION_ERRORS directly and keep parking on the first failure.
        const fatal = tolerate(run, err);
        if (!fatal) continue;
        if (CONVERSATION_ERRORS.has(fatal.code)) {
          pauseForConversation(run, fatal);
          continue;
        }
        throw fatal;
      }
      pollRecovered(run);

      if (run.conversationId && state.conversationId !== run.conversationId) {
        pauseForConversation(
          run,
          Object.assign(new Error('The bound ChatGPT conversation changed.'), {
            code: 'conversation_changed',
          }),
        );
        continue;
      }
      run.conversationId ??= state.conversationId ?? null;
      if (!state.started || !state.text) continue;
      if (state.generating) {
        run.candidate = state.text;
        run.candidateEverGenerating = true;
        run.quietSince = null;
        continue;
      }
      if (state.text !== run.candidate) {
        run.candidate = state.text;
        run.quietSince = Date.now();
        run.candidateHeld = false;
        continue;
      }
      run.quietSince ??= Date.now();

      // An `aida_call` whose JSON has not closed means the message is still
      // being written far more often than it means the reply was truncated.
      //
      // The ordinary window is `quietMs` (1.2s) against a poll every 1.5s —
      // one poll of stillness. A 20,000 character call streams for many
      // seconds, and one pause in rendering inside that stream is enough to
      // settle the turn on half a message. Call 137 was refused that way: a
      // complete, valid command, read in half, answered with "your reply hit
      // its own length limit", and then buried when the refusal re-baselined
      // past the finished text.
      //
      // So an unclosed payload raises the bar rather than removing it. Waiting
      // costs seconds; settling early costs the call.
      const incomplete = payloadIncomplete(state.text);
      const quietRequired = incomplete
        ? limits.incompleteQuietMs
        : run.candidateEverGenerating ? limits.quietMs : limits.quietMs * 3;
      if (Date.now() - run.quietSince < quietRequired) {
        // Once per candidate. A held turn otherwise looks identical to a run
        // that has simply gone quiet, which is the thing hardest to diagnose.
        if (incomplete && !run.candidateHeld) {
          run.candidateHeld = true;
          record(run, { type: 'call_incomplete', chars: state.text.length });
        }
        continue;
      }

      // Re-checked here because the poll and the quiet window are seconds of
      // awaiting during which a pause can land. The check at the top of the
      // iteration is too early to see it, and this is the last point before
      // the run would commit to executing something.
      // Kept so a refusal can look at the message again before answering it.
      // Advancing the baseline is what makes a settle irreversible.
      const settledFrom = run.baseline;
      run.baseline = state.before ?? {
        count: run.baseline?.count ?? 0,
        text: state.text,
      };
      run.candidate = null;
      run.candidateEverGenerating = false;
      run.candidateHeld = false;
      run.quietSince = null;
      await consumeAssistant(run, state.text, settledFrom);
    }
  }

  function pause(id) {
    const run = runs.get(id);
    if (!run) return null;
    if (TERMINAL.has(run.state) || run.state === FLOW_STATE.PAUSED || run.state === FLOW_STATE.PAUSING) {
      return run;
    }

    run.pauseReason = 'user';
    if (run.state === FLOW_STATE.RUNNING || run.state === FLOW_STATE.SENDING_RESULT) {
      transition(run, FLOW_STATE.PAUSING);
    } else {
      if (run.state === FLOW_STATE.AWAITING_APPROVAL && run.currentJobId) {
        jobs.pauseApproval(run.currentJobId);
      }
      transition(run, FLOW_STATE.PAUSED);
    }
    record(run, { type: 'pause_requested', state: run.state });
    return run;
  }

  /**
   * Resume, optionally under a different execution mode.
   *
   * A pause is the only point where changing the mode is coherent: nothing is
   * in flight, so the new mode applies cleanly from the next call onward rather
   * than half-way through one. It is also when you actually want it — you
   * paused because a call looked wrong, and the useful next move is often
   * "keep going, but make me approve each one".
   *
   * `assertMode` runs first and before any rebinding, so a mode the config
   * ceiling forbids is rejected without side effects. It cannot be used to
   * escape the ceiling — the clamp in effectiveMode still applies.
   */
  async function resume(id, { mode = null, visiblePowerShell = null } = {}) {
    const run = runs.get(id);
    if (!run) return null;
    if (run.state !== FLOW_STATE.PAUSED) return run;

    if (visiblePowerShell !== null && typeof visiblePowerShell !== 'boolean') {
      throw Object.assign(new Error('visiblePowerShell must be true or false'), {
        code: 'invalid_visible_powershell',
      });
    }

    if (mode && mode !== run.mode) {
      assertMode(mode);
      const from = run.mode;
      run.mode = mode;
      record(run, { type: 'mode_changed', from, to: mode });
    }

    // Same reasoning as the mode: it is read when the next job is created, so a
    // pause is the one point where changing it cannot land mid-command. Windows
    // already open are left alone — they belong to calls that already ran.
    if (typeof visiblePowerShell === 'boolean' && visiblePowerShell !== run.visiblePowerShell) {
      const from = run.visiblePowerShell;
      run.visiblePowerShell = visiblePowerShell;
      record(run, { type: 'window_changed', from, to: visiblePowerShell });
    }

    if (run.pauseReason === 'conversation_unavailable') {
      // Hand back what the run was bound to. The extension steers that tab to
      // the conversation and only then reports what it found, so the drifted
      // and navigated-away cases fix themselves; a closed tab still falls
      // through to the active one, because there is nothing left to steer.
      const bound = await wire(
        run,
        'webchat.bind',
        {
          site: run.site,
          requireConversation: true,
          tabId: run.tabId ?? null,
          conversationId: run.conversationId ?? null,
        },
        { timeoutMs: 30_000, instance: run.instance || undefined },
      );
      if (!bound.conversationId) {
        throw Object.assign(
          new Error('Reopen the signed-in ChatGPT conversation before resuming.'),
          { code: 'conversation_required' },
        );
      }
      if (run.conversationId && bound.conversationId !== run.conversationId) {
        throw Object.assign(new Error('Reopen the original ChatGPT conversation before resuming.'), {
          code: 'conversation_changed',
        });
      }
      run.tabId = bound.tabId;
      run.error = null;
    }

    run.pauseReason = null;
    // Start the grace window again. Carried over, a run that paused on an
    // exhausted one would re-pause on its first failing poll — the retry it was
    // resumed to make would never happen.
    run.pollTrouble = null;
    // `force`: leaving a pause is the one move that is allowed to cross it,
    // and it is deliberate because the user asked for it.
    const job = run.currentJobId ? jobs.get(run.currentJobId) : null;
    if (job?.state === JOB_STATE.AWAITING_APPROVAL) {
      jobs.resumeApproval(job.id);
      transition(run, FLOW_STATE.AWAITING_APPROVAL, { force: true });
    } else if (run.pendingResult) {
      transition(run, FLOW_STATE.SENDING_RESULT, { force: true });
    } else if (run.pendingCall) {
      transition(run, FLOW_STATE.CALL_DETECTED, { force: true });
    } else {
      transition(run, FLOW_STATE.WAITING_REPLY, { force: true });
    }
    record(run, { type: 'resumed' });
    return run;
  }

  function stop(id) {
    const run = runs.get(id);
    if (!run) return null;
    if (TERMINAL.has(run.state)) return run;
    setKeepAwake(run, false);
    if (run.currentJobId) jobs.kill(run.currentJobId);
    run.pendingResult = null;
    run.pendingCall = null;
    run.pendingParts = null;
    run.currentCall = null;
    run.currentJobId = null;
    run.pauseReason = null;
    run.endedAt = Date.now();
    transition(run, FLOW_STATE.STOPPED);
    record(run, { type: 'stopped' });
    return run;
  }

  return {
    start,
    detectConversation,
    pause,
    resume,
    stop,
    snapshot,
    get: (id) => runs.get(id),
    list: () => [...runs.values()].map(snapshot),
  };
}
