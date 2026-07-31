import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { effectiveMode } from '../shell/policy.js';
import { STATE as JOB_STATE } from '../shell/jobs.js';
import { log } from '../logger.js';
import { flowSetupPrompt, aidaResultPrompt, parseAidaCall } from './protocol.js';

export const FLOW_STATE = {
  IDLE: 'idle',
  WAITING_CHATGPT: 'waiting_chatgpt',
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

const DEFAULTS = {
  pollIntervalMs: 1_500,
  quietMs: 1_200,
  maxHistory: 100,
};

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

export function createFlow({ transport, jobs, config }) {
  const runs = new Map();
  const limits = { ...DEFAULTS, ...(config.flow ?? {}) };

  function snapshot(run) {
    const currentJob = run.currentJobId ? jobs.get(run.currentJobId) : null;
    return {
      id: run.id,
      state: run.state,
      mode: run.mode,
      visiblePowerShell: run.visiblePowerShell,
      scriptDirectory: run.scriptDirectory,
      instance: run.instance,
      tabId: run.tabId,
      conversationId: run.conversationId,
      currentCall: run.currentCall,
      currentJobId: run.currentJobId,
      currentOutput: currentJob ? jobs.output(currentJob) : '',
      currentScriptPath: currentJob?.scriptPath ?? null,
      currentScriptCreated: Boolean(currentJob?.scriptCreated),
      awaitingWindowClose: Boolean(currentJob?.awaitingWindowClose),
      pendingResult: Boolean(run.pendingResult),
      pendingCall: Boolean(run.pendingCall),
      lastResult: run.lastResult,
      pauseReason: run.pauseReason,
      error: run.error,
      startedAt: run.startedAt,
      endedAt: run.endedAt,
      history: run.history,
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

  function record(run, entry) {
    run.history.push({ at: Date.now(), ...entry });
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
    mode = 'approve',
    instance = null,
    visiblePowerShell = config.visiblePowerShell ?? false,
  } = {}) {
    assertMode(mode);
    if (typeof visiblePowerShell !== 'boolean') {
      throw Object.assign(new Error('visiblePowerShell must be true or false'), {
        code: 'invalid_visible_powershell',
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
      { site: 'chatgpt', requireConversation: true },
      { timeoutMs: 20_000, instance: instance || undefined },
    );
    if (!bound.conversationId) {
      throw Object.assign(
        new Error('Flow requires a signed-in ChatGPT conversation with a /c/<conversation-id> URL.'),
        { code: 'conversation_required' },
      );
    }
    const run = {
      id: randomUUID(),
      state: FLOW_STATE.IDLE,
      mode,
      visiblePowerShell,
      scriptDirectory: config.flowScriptDirectory,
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
      events: new EventEmitter(),
      startedAt: Date.now(),
      endedAt: null,
      candidate: null,
      candidateEverGenerating: false,
      quietSince: null,
      /** Last poll shape actually logged, so unchanged ones stay out of the log. */
      wireLastPoll: null,
    };
    runs.set(run.id, run);

    // Teach the web model the protocol in-band. A page cannot discover the
    // localhost API or bearer token, and it never receives either one.
    let submitted;
    try {
      submitted = await wire(
        run,
        'webchat.submit',
        {
          site: 'chatgpt',
          tabId: run.tabId,
          prompt: flowSetupPrompt({ scriptDirectory: run.scriptDirectory }),
          conversationId: run.conversationId,
          focus: true,
        },
        { timeoutMs: 60_000, instance: run.instance || undefined },
      );
    } catch (err) {
      fail(run, err);
      throw err;
    }
    run.baseline = submitted.before ?? run.baseline;
    run.conversationId ??= submitted.conversationId ?? null;
    transition(run, FLOW_STATE.WAITING_CHATGPT);
    record(run, {
      type: 'started',
      mode,
      visiblePowerShell,
      scriptDirectory: run.scriptDirectory,
      conversationId: run.conversationId,
    });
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
  async function detectConversation({ instance = null } = {}) {
    const bound = await wire(
      { id: null, instance: instance || null },
      'webchat.bind',
      { site: 'chatgpt', requireConversation: false },
      { timeoutMs: 20_000, instance: instance || undefined },
    );
    return {
      site: bound.site ?? 'chatgpt',
      tabId: bound.tabId ?? null,
      conversationId: bound.conversationId ?? null,
      instance: instance || null,
      at: Date.now(),
    };
  }

  function fail(run, err) {
    if (TERMINAL.has(run.state)) return;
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

  async function deliverResult(run) {
    while (run.state === FLOW_STATE.PAUSED || run.state === FLOW_STATE.PAUSING) {
      if (TERMINAL.has(run.state)) return;
      await sleep(100);
    }
    if (!run.pendingResult || TERMINAL.has(run.state)) return;

    transition(run, FLOW_STATE.SENDING_RESULT);
    const result = run.pendingResult;
    let submitted;
    try {
      submitted = await wire(
        run,
        'webchat.submit',
        {
          site: 'chatgpt',
          tabId: run.tabId,
          prompt: aidaResultPrompt(result),
          conversationId: run.conversationId,
          focus: true,
        },
        { timeoutMs: 60_000, instance: run.instance || undefined },
      );
    } catch (err) {
      if (CONVERSATION_ERRORS.has(err?.code)) {
        pauseForConversation(run, err);
        return;
      }
      throw err;
    }
    if (TERMINAL.has(run.state)) return;
    run.baseline = submitted.before ?? run.baseline;
    run.conversationId ??= submitted.conversationId ?? null;
    run.pendingResult = null;
    run.lastResult = result;
    run.currentCall = null;
    run.currentJobId = null;
    record(run, { type: 'result_sent', callId: result.callId, status: result.status });
    if (run.state === FLOW_STATE.PAUSING || run.state === FLOW_STATE.PAUSED) {
      transition(run, FLOW_STATE.PAUSED);
    } else {
      transition(run, FLOW_STATE.WAITING_CHATGPT);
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
    return {
      callId: run.currentCall.id,
      status: exitCode === 0 ? 'ok' : 'error',
      exitCode,
      output,
      truncated: Boolean(job.truncated),
      killed: Boolean(job.killed),
      scriptPath: job.scriptCreated ? job.scriptPath : null,
    };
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
    run.currentCall = call;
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
      windowOpen: Boolean(job.awaitingWindowClose),
    });
    if (run.state === FLOW_STATE.PAUSING || run.state === FLOW_STATE.PAUSED) {
      transition(run, FLOW_STATE.PAUSED);
      return;
    }
    await deliverResult(run);
  }

  async function consumeAssistant(run, text) {
    let call;
    try {
      call = parseAidaCall(text);
    } catch (err) {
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
    await executeCall(run, call);
  }

  async function loop(run) {
    for (;;) {
      if (TERMINAL.has(run.state)) return;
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
          { site: 'chatgpt', tabId: run.tabId, before: run.baseline },
          { timeoutMs: 20_000, instance: run.instance || undefined },
        );
      } catch (err) {
        if (CONVERSATION_ERRORS.has(err?.code)) {
          pauseForConversation(run, err);
          continue;
        }
        throw err;
      }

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
        continue;
      }
      run.quietSince ??= Date.now();
      const quietRequired = run.candidateEverGenerating ? limits.quietMs : limits.quietMs * 3;
      if (Date.now() - run.quietSince < quietRequired) continue;

      // Re-checked here because the poll and the quiet window are seconds of
      // awaiting during which a pause can land. The check at the top of the
      // iteration is too early to see it, and this is the last point before
      // the run would commit to executing something.
      run.baseline = state.before ?? {
        count: run.baseline?.count ?? 0,
        text: state.text,
      };
      run.candidate = null;
      run.candidateEverGenerating = false;
      run.quietSince = null;
      await consumeAssistant(run, state.text);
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
          site: 'chatgpt',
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
      transition(run, FLOW_STATE.WAITING_CHATGPT, { force: true });
    }
    record(run, { type: 'resumed' });
    return run;
  }

  function stop(id) {
    const run = runs.get(id);
    if (!run) return null;
    if (TERMINAL.has(run.state)) return run;
    if (run.currentJobId) jobs.kill(run.currentJobId);
    run.pendingResult = null;
    run.pendingCall = null;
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
