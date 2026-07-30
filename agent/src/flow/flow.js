import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { effectiveMode } from '../shell/policy.js';
import { STATE as JOB_STATE } from '../shell/jobs.js';
import { log } from '../logger.js';
import { FLOW_SETUP_PROMPT, aidaResultPrompt, parseAidaCall } from './protocol.js';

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

  function transition(run, state, extra = {}) {
    if (TERMINAL.has(run.state)) return;
    run.state = state;
    Object.assign(run, extra);
    emit(run, { type: 'state', state, ...extra });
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
    visiblePowerShell = config.visiblePowerShell ?? true,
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

    const bound = await transport.call(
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
    };
    runs.set(run.id, run);

    // Teach the web model the protocol in-band. A page cannot discover the
    // localhost API or bearer token, and it never receives either one.
    let submitted;
    try {
      submitted = await transport.call(
        'webchat.submit',
        {
          site: 'chatgpt',
          tabId: run.tabId,
          prompt: FLOW_SETUP_PROMPT,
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
      submitted = await transport.call(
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
    return {
      callId: run.currentCall.id,
      status: job.exitCode === 0 ? 'ok' : 'error',
      exitCode: job.exitCode,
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

    if (run.state === FLOW_STATE.PAUSED) return;
    const job = jobs.create({
      command: call.command,
      origin: 'web',
      mode: run.mode,
      visiblePowerShell: run.visiblePowerShell,
      scriptDirectory: run.scriptDirectory,
      scriptName: call.id,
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
    await jobs.awaitExit(job);
    if (TERMINAL.has(run.state)) return;

    run.pendingResult = resultFor(run, job);
    record(run, {
      type: 'job_finished',
      jobId: job.id,
      callId: call.id,
      exitCode: job.exitCode,
      killed: job.killed,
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

      await sleep(limits.pollIntervalMs);
      if (run.state === FLOW_STATE.PAUSED || run.state === FLOW_STATE.PAUSING || TERMINAL.has(run.state)) {
        continue;
      }
      let state;
      try {
        state = await transport.call(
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

  async function resume(id) {
    const run = runs.get(id);
    if (!run) return null;
    if (run.state !== FLOW_STATE.PAUSED) return run;

    if (run.pauseReason === 'conversation_unavailable') {
      const bound = await transport.call(
        'webchat.bind',
        { site: 'chatgpt', requireConversation: true },
        { timeoutMs: 20_000, instance: run.instance || undefined },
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
    const job = run.currentJobId ? jobs.get(run.currentJobId) : null;
    if (job?.state === JOB_STATE.AWAITING_APPROVAL) {
      jobs.resumeApproval(job.id);
      transition(run, FLOW_STATE.AWAITING_APPROVAL);
    } else if (run.pendingResult) {
      transition(run, FLOW_STATE.SENDING_RESULT);
    } else {
      transition(run, FLOW_STATE.WAITING_CHATGPT);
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
    pause,
    resume,
    stop,
    snapshot,
    get: (id) => runs.get(id),
    list: () => [...runs.values()].map(snapshot),
  };
}
