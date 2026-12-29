import { Router } from 'express';
import { contentProblem } from '../providers/content.js';
import { isSessionId, isModelRef, holdSettings, pendingPatch } from '../sessions/store.js';
import { canMakeImages, imageEffortOf, keySwitchedOff, pictureParams, pictureRoute, pictureStatus } from '../chat/images.js';
import { packOffered } from '../chat/pack.js';
import { readyOffered } from '../chat/ready.js';
import { isStamp } from '../sessions/stamp.js';
import { SUMMARY_ID, memoryLabel } from '../sessions/memory.js';
import { sessionMeta } from '../sessions/meta.js';
import { sessionWorkdir } from '../sessions/workdir.js';
import { allToolNames, cacheRunOf } from './chat.js';
import { agentLimits, workingFor, summaryState } from '../chat/delegate.js';
import { log } from '../logger.js';
import { loadSkills, skillsDirectory } from '../skills/index.js';
import { stageSkills, commitSkills, removeSkill, InstallError } from '../skills/install.js';
import { isTaskId } from '../chat/scheduler.js';
import { rerunCommand, RerunError } from '../chat/rerun.js';
import { MAX_CALLS, CALL_FIELDS } from '../chat/spend.js';
import { FALLBACK_REASONS } from '../chat/fallback-reasons.js';
import { SUMMARY_PARTS_MAX } from '../chat/compact-split.js';
import { REF_PATTERN, fillBody, linkPictures, pictureIndex } from '../chat/pictures.js';
import { renewableAllFor, trajectoryIdFor, cacheIdsOf, cacheIdNote } from '../sessions/keys.js';

/* Reasoning is kept whole (D389): no `THINKING_LIMIT`. */
/**
 * A line's id, and the ceiling on one.
 *
 * The panel mints these (`m-…`, `k-…` and a UUID), so this is not a shape
 * check — it is the guard that stops a caller which is not the panel writing a
 * megabyte where an identifier goes. Ids are internal: they exist so a compact
 * group can say which lines it stands for, and they are never shown.
 */
const ID_LIMIT = 64;
/* No cap on a message's tool runs or rounds (D389); a turn is held to `MAX_CHARS`. */

/**
 * A session is settings plus a transcript, so the shapes are checked here and
 * the store decides what is writable at all. Two layers, the same split
 * `setModel` uses: the route owns the contract, the thing behind it owns its
 * own integrity.
 */
function invalidPatch(body) {
  if (!body || typeof body !== 'object') return 'body must be an object';

  if (body.title !== undefined && typeof body.title !== 'string') return 'title must be a string';
  if (body.baseAt !== undefined && !isStamp(body.baseAt)) {
    return 'baseAt must be a yyyyMMddHHmmss.ssss timecode';
  }
  // `null` is how a conversation is unbound again, so it passes; anything that
  // is neither a string nor null is a caller inventing a shape.
  for (const field of ['instruction', 'provider', 'model', 'effort']) {
    if (body[field] !== undefined && body[field] !== null && typeof body[field] !== 'string') {
      return `${field} must be a string or null`;
    }
  }
  if (body.fast !== undefined && typeof body.fast !== 'boolean') return 'fast must be true or false';
  for (const field of ['autoAgents', 'autoTasks', 'autoMemory', 'autoBoard', 'autoSkills']) {
    if (body[field] !== undefined && typeof body[field] !== 'boolean') return `${field} must be true or false`;
  }
  if (body.cacheTtl !== undefined && body.cacheTtl !== null && body.cacheTtl !== '5m' && body.cacheTtl !== '1h') {
    return 'cacheTtl must be "5m", "1h" or null';
  }
  for (const field of ['skills', 'tools']) {
    if (body[field] === undefined || body[field] === null) continue;
    if (!Array.isArray(body[field]) || body[field].some((x) => typeof x !== 'string')) {
      return `${field} must be an array of strings, or null for the default`;
    }
  }
  if (body.agents !== undefined && body.agents !== null) {
    if (!Array.isArray(body.agents)) return 'agents must be an array, or null for none';
    for (const a of body.agents) {
      if (!a || typeof a !== 'object' || Array.isArray(a)) return 'each agent must be an object';
      if (!isSessionId(a.id)) return 'each agent needs the id of a conversation';
      for (const field of ['provider', 'model']) {
        if (a[field] === undefined || a[field] === null) continue;
        if (typeof a[field] !== 'string' || !a[field] || a[field].length > 200) {
          return `agent ${field} must be a name, or null for the conversation's own`;
        }
      }
      if (a.model && !a.provider) return 'an agent model needs its provider';
      // The rung and cache length go with a model the row chose; with its
      // own model the conversation's own apply (chat/delegate.js).
      if (a.effort !== undefined && a.effort !== null) {
        if (typeof a.effort !== 'string' || !a.effort || a.effort.length > 40) return 'agent effort must be a rung, or null';
        if (!a.provider) return 'an agent effort needs its provider';
      }
      if (a.cacheTtl !== undefined && a.cacheTtl !== null && a.cacheTtl !== '5m' && a.cacheTtl !== '1h') {
        return 'agent cacheTtl must be "5m", "1h" or null';
      }
      if (a.off !== undefined && typeof a.off !== 'boolean') return 'agent off must be true or false';
    }
    if (new Set(body.agents.map((a) => a.id)).size !== body.agents.length) {
      return 'a conversation can be attached only once';
    }
  }
  // A chat's Settings (D385): a key's ticked model by provider and id.
  if (body.imageModel !== undefined && body.imageModel !== null && body.imageModel !== 'off' && !isModelRef(body.imageModel)) {
    return 'imageModel must be null, "off", or { provider, model }';
  }
  if (body.ttsModel !== undefined && body.ttsModel !== null && !isModelRef(body.ttsModel)) {
    return 'ttsModel must be null or { provider, model }';
  }
  if (body.fallback !== undefined && body.fallback !== null && !isModelRef(body.fallback)) {
    return 'fallback must be null or { provider, model }';
  }
  // Its rung (D602): a rung's name, or null for the fallback model's own.
  if (body.fallbackEffort !== undefined && body.fallbackEffort !== null
    && (typeof body.fallbackEffort !== 'string' || !/^[a-z]{1,16}$/.test(body.fallbackEffort))) {
    return 'fallbackEffort must be null or a rung, such as "low" or "high"';
  }
  // Settings → Image's Effort (D656): a level's name, or null for the image model's own.
  if (body.imageEffort !== undefined && body.imageEffort !== null
    && (typeof body.imageEffort !== 'string' || !/^[a-z]{1,16}$/.test(body.imageEffort))) {
    return 'imageEffort must be null or a level, such as "minimal" or "high"';
  }
  // Settings → Compact (D592): the model that writes the summary.
  if (body.compactModel !== undefined && body.compactModel !== null && !isModelRef(body.compactModel)) {
    return 'compactModel must be null or { provider, model }';
  }
  // Its rung (D596): a rung's name, or null for Default.
  if (body.compactEffort !== undefined && body.compactEffort !== null
    && (typeof body.compactEffort !== 'string' || !/^[a-z]{1,16}$/.test(body.compactEffort))) {
    return 'compactEffort must be null or a rung, such as "low" or "high"';
  }
  if (body.useLongMemory !== undefined && typeof body.useLongMemory !== 'boolean') {
    return 'useLongMemory must be a boolean';
  }
  // The summary, #smf1: the panel's Compact saves it here, and Branch copies
  // it into the new conversation. Nothing else writes it (D488): the Memory
  // tab's edit of it is refused below, so Compact and Refine are the ways.
  if (body.shortMemory !== undefined) {
    if (typeof body.shortMemory !== 'string') return 'shortMemory must be a string';
  }
  // The long-term lines this chat leaves out (D399).
  if (body.longOff !== undefined) {
    // As long as long-term is (D402): no cap but the body's own.
    if (!Array.isArray(body.longOff) || body.longOff.some((id) => typeof id !== 'string' || id.length > ID_LIMIT)) {
      return 'longOff must be a list of line ids';
    }
  }
  if (body.messages !== undefined) {
    if (!Array.isArray(body.messages)) return 'messages must be an array';
    for (const m of body.messages) {
      if (m?.role !== 'user' && m?.role !== 'assistant') return 'each message needs role user|assistant';
      // The same check the chat route runs, from the same place. A transcript
      // the one accepts and the other rejects is a conversation you can hold
      // and never save.
      //
      // With one exception, and it is the reason a turn survives being cut:
      // every tool round is written to the session as it finishes, and until
      // the model writes its first word after one, the only thing that message
      // has is the commands it ran. An assistant turn carrying tool runs and no
      // words is a real record — of a turn the connection or the panel ended
      // early — and refusing it would throw away exactly the evidence worth
      // keeping. It is dropped before the wire, where an empty assistant turn
      // is a vendor error rather than a record.
      //
      // Reasoning is evidence too, and the rule is the scribe's, not a second
      // opinion of it: the agent writes a turn down once it has words, runs
      // *or* reasoning ([D254](../../../SUMMARIZE.md#d254)). A turn stopped
      // while it was still thinking was on disk with neither words nor runs,
      // and this route refused every save of the conversation after it — the
      // agent wrote a line its own route would not take back.
      const evidenceOnly = (m.role === 'assistant'
        && m.content === ''
        && ((Array.isArray(m.tools) && m.tools.length > 0)
          || (typeof m.thinking === 'string' && m.thinking.length > 0)))
        // A command the person ran again from its card (D318), or one a task
        // they scheduled ran (D321): their line, with the run and no words,
        // which the agent writes.
        || (m.role === 'user' && m.content === '' && (m.rerun !== undefined || m.scheduled !== undefined)
          && Array.isArray(m.tools) && m.tools.length > 0);
      const bad = evidenceOnly ? null : contentProblem(m.content);
      if (bad) return `each message needs valid content — ${bad}`;
      // The line's own id. Optional, because a session written before ids
      // existed still has to be patchable — the panel gives one to every line
      // it loads, so an old conversation acquires them on its next save.
      if (m.id !== undefined) {
        if (typeof m.id !== 'string' || !m.id) return 'message id must be a non-empty string';
        if (m.id.length > ID_LIMIT) return `message id must be at most ${ID_LIMIT} characters`;
      }
      // Which model wrote it, kept so a reopened transcript can still say. The
      // panel's own bookkeeping — it is never sent to a provider — but it is
      // stored, so it is checked like anything else that gets written to disk.
      if (m.model !== undefined && typeof m.model !== 'string') return 'message model must be a string';
      if (typeof m.model === 'string' && m.model.length > 120) return 'message model is too long';
      // Which provider it answered through, and at what reasoning rung. Stored
      // for the same reason `model` is and checked here for the same reason:
      // the model id alone does not say who answered. `claude-opus-5` reaches
      // the panel through the Claude subscription and through an API key, and
      // those differ in quota, in cost and in which credential was used — the
      // first questions asked of a reply nobody expected
      // ([D189](../../../SUMMARIZE.md#d189)).
      for (const field of ['provider', 'effort']) {
        if (m[field] === undefined) continue;
        if (typeof m[field] !== 'string') return `message ${field} must be a string`;
        if (m[field].length > 120) return `message ${field} is too long`;
      }
      // When it was said. The panel's bookkeeping like `model` is — stripped
      // before the wire, kept on disk — so a reopened transcript can still put
      // a time against each turn instead of only against the session.
      if (m.at !== undefined && !Number.isFinite(m.at)) return 'message at must be a timestamp in milliseconds';
      // "Asked by another conversation", which the agent writes on a subagent
      // call's question (chat/delegate.js) and a panel saves back unchanged.
      if (m.from !== undefined) {
        if (!m.from || typeof m.from !== 'object' || Array.isArray(m.from)) return 'message from must be an object';
        if (!isSessionId(m.from.sessionId)) return 'message from needs a conversation id';
        if (m.from.title !== undefined && (typeof m.from.title !== 'string' || m.from.title.length > 200)) {
          return 'message from title must be a short string';
        }
      }
      // A queued agent task's answer, sent to its parent (D459), which the
      // agent writes and a panel saves back unchanged.
      if (m.answer !== undefined) {
        if (m.role !== 'user') return 'message answer is only on a question line';
        if (!m.answer || typeof m.answer !== 'object' || Array.isArray(m.answer)) return 'message answer must be an object';
        if (!isSessionId(m.answer.sessionId)) return 'message answer needs the agent\'s conversation id';
        for (const field of ['agent', 'title', 'taskId', 'status']) {
          const v = m.answer[field];
          if (v !== undefined && v !== null && (typeof v !== 'string' || v.length > 200)) return `message answer ${field} must be a short string`;
        }
        // How many agents' notes went with it, and a turn of notes alone (D487).
        if (m.answer.notes !== undefined && (!Number.isInteger(m.answer.notes) || m.answer.notes < 1 || m.answer.notes > 1_000)) return 'message answer notes must be a count';
        if (m.answer.kind !== undefined && m.answer.kind !== 'notes') return 'message answer kind must be notes';
        // The answers sent with it, as one turn (D478).
        if (m.answer.more !== undefined) {
          if (!Array.isArray(m.answer.more) || m.answer.more.length > 500) return 'message answer more must be a list';
          for (const other of m.answer.more) {
            if (!other || typeof other !== 'object' || !isSessionId(other.sessionId)) return 'each of answer more needs the agent\'s conversation id';
            for (const field of ['agent', 'title', 'taskId', 'status']) {
              const v = other[field];
              if (v !== undefined && v !== null && (typeof v !== 'string' || v.length > 200)) return `message answer more ${field} must be a short string`;
            }
          }
        }
      }
      // What reached a reply while it ran (D478), which the agent writes and a
      // panel saves back unchanged: the person's steers, the agents' answers.
      if (m.arrived !== undefined) {
        if (m.role !== 'assistant' || !Array.isArray(m.arrived) || m.arrived.length > 1_000) return 'message arrived must be a list on an assistant line';
        for (const a of m.arrived) {
          if (!a || !['steer', 'answer', 'note'].includes(a.kind)) return 'each arrived entry is a steer, an answer or a note';
          if (typeof a.text !== 'string' || a.text.length > 200_000) return 'each arrived entry needs its text';
          if (a.round !== undefined && !Number.isFinite(a.round)) return 'arrived round must be a number';
          if (a.at !== undefined && !Number.isFinite(a.at)) return 'arrived at must be a time';
          for (const field of ['id', 'agent', 'title', 'sessionId', 'status']) {
            const v = a[field];
            if (v !== undefined && v !== null && (typeof v !== 'string' || v.length > 200)) return `arrived ${field} must be a short string`;
          }
        }
      }
      // The scheduled task that sent this question, which the agent writes
      // (chat/scheduler.js) and a panel saves back unchanged. Accepted here
      // because a save sends the whole archive: refusing a line the agent
      // wrote would refuse every save of the conversation after it (D254).
      if (m.scheduled !== undefined && !isTaskId(m.scheduled)) return 'message scheduled must be a task id';
      // A scheduled ping's or command's line (D394), which the agent writes:
      // only on a line a task wrote, and only those two kinds.
      if (m.aside !== undefined) {
        if (m.aside !== 'ping' && m.aside !== 'command') return 'message aside must be ping or command';
        if (m.role === 'user' && m.scheduled === undefined) return 'message aside is only on a line a scheduled task wrote';
      }
      // The model a reply moved from when the conversation's fallback answered
      // it (D385), which the agent writes and a panel saves back unchanged.
      if (m.fallback !== undefined) {
        if (!m.fallback || typeof m.fallback !== 'object' || !isModelRef(m.fallback.from)) return 'message fallback needs the model it moved from';
        // Overloaded past its retries moves too (D457), and spent credit, a
        // refused key or sign-in, and a server error (D542).
        if (!FALLBACK_REASONS.includes(m.fallback.reason)) return `message fallback reason must be one of ${FALLBACK_REASONS.join(', ')}`;
      }
      // How many rounds of a reply wrote a command record themselves (D456),
      // which the agent writes and a panel saves back unchanged.
      if (m.madeUp !== undefined && (m.role !== 'assistant' || !Number.isInteger(m.madeUp) || m.madeUp < 1 || m.madeUp > 1000)) {
        return 'message madeUp must be a positive whole number on an assistant line';
      }
      // The rung asked and the one sent (D599), which the agent writes and a
      // panel saves back unchanged.
      if (m.effortLowered !== undefined) {
        const e = m.effortLowered;
        const rung = (v) => typeof v === 'string' && /^[a-z]{1,16}$/.test(v);
        if (m.role !== 'assistant' || !e || typeof e !== 'object' || !rung(e.from) || !rung(e.to) || !rung(e.top)) {
          return 'message effortLowered must be { from, to, top } rungs on an assistant line';
        }
      }
      // What AIDA told the model in front of a question (D462), which the
      // agent writes and a panel saves back unchanged.
      if (m.update !== undefined && (m.role !== 'user' || typeof m.update !== 'string' || m.update.length > 400_000)) {
        return 'message update must be text on a user line';
      }
      // A reply's rounds as the turn sent them (D463), which the agent writes
      // and a panel saves back unchanged: lines of a role and content each.
      if (m.sent !== undefined) {
        if (m.role !== 'assistant' || !Array.isArray(m.sent) || m.sent.length > 2_000) return 'message sent must be a list of lines on an assistant line';
        for (const line of m.sent) {
          if (!line || (line.role !== 'user' && line.role !== 'assistant')) return 'each sent line needs a role';
          if (typeof line.content !== 'string' && !Array.isArray(line.content)) return 'each sent line needs content';
        }
      }
      // Which command a rerun line ran again (D318), named by its job id.
      if (m.rerun !== undefined) {
        if (m.role !== 'user' || !m.rerun || typeof m.rerun !== 'object' || Array.isArray(m.rerun)) {
          return 'message rerun must be an object on a user line';
        }
        if (typeof m.rerun.of !== 'string' || !m.rerun.of || m.rerun.of.length > ID_LIMIT) {
          return 'message rerun needs the job id it ran again';
        }
      }
      // How long the turn took to produce it, in milliseconds, measured end to
      // end on the agent's own clock. A duration, not a timestamp — the panel
      // can derive one from two stamps and does for every line written before
      // this, but a resumed turn began before the panel now watching it ever
      // connected, and only this side knows when.
      if (m.took !== undefined) {
        if (!Number.isFinite(m.took) || m.took < 0) return 'message took must be a duration in milliseconds';
      }
      // How the turn ended, where that changes what `took` means — a reply
      // that finished in twelve seconds and one you stopped at twelve seconds
      // carry the same number about different things. A closed set, because
      // the panel prints it: anything else would put arbitrary stored text
      // under a reply.
      if (m.ending !== undefined && !['stopped', 'failed', 'lost'].includes(m.ending)) {
        return 'message ending must be stopped, failed or lost';
      }
      // How many tool rounds the reply took, shown beside the model name. A
      // count, not a duration: three rounds is what makes an answer that took
      // four minutes explicable when you read it back a week later.
      if (m.rounds !== undefined) {
        if (!Number.isInteger(m.rounds) || m.rounds < 0) return 'message rounds must be a whole number';
      }
      // What the model reasoned, and what it ran, so a reopened conversation is
      // the same conversation rather than the answers with the working removed.
      // Panel bookkeeping like `model` and `at`, and bounded here because a
      // session file is read and rewritten whole on every save, so one enormous
      // field makes a conversation slow to open for the rest of its life.
      if (m.thinking !== undefined) {
        if (typeof m.thinking !== 'string') return 'message thinking must be a string';
      }
      // The reply's own reasoning, once each command carries its round's as
      // `thought`: where a reread draws each block. `thinking` stays whole.
      if (m.replyThinking !== undefined) {
        if (typeof m.replyThinking !== 'string') return 'message replyThinking must be a string';
      }
      /**
       * What the turn cost, as its provider counted it.
       *
       * On the message rather than in a running total on the session,
       * because the cumulative figure is then *derived*: it survives a
       * reload, a branch and a compaction without anything having to be
       * kept in step, and a branch inherits exactly the spend of the lines
       * it copied. A counter would have to be corrected at each of those,
       * and the correction is the thing that gets forgotten.
       *
       * Four numbers, two shapes: a hosted vendor reports `in`/`out`, a
       * local runtime reports how far its sequence `moved`, and `rounds`
       * says how many provider calls the turn took. Each optional, because a
       * provider that reports nothing is a real case and the message is
       * still a message.
       */
      if (m.spend !== undefined) {
        if (!m.spend || typeof m.spend !== 'object' || Array.isArray(m.spend)) {
          return 'message spend must be an object';
        }
        for (const field of ['in', 'out', 'moved', 'rounds']) {
          const n = m.spend[field];
          if (n === undefined) continue;
          if (!Number.isFinite(n) || n < 0) return `message spend ${field} must be a count`;
        }
        // What a key's turn cost (D540).
        if (m.spend.cost !== undefined) {
          const c = m.spend.cost;
          if (!c || typeof c !== 'object' || Array.isArray(c)) return 'message spend cost must be an object';
          if (!Number.isFinite(c.usd) || c.usd < 0) return 'message spend cost usd must be an amount';
          for (const field of ['vendor', 'model', 'read']) {
            if (c[field] !== undefined && (typeof c[field] !== 'string' || c[field].length > 200)) return `message spend cost ${field} must be text`;
          }
          if (c.tier !== undefined && c.tier !== 'standard' && c.tier !== 'fast') return 'message spend cost tier must be standard or fast';
          for (const field of ['long', 'approx', 'noFastPrice']) {
            if (c[field] !== undefined && typeof c[field] !== 'boolean') return `message spend cost ${field} must be true or false`;
          }
          const known = ['usd', 'vendor', 'model', 'tier', 'read', 'long', 'approx', 'noFastPrice'];
          const extra = Object.keys(c).find((k) => !known.includes(k));
          if (extra) return `spend cost field ${extra} is not one AIDA keeps`;
        }
        // Each call's cache counts (D461), for Overview.
        if (m.spend.calls !== undefined) {
          if (!Array.isArray(m.spend.calls) || m.spend.calls.length > MAX_CALLS) {
            return `message spend calls must be a list of at most ${MAX_CALLS}`;
          }
          for (const call of m.spend.calls) {
            if (!call || typeof call !== 'object' || Array.isArray(call)) return 'each spend call must be an object';
            for (const [field, n] of Object.entries(call)) {
              if (!CALL_FIELDS.includes(field)) return `spend call field ${field} is not one AIDA keeps`;
              if (!Number.isFinite(n) || n < 0) return `spend call ${field} must be a count`;
            }
          }
        }
      }
      if (m.tools !== undefined) {
        if (!Array.isArray(m.tools)) return 'message tools must be an array';
        for (const run of m.tools) {
          if (!run || typeof run !== 'object') return 'each tool run must be an object';
          if (typeof run.command !== 'string') return 'each tool run needs a command string';
          // What names this run, what names the job that produced it, and what
          // names the record describing it once it has been collapsed. The
          // third is the whole link: a run points at its compaction, and
          // nothing points back, so the two travel together through a branch
          // or a trim. All optional, so a session written before any of them
          // existed still loads and acquires them on its next save.
          for (const field of ['id', 'jobId', 'compactId']) {
            if (run[field] === undefined) continue;
            if (typeof run[field] !== 'string' || !run[field]) return `tool run ${field} must be a non-empty string`;
            if (run[field].length > ID_LIMIT) return `tool run ${field} must be at most ${ID_LIMIT} characters`;
          }
          for (const field of ['purpose', 'output', 'status', 'tone', 'thought', 'shell']) {
            if (run[field] !== undefined && typeof run[field] !== 'string') return `tool run ${field} must be a string`;
          }
          if (run.clipped !== undefined && !Number.isFinite(run.clipped)) return 'tool run clipped must be a number';
          if ((run.shell?.length ?? 0) > ID_LIMIT) return `tool run shell must be at most ${ID_LIMIT} characters`;
          if (run.background !== undefined && typeof run.background !== 'boolean') return 'tool run background must be a boolean';
          // Where all of a command's output is, past the 256 KB kept here (D389).
          if (run.log !== undefined) {
            if (!run.log || typeof run.log !== 'object' || typeof run.log.path !== 'string' || !run.log.path) return 'tool run log needs a path';
            if (run.log.parts !== undefined && (!Number.isInteger(run.log.parts) || run.log.parts < 1)) return 'tool run log parts must be a count';
            if (run.log.bytes !== undefined && run.log.bytes !== null && (!Number.isFinite(run.log.bytes) || run.log.bytes < 0)) return 'tool run log bytes must be a size';
          }
          // Files `show_files` put in the chat (D392): paths and facts, no bytes.
          if (run.shown !== undefined) {
            if (!run.shown || typeof run.shown !== 'object' || !Array.isArray(run.shown.files)) return 'tool run shown needs its files';
            if (run.shown.note !== undefined && typeof run.shown.note !== 'string') return 'tool run shown note must be a string';
            for (const f of run.shown.files) {
              if (!f || typeof f !== 'object' || typeof f.path !== 'string' || !f.path) return 'each shown file needs a path';
              for (const field of ['real', 'name', 'kind', 'mediaType']) {
                if (f[field] !== undefined && typeof f[field] !== 'string') return `shown file ${field} must be a string`;
              }
              for (const field of ['bytes', 'at']) {
                if (f[field] !== undefined && (!Number.isFinite(f[field]) || f[field] < 0)) return `shown file ${field} must be a number`;
              }
            }
          }
          // Files `pack_files` made into a download (D390).
          if (run.pack !== undefined) {
            if (!run.pack || typeof run.pack !== 'object' || typeof run.pack.stored !== 'string' || !run.pack.stored) return 'tool run pack needs its stored name';
            for (const field of ['path', 'name', 'kind']) {
              if (run.pack[field] !== undefined && typeof run.pack[field] !== 'string') return `tool run pack ${field} must be a string`;
            }
            for (const field of ['bytes', 'files', 'skipped']) {
              if (run.pack[field] !== undefined && (!Number.isFinite(run.pack[field]) || run.pack[field] < 0)) return `tool run pack ${field} must be a count`;
            }
          }
        }
      }
    }
  }
  /**
   * The compaction record: which lines a summary stands for, and what it was
   * built on.
   *
   * Checked as strictly as the transcript is, because it is the thing that
   * makes a compacted conversation auditable. A group with no `covers` is a
   * paragraph with no provenance — exactly the state this replaces — so the
   * field is required rather than defaulted.
   */
  if (body.compactions !== undefined) {
    if (!Array.isArray(body.compactions)) return 'compactions must be an array';
    for (const group of body.compactions) {
      if (!group || typeof group !== 'object') return 'each compaction must be an object';
      if (typeof group.id !== 'string' || !group.id) return 'each compaction needs an id';
      if (group.id.length > ID_LIMIT) return `compaction id must be at most ${ID_LIMIT} characters`;
      if (typeof group.summary !== 'string' || !group.summary.trim()) {
        return 'each compaction needs a summary';
      }
      // What the group stands for: a run of conversation, or one tool run
      // inside a turn that is otherwise still live. Absent is `transcript`,
      // which is what every group written before run groups existed is.
      if (group.kind !== undefined && group.kind !== 'transcript' && group.kind !== 'run') {
        return 'compaction kind must be transcript or run';
      }
      /*
       * What the record stands for, whichever kind it is: message ids for a
       * transcript group, tool run ids for a run group.
       *
       * The runs also name the record back, in their own `compactId`, and that
       * pointer is the one every reader follows. This is the audit half — it is
       * what makes a record legible on its own, and a session file checkable
       * from either end.
       */
      if (!Array.isArray(group.covers)) return 'each compaction needs covers, an array of ids';
      if (group.covers.some((id) => typeof id !== 'string' || !id || id.length > ID_LIMIT)) {
        return 'compaction covers must be message or tool run ids';
      }
      // Null is the first compaction of a conversation, and is not the same as
      // absent — a chain that cannot say where it starts cannot be walked.
      if (group.previous !== undefined && group.previous !== null) {
        if (typeof group.previous !== 'string' || group.previous.length > ID_LIMIT) {
          return 'compaction previous must be a compaction id or null';
        }
      }
      if (group.at !== undefined && !Number.isFinite(group.at)) {
        return 'compaction at must be a timestamp in milliseconds';
      }
      // Who produced the summary. Bookkeeping like a message's `model` is, and
      // worth as much: a summary that lost half a conversation is a question
      // about which model wrote it.
      for (const field of ['provider', 'model']) {
        if (group[field] !== undefined && typeof group[field] !== 'string') {
          return `compaction ${field} must be a string`;
        }
        if (typeof group[field] === 'string' && group[field].length > 120) {
          return `compaction ${field} is too long`;
        }
      }
      // How many parts it was written in, and of how many when it stopped
      // partway (D434, D472).
      for (const field of ['parts', 'of']) {
        if (group[field] !== undefined && (!Number.isInteger(group[field]) || group[field] < 1 || group[field] > SUMMARY_PARTS_MAX)) {
          return `compaction ${field} must be a count of parts`;
        }
      }
      if (Number.isInteger(group.parts) && Number.isInteger(group.of) && group.of < group.parts) {
        return 'compaction of must be at least its parts';
      }
      // The live messages its summary already holds part of (D472).
      if (group.partly !== undefined) {
        if (!Array.isArray(group.partly) || group.partly.some((id) => typeof id !== 'string' || !id || id.length > ID_LIMIT)) {
          return 'compaction partly must be message ids';
        }
      }
    }
  }
  return null;
}

/** What the panel gets back: the session, plus where its commands will run. */

/**
 * The part of an `agents` list only the agent can check: that each one is a
 * conversation that exists, is not this one, and names a provider that is
 * registered. Free or busy is not checked here — that is a fact about the
 * moment of a call, not about the attachment (chat/delegate.js).
 */
function invalidAgents(ctx, id, agents) {
  if (!Array.isArray(agents)) return null;
  const { maxAttached } = agentLimits(ctx.config);
  if (agents.length > maxAttached) return `at most ${maxAttached} agents per conversation`;
  for (const a of agents) {
    if (a.id === id) return 'a conversation cannot be its own agent';
    if (!ctx.sessions.get(a.id)) return `no conversation ${a.id}`;
    if (a.provider) {
      try {
        ctx.providers.resolve(a.provider);
      } catch {
        return `no provider named "${a.provider}"`;
      }
    }
  }
  return null;
}

function withWorkdir(ctx, session, { inline = false } = {}) {
  // The cached head (D462) is the agent's working copy of what it sends, tens
  // of kilobytes no panel reads.
  const { head: _head, ...shown } = session;
  // What a panel needs of it (D464): the run it is in, and the rung it holds.
  const cacheRun = cacheRunOf(session);
  // Pictures by link (D483), unless asked for inline (`?pictures=data`).
  if (!inline && Array.isArray(shown.messages)) shown.messages = linkPictures(shown.messages);
  return { ...shown, workdir: sessionWorkdir(ctx.config, session.id), ...(cacheRun ? { cacheRun } : {}) };
}

export function sessionRoutes(ctx) {
  const router = Router();

  /**
   * Every skill on disk, and what it says about itself.
   *
   * The panel needs the whole list to draw tick-boxes — including the ones
   * that would not apply to the current provider, because a list that hides
   * them makes a skill look missing when it is merely inapplicable. Which ones
   * are actually *in play* for a turn is a different question, answered by
   * `/chat/preview` against the real composition.
   *
   * Broken skills are listed too. A folder that failed to parse is the thing
   * someone most needs to see, and leaving it out of the list is how a typo in
   * `skill.json` becomes a skill that silently never runs.
   */
  router.get('/skills', (_req, res) => {
    const namedForChat = new Set(ctx.config.skills?.chat ?? []);
    res.json({
      skills: [...ctx.skills.skills.values()].map((skill) => ({
        id: skill.id,
        name: skill.name ?? skill.id,
        description: skill.description ?? '',
        // Which tab lists it — AIDA's own capabilities, or skills — and, for
        // one that was installed, where it came from. Only an installed one
        // can be removed.
        kind: skill.kind ?? 'skill',
        installed: skill.installed ?? null,
        surfaces: skill.surfaces ?? [],
        tools: skill.tools ?? [],
        providers: skill.providers ?? null,
        auto: skill.auto ?? null,
        chars: skill.body?.length ?? 0,
        // How a conversation that has not chosen gets this skill in Chat:
        // `config` names it, `auto` offers it when the model qualifies, and
        // `null` means **off until ticked**. The panel draws its box from
        // this. It used to draw every box ticked, which was a lie about exactly
        // the skills that are off by default — and a tick saved from that list
        // would have switched every one of them on without anybody meaning to.
        chatDefault: namedForChat.has(skill.id) ? 'config' : (skill.auto ? 'auto' : null),
      })),
      broken: [...ctx.skills.broken.entries()].map(([id, detail]) => ({ id, detail })),
      // Config's own off switch, which no session may override — a skill named
      // here is off everywhere, and the panel must not offer a box that lies.
      disabled: ctx.config.skills?.disabled ?? [],
      tools: allToolNames(),
      // What `run_shell` would actually run. Sent beside the tool list because
      // that is where the panel draws its note, and a note written from a
      // literal reads wrong on half the machines this runs on.
      shells: ctx.shells.list(),
      defaultShell: ctx.shells.defaultId,
    });
  });

  /** One skill's full text, as it reaches the model, so the panel can show it. */
  router.get('/skills/:id', (req, res) => {
    const skill = ctx.skills.skills.get(req.params.id);
    if (!skill) return res.status(404).json({ error: 'unknown_skill', detail: `No skill ${req.params.id}.` });
    res.json({ id: skill.id, name: skill.name, kind: skill.kind ?? 'skill', installed: skill.installed ?? null, body: skill.body });
  });

  /*
   * Installing, in two steps: preview fetches and unpacks and returns every
   * skill found with its text; install copies exactly that into `skills/`.
   * The loaded set is re-read in place afterwards, so the flow and relay
   * surfaces, which hold `ctx.skills`, see the change too.
   */
  const installFailed = (res, err) => {
    if (err instanceof InstallError) {
      const status = { not_found: 404, exists: 409, expired: 410, too_large: 413 }[err.code] ?? 400;
      return res.status(status).json({ error: err.code, detail: err.message });
    }
    log.error('skill_install_failed', { message: err.message });
    return res.status(500).json({ error: 'install_failed', detail: err.message });
  };
  const reloadSkills = () => Object.assign(ctx.skills, loadSkills());

  /**
   * Both shelves read again from disk (D618): the Skills tab's Refresh, for a
   * folder copied into `skills/` by hand or a `SKILL.md` edited there. Says
   * which skills came, went, or changed what a prompt carries (the name or the
   * text), so the panel can say a ticked one starts a new cache.
   */
  router.post('/skills/reload', (_req, res) => {
    const promptOf = (skill) => `${skill.name}\n${skill.body}`;
    const before = new Map([...ctx.skills.skills].map(([id, skill]) => [id, promptOf(skill)]));
    reloadSkills();
    const after = ctx.skills.skills;
    const added = [...after.keys()].filter((id) => !before.has(id));
    const removed = [...before.keys()].filter((id) => !after.has(id));
    const changed = [...after].filter(([id, skill]) => before.has(id) && before.get(id) !== promptOf(skill)).map(([id]) => id);
    if (added.length || removed.length || changed.length) {
      log.info('skills_reloaded', { added: added.length, removed: removed.length, changed: changed.length });
      ctx.live?.announceActivity?.('skills', 'skills');
    }
    res.json({ skills: after.size, broken: ctx.skills.broken.size, added, removed, changed });
  });

  router.post('/skills/preview', async (req, res) => {
    const { url, path, zip, name } = req.body ?? {};
    try {
      res.json(await stageSkills({ url, path, zip, name }, { skills: ctx.skills.skills, skillsDir: skillsDirectory() }));
    } catch (err) {
      installFailed(res, err);
    }
  });

  router.post('/skills/install', (req, res) => {
    const { token, ids } = req.body ?? {};
    if (typeof token !== 'string') return res.status(400).json({ error: 'invalid_request', detail: 'token must be a string' });
    if (ids !== undefined && ids !== null && !(Array.isArray(ids) && ids.every((id) => typeof id === 'string'))) {
      return res.status(400).json({ error: 'invalid_request', detail: 'ids must be an array of strings' });
    }
    try {
      const installed = commitSkills(token, { skillsDir: skillsDirectory(), skills: ctx.skills.skills, ids: ids ?? null });
      reloadSkills();
      log.info('skills_installed', { ids: installed });
      res.status(201).json({ installed });
    } catch (err) {
      reloadSkills();
      installFailed(res, err);
    }
  });

  router.delete('/skills/:id', (req, res) => {
    try {
      removeSkill(req.params.id, { skills: ctx.skills.skills });
      reloadSkills();
      log.info('skill_removed', { id: req.params.id });
      res.json({ removed: req.params.id });
    } catch (err) {
      installFailed(res, err);
    }
  });

  router.get('/sessions', (_req, res) => {
    // Busy in ways a turn list does not show, for the picker's mark (D449):
    // compacting, or held as another conversation's agent (D444). Only when
    // so, since the list is read often and most are neither.
    const sessions = ctx.sessions.list().map((s) => {
      const compacting = ctx.compactions?.busy?.(s.id) === true;
      const held = workingFor(ctx, s.id);
      // As an agent (D458): its idle countdown, as how long is left, or the
      // summary after a task being written, idle or right after it.
      const after = summaryState(ctx, s.id);
      return {
        ...s,
        ...(compacting ? { compacting: true } : {}),
        ...(held ? { workingFor: held } : {}),
        ...(after?.compactAt ? { compactInMs: Math.max(0, after.compactAt - Date.now()) } : {}),
        ...(after?.summary === 'idle' ? { idleCompacting: true } : {}),
        // Queued agent tasks (D459): waiting for it as a child, and answers or
        // the person's messages waiting for it as a parent. Only when any.
        ...queueCounts(s.id),
      };
    });
    res.json({ sessions, longMemory: ctx.sessions.longMemory });
  });

  /**
   * Run a command from this conversation again (D318). No model is asked: the
   * agent runs the recorded command and writes it down as the person's line.
   * Answered as soon as it has started; the line says how it ended.
   */
  /** The non-zero queue counts for one conversation (D459). */
  function queueCounts(id) {
    const c = ctx.agentQueue?.counts?.(id);
    if (!c) return {};
    return Object.fromEntries(Object.entries(c).filter(([, n]) => n > 0));
  }

  /**
   * A conversation's queue (D459): the agent tasks it queued and where each
   * is, the answers waiting for its turn, and the person's queued messages.
   */
  router.get('/sessions/:id/queue', (req, res) => {
    if (!isSessionId(req.params.id)) return res.status(400).json({ error: 'invalid_session_id', detail: 'not a session id' });
    if (!ctx.sessions.get(req.params.id)) return res.status(404).json({ error: 'unknown_session', detail: 'No such conversation.' });
    return res.json(ctx.agentQueue.view(req.params.id));
  });

  /** Queue the person's message, sent when the conversation is next free, ahead of any answer. */
  router.post('/sessions/:id/queue', (req, res) => {
    if (!isSessionId(req.params.id)) return res.status(400).json({ error: 'invalid_session_id', detail: 'not a session id' });
    if (!ctx.sessions.get(req.params.id)) return res.status(404).json({ error: 'unknown_session', detail: 'No such conversation.' });
    const text = req.body?.text;
    if (typeof text !== 'string' || !text.trim()) return res.status(400).json({ error: 'empty_prompt', detail: 'The message is empty.' });
    if (text.length > 200_000) return res.status(400).json({ error: 'prompt_too_long', detail: 'The message is too long to queue.' });
    // A steer (D478) is taken by the running turn at its next round.
    if (req.body?.steer !== undefined && typeof req.body.steer !== 'boolean') return res.status(400).json({ error: 'invalid_request', detail: 'steer is true or false' });
    const item = ctx.agentQueue.queuePrompt(req.params.id, text, { steer: req.body?.steer === true });
    return res.status(201).json({ item, queue: ctx.agentQueue.view(req.params.id) });
  });

  /** Take back a queued message of the person's, or drop a scheduled fire's waiting copy (D475). */
  router.delete('/sessions/:id/queue/:itemId', (req, res) => {
    if (!isSessionId(req.params.id)) return res.status(400).json({ error: 'invalid_session_id', detail: 'not a session id' });
    const removed = ctx.agentQueue.removeItem(req.params.id, req.params.itemId);
    if (!removed) return res.status(404).json({ error: 'not_queued', detail: 'It is not waiting any more.' });
    return res.json({ queue: ctx.agentQueue.view(req.params.id) });
  });

  /** Cancel a queued agent task this conversation asked for, or all of them with no `taskId`. */
  router.post('/sessions/:id/queue/cancel', (req, res) => {
    if (!isSessionId(req.params.id)) return res.status(400).json({ error: 'invalid_session_id', detail: 'not a session id' });
    const taskId = req.body?.taskId ?? null;
    if (taskId !== null && (typeof taskId !== 'string' || taskId.length > ID_LIMIT)) {
      return res.status(400).json({ error: 'invalid_request', detail: 'taskId must name a queued task' });
    }
    const cancelled = ctx.agentQueue.cancel(req.params.id, taskId);
    return res.json({ cancelled, queue: ctx.agentQueue.view(req.params.id) });
  });

  /** Resume a queue an agent restart paused (D475): sent in order from here. */
  router.post('/sessions/:id/queue/resume', (req, res) => {
    if (!isSessionId(req.params.id)) return res.status(400).json({ error: 'invalid_session_id', detail: 'not a session id' });
    if (!ctx.sessions.get(req.params.id)) return res.status(404).json({ error: 'unknown_session', detail: 'No such conversation.' });
    const resumed = ctx.agentQueue.resume(req.params.id);
    return res.json({ resumed, queue: ctx.agentQueue.view(req.params.id) });
  });

  /**
   * Renew (D500): a new upstream id for this conversation, chosen by the type
   * of the provider named — `trajectoryId` for Antigravity, `promptCacheKey`
   * for Codex and an OpenAI key, `routerSessionId` for OpenRouter (D501),
   * and every id the provider's custom headers send (D527). One whose
   * provider sends none is refused, saying so.
   */
  router.post('/sessions/:id/renew', async (req, res) => {
    if (!isSessionId(req.params.id)) {
      return res.status(400).json({ error: 'invalid_session_id', detail: 'not a session id' });
    }
    const name = req.body?.provider;
    if (typeof name !== 'string' || !name || name.length > ID_LIMIT) {
      return res.status(400).json({ error: 'invalid_request', detail: 'provider must name the chat’s provider' });
    }
    let provider = null;
    try {
      provider = ctx.providers?.resolve?.(name) ?? null;
    } catch {
      return res.status(400).json({ error: 'unknown_provider', detail: `No provider named "${name}".` });
    }
    // The one its type sends, and each its custom headers send (D527).
    const fields = renewableAllFor(provider);
    if (!fields.length) {
      return res.status(409).json({ error: 'not_renewable', detail: `${name} sends no conversation id, so there is nothing to renew.` });
    }
    let session = null;
    let already = false;
    for (const field of fields) {
      /*
       * `agy` (D560): its trajectory is `agy`'s own conversation id or the
       * conversation's derived one, "none yet", which a finished compaction
       * also puts back. Renew puts that back rather than a random id that
       * names no conversation at all; the next turn starts one either way.
       */
      if (provider?.type === 'agy' && field === 'trajectoryId') {
        const before = ctx.sessions.get(req.params.id)?.trajectoryId;
        session = ctx.sessions.adoptTrajectory(req.params.id, trajectoryIdFor(req.params.id));
        already = Boolean(session) && before === session.trajectoryId;
      } else {
        session = ctx.sessions.renewKey(req.params.id, field);
      }
    }
    if (!session) return res.status(404).json({ error: 'not_found', detail: 'No conversation by that id.' });
    await ctx.sessions.flush(session.id);
    log.info('session_key_renewed', { sessionId: session.id, provider: name, field: fields.join(',') });
    // `renewed` and `value` name the first, as before D527; `fields` names them all.
    // `already` (D560): agy held no conversation for it, so there was nothing to leave.
    return res.json({ renewed: fields[0], value: session[fields[0]], fields, ...(already ? { already: true } : {}) });
  });

  router.post('/sessions/:id/rerun', (req, res) => {
    if (!isSessionId(req.params.id)) {
      return res.status(400).json({ error: 'invalid_session_id', detail: 'not a session id' });
    }
    const jobId = req.body?.jobId;
    if (typeof jobId !== 'string' || !jobId || jobId.length > ID_LIMIT) {
      return res.status(400).json({ error: 'invalid_request', detail: 'jobId must name a command in this conversation' });
    }
    try {
      return res.status(201).json(rerunCommand(ctx, { sessionId: req.params.id, jobId }));
    } catch (err) {
      if (!(err instanceof RerunError)) throw err;
      return res.status(err.status).json({ error: err.code, detail: err.message });
    }
  });

  router.post('/sessions', async (req, res) => {
    if (req.body?.title !== undefined && typeof req.body.title !== 'string') {
      return res.status(400).json({ error: 'invalid_request', detail: 'title must be a string' });
    }
    const created = ctx.sessions.create({ title: req.body?.title });
    // Awaited for the same reason the PATCH below is: `GET /sessions/:id`
    // re-reads the file, and answering before it exists would have the very
    // next request log the new conversation as unreadable.
    await ctx.sessions.flush(created.id);
    // After the flush, so a device told about it can read it at once (D258).
    ctx.live?.announceSessions?.(created.id, 'created', req.get('x-aida-client') ?? null);
    res.status(201).json(withWorkdir(ctx, created));
  });

  /**
   * A chat's Settings (D385): whether it is offered `generate_image` and who
   * draws, its speech model, and what each can be set to — the picture and
   * speech models ticked on Model → Keys. And whether it is offered
   * `pack_files` (D390): wherever its model could run commands.
   */
  router.get('/sessions/:id/media', (req, res) => {
    if (!isSessionId(req.params.id)) {
      return res.status(400).json({ error: 'invalid_session_id', detail: 'not a session id' });
    }
    const session = ctx.sessions.get(req.params.id);
    if (!session) return res.status(404).json({ error: 'unknown_session', detail: `No session ${req.params.id}.` });
    let chatting = null;
    try { chatting = session.provider ? ctx.providers.resolve(session.provider) : null; } catch { chatting = null; }
    const keys = (ctx.providers.all?.() ?? []).filter((p) => typeof p.pictureModels === 'function');
    // A key switched off on its card (D589) offers no picture or speech model.
    const offering = keys.filter((p) => !keySwitchedOff(ctx, p));
    const choices = (list) => offering.flatMap((p) => list(p).map((model) => ({ provider: p.name, label: p.label ?? p.name, type: p.type, model })));
    const tts = session.ttsModel ?? null;
    const ttsKey = tts ? keys.find((p) => p.name === tts.provider) : null;
    const route = pictureRoute(ctx, session, chatting);
    res.json({
      // The chat's own model, and whether it has a picture model of its own
      // (D415): Claude, an endpoint or a local model has none, so its Default
      // draws nothing and only an API key's image model can be chosen.
      chat: chatting ? { provider: chatting.name, label: chatting.label ?? chatting.name, type: chatting.type, draws: canMakeImages(chatting) } : null,
      image: { ...pictureStatus(route), ...(session.imageModel && session.imageModel !== 'off' ? { chosen: session.imageModel } : {}) },
      // Both families' parameters and defaults, for Settings → Image (D411).
      imageParams: pictureParams(route, { openrouterKeys: keys.some((p) => p.type === 'openrouter-key') }),
      // Its Effort (D656): the levels the drawing model takes, or why none.
      imageEffort: imageEffortOf(route, session),
      tts: tts ? {
        ...tts, label: ttsKey?.label ?? tts.provider, ticked: Boolean(ttsKey?.speechModels().includes(tts.model)),
        ...(ttsKey && keySwitchedOff(ctx, ttsKey) ? { switchedOff: true } : {}),
      } : null,
      choices: { image: choices((p) => p.pictureModels()), speech: choices((p) => p.speechModels()) },
      pack: packOffered(ctx, chatting),
      // `show_files` (D392), behind the same gate.
      show: packOffered(ctx, chatting),
      // `ready_images` (D429): where the chat's model reads pictures.
      ready: readyOffered(chatting),
      // Settings → Cache (D585): the ids its requests go out under, as sent,
      // and what to say when its model sends none.
      cache: { ids: cacheIdsOf(session, chatting), note: cacheIdNote(chatting) },
    });
  });

  router.get('/sessions/:id', (req, res) => {
    // The id becomes a file name and a directory name, so it is validated as a
    // shape before anything touches the disk with it — `..` must never be a
    // session.
    if (!isSessionId(req.params.id)) {
      return res.status(400).json({ error: 'invalid_session_id', detail: 'not a session id' });
    }
    ctx.sessions.reload(req.params.id);
    const session = ctx.sessions.get(req.params.id);
    if (!session) return res.status(404).json({ error: 'unknown_session', detail: `No session ${req.params.id}.` });
    // Each picture a link the panel fetches when it draws it (D483); a caller
    // that wants them inline, as before, asks with `?pictures=data`.
    res.json(withWorkdir(ctx, session, { inline: req.query?.pictures === 'data' }));
  });

  /**
   * One picture of a conversation, by the link its lines are sent with
   * (D483): `{ mediaType, data }`. The link is a hash of the picture, so what
   * it names never changes and the browser may keep it.
   */
  router.get('/sessions/:id/pictures/:ref', (req, res) => {
    if (!isSessionId(req.params.id)) {
      return res.status(400).json({ error: 'invalid_session_id', detail: 'not a session id' });
    }
    if (!REF_PATTERN.test(req.params.ref)) return res.status(400).json({ error: 'invalid_request', detail: 'not a picture link' });
    const session = ctx.sessions.get(req.params.id);
    if (!session) return res.status(404).json({ error: 'unknown_session', detail: `No session ${req.params.id}.` });
    // A picture of a message moved to the `.jsonl` (D583) is looked for there too.
    const found = pictureIndex(session.messages ?? []).get(req.params.ref)
      ?? pictureIndex(ctx.sessions.allMovedLines?.(req.params.id) ?? []).get(req.params.ref);
    if (!found) return res.status(404).json({ error: 'unknown_picture', detail: 'This conversation has no such picture.' });
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
    return res.json({ mediaType: found.mediaType ?? 'image/png', data: found.data });
  });

  /**
   * The messages a moved compaction covers (D583), read from the
   * conversation's `.jsonl` in order, each picture a link as
   * `GET /sessions/:id` sends them. 404 for a record that has not moved.
   */
  router.get('/sessions/:id/moved/:kid', (req, res) => {
    if (!isSessionId(req.params.id)) {
      return res.status(400).json({ error: 'invalid_session_id', detail: 'not a session id' });
    }
    if (!/^k[a-z]*-[A-Za-z0-9-]{1,80}$/.test(req.params.kid)) {
      return res.status(400).json({ error: 'invalid_request', detail: 'not a compaction id' });
    }
    if (!ctx.sessions.get(req.params.id)) return res.status(404).json({ error: 'unknown_session', detail: `No session ${req.params.id}.` });
    const lines = ctx.sessions.movedLines(req.params.id, req.params.kid);
    if (!lines) return res.status(404).json({ error: 'not_moved', detail: 'This conversation has no such moved compaction.' });
    res.json({ id: req.params.kid, messages: linkPictures(lines) });
  });

  router.patch('/sessions/:id', async (req, res) => {
    if (!isSessionId(req.params.id)) {
      return res.status(400).json({ error: 'invalid_session_id', detail: 'not a session id' });
    }
    // A branch names where its moved records came from (D583): their `.jsonl` is copied.
    if (req.body?.movedFrom !== undefined && !isSessionId(req.body.movedFrom)) {
      return res.status(400).json({ error: 'invalid_request', detail: 'movedFrom must be a session id' });
    }
    const movedFrom = req.body?.movedFrom ?? null;
    if (req.body && typeof req.body === 'object') delete req.body.movedFrom;
    /*
     * Pictures by link (D483): a panel holds each as a link, and saves its
     * lines that way. Filled from what this conversation has stored — and, for
     * a branch, from the one it was branched from (`picturesFrom`) — so a
     * save never writes a link where a picture was. A link to a picture
     * neither has is refused.
     */
    if (req.body?.picturesFrom !== undefined && !isSessionId(req.body.picturesFrom)) {
      return res.status(400).json({ error: 'invalid_request', detail: 'picturesFrom must be a session id' });
    }
    const unfilled = fillBody(req.body, 'messages', [
      ctx.sessions.get(req.params.id),
      req.body?.picturesFrom ? ctx.sessions.get(req.body.picturesFrom) : null,
    ]);
    if (unfilled) return res.status(400).json({ error: 'invalid_request', detail: unfilled });
    if (req.body && typeof req.body === 'object') delete req.body.picturesFrom;

    // The cached head (D462) is written by the agent's turns, never by a save.
    const invalid = (req.body?.head !== undefined ? 'head is the agent\'s own' : null)
      // Set by Apply (D469), never by a save.
      ?? (req.body?.applied !== undefined ? 'applied is the agent\'s own' : null)
      // Held ticks are written by the hold below, never sent (D471).
      ?? (req.body?.pending !== undefined ? 'pending is the agent\'s own' : null)
      // What failed compactions spent (D620), counted by the agent alone.
      ?? (req.body?.compactSpend !== undefined ? 'compactSpend is the agent\'s own' : null)
      ?? invalidPatch(req.body) ?? invalidAgents(ctx, req.params.id, req.body.agents);
    if (invalid) return res.status(400).json({ error: 'invalid_request', detail: invalid });

    /*
     * A transcript written against the timecode it was read at (D216, D233).
     *
     * Each panel saves the *whole* message list. With the web panel open on a
     * phone and the side panel open here, one that has not seen the other's
     * new messages would write its older list over them — and nothing would
     * say so. So a save of messages or compactions may name `baseAt`, the
     * timecode it started from; if the conversation has moved on since, it is
     * refused with 409 and the panel merges and saves again. A save without
     * `baseAt` is still accepted, as before.
     */
    const writesTranscript = Array.isArray(req.body.messages) || Array.isArray(req.body.compactions);
    if (writesTranscript && req.body.baseAt !== undefined) {
      const current = ctx.sessions.get(req.params.id);
      if (current && req.body.baseAt !== current.at) {
        return res.status(409).json({
          error: 'stale_session',
          detail: `This conversation changed elsewhere (${current.at}, not ${req.body.baseAt}).`,
          at: current.at,
        });
      }
    }

    // Read before the write, so "did this save change anything?" can be
    // answered afterwards. A panel saves the whole transcript for reasons that
    // often change nothing in it, and announcing those is what made the other
    // device redraw for nothing.
    const was = ctx.sessions.get(req.params.id);
    const before = was?.at;
    // What the lists and the model pickers show, read before the write for the
    // same reason as the timecode: to tell afterwards whether it changed.
    // The settings' timecode, not a comparison of the four values the frame
    // carries: a skill, a tool, the instruction and the short-term memory are
    // settings too, and comparing only what fits in the frame is what kept
    // them from ever reaching another device (D235).
    const metaAtBefore = was?.metaAt;
    // A tick while a cache run is going is held until Apply (D471).
    let patch = holdSettings(was, req.body);
    /*
     * A compaction saved by a panel, or another model chosen, resets the cache
     * anyway: the held ticks go into effect with it, now rather than at the
     * next message, so every tab shows them applied (D471).
     */
    const covering = (list) => (Array.isArray(list) ? list.filter((g) => Array.isArray(g?.covers) && g.covers.length).length : 0);
    const compacted = Array.isArray(req.body.compactions) && covering(req.body.compactions) > covering(was?.compactions);
    const switched = ['provider', 'model'].some((k) => Object.hasOwn(req.body, k) && (req.body[k] ?? null) !== (was?.[k] ?? null));
    const pendingNow = patch?.pending !== undefined ? patch.pending : was?.pending;
    if ((compacted || switched) && pendingNow) patch = { ...patch, ...pendingPatch({ pending: pendingNow }) };
    const session = ctx.sessions.update(req.params.id, patch);
    if (!session) return res.status(404).json({ error: 'unknown_session', detail: `No session ${req.params.id}.` });
    if (movedFrom && movedFrom !== req.params.id && ctx.sessions.get(movedFrom)) ctx.sessions.copyMovedFrom?.(movedFrom, req.params.id);
    /*
     * The write is queued rather than synchronous now, so the response waits
     * for it. Not politeness — `GET /sessions/:id` calls `reload()`, which
     * re-reads the file over the in-memory conversation, and answering a save
     * before it landed would let the very next read put the old transcript
     * back. The event loop is free during the wait, which is the whole point;
     * the promise a 200 makes is unchanged.
     */
    await ctx.sessions.flush(req.params.id);
    /*
     * Tell the other devices with this conversation open (D216, by socket).
     *
     * After the flush, so a panel that comes straight back for the whole
     * conversation reads the transcript this save established rather than the
     * one before it. `x-aida-client` names the connection that saved, which is
     * skipped: it already has the change, and telling it would have it re-open
     * what it has just written.
     */
    if (session.at !== before) {
      ctx.live?.announce(req.params.id, session.at, req.get('x-aida-client') ?? null);
    }
    /*
     * A rename or a model pick, told to every device at once.
     *
     * Settings never move the transcript's timecode, on purpose — they do not
     * overwrite each other the way a transcript does; they carry `metaAt`,
     * their own, so a device can tell an old settings event from a new one
     * rather than applying whichever arrives last. They used to reach another
     * device
     * only when something else made it re-open the conversation. Compared
     * rather than inferred from the body, so a save that names the same model
     * says nothing, and a title the store gives a conversation from its first
     * line says something although nobody sent one.
     */
    if (session.metaAt !== metaAtBefore) {
      ctx.live?.announceMeta?.(
        req.params.id,
        { ...sessionMeta(session), metaAt: session.metaAt },
        req.get('x-aida-client') ?? null,
      );
    }
    /*
     * Another model, or the conversation itself changed: a message the queue
     * holds until it fits is measured again now (D591), not at the next pump.
     */
    if (switched || session.at !== before) ctx.agentQueue?.wake?.();
    // Which conversations it may ask is not a setting `session_meta` carries,
    // and Manage counts them on each row.
    if (Object.hasOwn(req.body ?? {}, 'agents')) ctx.live?.announceActivity?.(req.params.id, 'agents');
    // A long-term tick or the summary changed: the Memory tab and Manage → Memory redraw (D399).
    if (['longOff', 'shortMemory', 'autoMemory'].some((k) => Object.hasOwn(req.body ?? {}, k))) ctx.live?.announceActivity?.(req.params.id, 'memory');
    res.json(withWorkdir(ctx, session));
  });

  /**
   * How far a conversation's transcript has got, and nothing else (D216).
   *
   * Asked by a panel that has the conversation open and is idle, so a message
   * sent from another device appears here. The whole session is what
   * `GET /sessions/:id` is for; this is the cheap question of whether to ask
   * it. Read from memory, not from disk.
   *
   * **It says what the end of the transcript looks like, not only that it
   * moved.** The timecode answers "has this been written since?", which is
   * not the question the panel needs — re-opening a conversation throws the
   * log away and rebuilds it, so doing that for a write that added nothing
   * visible is a redraw the reader pays for and gets nothing from.
   *
   * Three fields, none of them the transcript itself: how many lines there
   * are, the id of the last one, and how long its content is. Together they
   * catch a line appended, a line removed, and the last line being rewritten —
   * which is every way the end of a conversation changes. A panel holding the
   * same three is looking at what the agent has.
   */
  router.get('/sessions/:id/sync', (req, res) => {
    // Carries the title and the model as well, so a panel on the poll rather
    // than the socket picks up a rename on the same tick as a message.
    if (!isSessionId(req.params.id)) {
      return res.status(400).json({ error: 'invalid_session_id', detail: 'not a session id' });
    }
    const session = ctx.sessions.get(req.params.id);
    if (!session) return res.status(404).json({ error: 'unknown_session', detail: `No session ${req.params.id}.` });
    const messages = session.messages ?? [];
    const last = messages.at(-1) ?? null;
    res.json({
      id: session.id,
      // The two timecodes: when the transcript last changed, and when the
      // settings last did. One clock, so a panel orders both against what it
      // already has without consulting its own (D233).
      at: session.at ?? null,
      metaAt: session.metaAt ?? null,
      // Whether a compaction is running against this conversation right now
      // (D236). On the cheap question because that is what a device asks when
      // it arrives, and the lock has to hold for a panel that was not
      // connected when the compaction started.
      compacting: ctx.compactions?.busy?.(session.id) === true,
      // What it is doing (D563), for a panel that arrives or polls while it
      // runs: a few kilobytes at most, and only then.
      ...(ctx.compactions?.progressFor?.(session.id) ? { compactProgress: ctx.compactions.progressFor(session.id) } : {}),
      updatedAt: session.updatedAt,
      count: messages.length,
      lastId: last?.id ?? null,
      // The length rather than the content: this route is asked on a timer and
      // must not carry a reply. It is only ever compared with itself.
      lastLen: typeof last?.content === 'string' ? last.content.length : 0,
      ...sessionMeta(session),
    });
  });

  /**
   * The verb stays `DELETE` and the button still says Delete; the store hides.
   *
   * Renaming the route would break nothing but would put the honest word in the
   * one place nobody reads and leave the reassuring one in the panel, which is
   * backwards. The contract here is "make this conversation go away", the store
   * decides how thoroughly, and the reply says which it did rather than
   * claiming a deletion that did not happen.
   */
  router.delete('/sessions/:id', async (req, res) => {
    if (!isSessionId(req.params.id)) {
      return res.status(400).json({ error: 'invalid_session_id', detail: 'not a session id' });
    }
    const hidden = ctx.sessions.hide(req.params.id);
    // A hide that is only in memory is undone by the next `reload()`, which
    // would read `hide: false` back off the stale file and quietly return the
    // conversation to the list.
    await ctx.sessions.flush(req.params.id);
    if (hidden) ctx.live?.announceSessions?.(req.params.id, 'deleted', req.get('x-aida-client') ?? null);
    res.json({ id: req.params.id, hidden });
  });

  /**
   * Memory as lists (D399): long-term, shared by every chat, and each chat's
   * short-term. Every change is told to every device as `activity` with
   * change `memory`, so a Memory tab and Manage → Memory redraw.
   */
  const memoryChanged = (id) => ctx.live?.announceActivity?.(id ?? 'memory', 'memory');
  const STATUS = { missing: 404, invalid: 400, first_line: 409, stale: 409 };
  const answer = (res, result, okStatus = 200) => (result.error
    ? res.status(STATUS[result.code] ?? 400).json({ error: result.code ?? 'invalid_request', detail: result.error })
    : res.status(okStatus).json(result));
  const chatId = (req, res) => {
    if (isSessionId(req.params.id) && ctx.sessions.get(req.params.id)) return req.params.id;
    res.status(404).json({ error: 'unknown_session', detail: `No session ${req.params.id}.` });
    return null;
  };

  /**
   * Manage → Memory: the shared list, with how many chats leave each line
   * out and the title of the chat a line came from; and every chat's
   * short-term list that holds anything.
   */
  router.get('/memory', (_req, res) => {
    const counts = ctx.sessions.longOffCounts();
    const title = (id) => (id ? ctx.sessions.get(id)?.title ?? null : null);
    res.json({
      long: ctx.sessions.longList().map((f) => ({
        ...f,
        label: memoryLabel('long', f.n),
        first: f.id === 'core',
        offIn: counts.get(f.id) ?? 0,
        ...(f.from ? { fromTitle: title(f.from) } : {}),
      })),
      chats: ctx.sessions.allShort(),
    });
  });

  /** Long-term's first line as one text: what this route was before D399. */
  router.put('/memory', async (req, res) => {
    const { long } = req.body ?? {};
    if (typeof long !== 'string') {
      return res.status(400).json({ error: 'invalid_request', detail: 'long must be a string' });
    }
    ctx.sessions.setLongMemory(long);
    await ctx.sessions.flushMemory();
    log.info('memory_saved', { chars: long.length });
    memoryChanged(null);
    res.json({ long: ctx.sessions.longMemory });
  });

  router.post('/memory/long', async (req, res) => {
    const result = ctx.sessions.addLong({ text: req.body?.text, by: 'you' });
    if (!result.error) {
      await ctx.sessions.flushMemory();
      log.info('memory_added', { scope: 'long', by: 'you' });
      memoryChanged(null);
    }
    return answer(res, result, 201);
  });

  /** A new order for long-term's lines after the first (D400): every one, once. */
  router.put('/memory/long/order', async (req, res) => {
    const result = ctx.sessions.reorderLong(req.body?.ids);
    if (!result.error) {
      await ctx.sessions.flushMemory();
      memoryChanged(null);
    }
    return answer(res, result);
  });

  router.patch('/memory/long/:fid', async (req, res) => {
    const { fid } = req.params;
    // The person's save (D579): the line is theirs, its words changed or not.
    const result = ctx.sessions.updateLong(fid, { text: req.body?.text, by: 'you' });
    if (!result.error) {
      await ctx.sessions.flushMemory();
      memoryChanged(null);
    }
    return answer(res, result);
  });

  router.delete('/memory/long/:fid', async (req, res) => {
    const { fid } = req.params;
    const result = ctx.sessions.removeLong(fid);
    if (!result.error) {
      await ctx.sessions.flushMemory();
      log.info('memory_removed', { scope: 'long' });
      memoryChanged(null);
    }
    return answer(res, result);
  });

  /** Both lists as this chat sees them, each line with its tick. */
  router.get('/sessions/:id/memory', (req, res) => {
    const id = chatId(req, res);
    if (!id) return undefined;
    return res.json(ctx.sessions.memoryLists(id));
  });

  router.post('/sessions/:id/memory', async (req, res) => {
    const id = chatId(req, res);
    if (!id) return undefined;
    const result = ctx.sessions.addShort(id, { text: req.body?.text, by: 'you' });
    if (!result.error) {
      await ctx.sessions.flush(id);
      log.info('memory_added', { scope: 'short', by: 'you' });
      memoryChanged(id);
    }
    return answer(res, result, 201);
  });

  router.put('/sessions/:id/memory/order', async (req, res) => {
    const id = chatId(req, res);
    if (!id) return undefined;
    const result = ctx.sessions.reorderShort(id, req.body?.ids);
    if (!result.error) {
      await ctx.sessions.flush(id);
      memoryChanged(id);
    }
    return answer(res, result);
  });

  router.patch('/sessions/:id/memory/:fid', async (req, res) => {
    const id = chatId(req, res);
    if (!id) return undefined;
    const { fid } = req.params;
    // #smf1 is the summary (D488): Compact writes it, and the model rewrites it on Refine.
    if (fid === SUMMARY_ID && req.body?.text !== undefined) {
      return answer(res, { error: `${memoryLabel('short', 1)} is the summary Compact writes; ask the model to rewrite it with Refine.`, code: 'first_line' });
    }
    // The person's save (D568, D579): the line is theirs, its words changed or not.
    const result = ctx.sessions.updateShort(id, fid, { text: req.body?.text, on: req.body?.on, by: 'you' });
    if (!result.error) {
      await ctx.sessions.flush(id);
      memoryChanged(id);
    }
    return answer(res, result);
  });

  router.delete('/sessions/:id/memory/:fid', async (req, res) => {
    const id = chatId(req, res);
    if (!id) return undefined;
    const { fid } = req.params;
    const result = ctx.sessions.removeShort(id, fid);
    if (!result.error) {
      await ctx.sessions.flush(id);
      log.info('memory_removed', { scope: 'short' });
      memoryChanged(id);
    }
    return answer(res, result);
  });

  /** Make long-term: a line moves to the shared list, on in every chat; the summary is copied (D400). */
  router.post('/sessions/:id/memory/:fid/to-long', async (req, res) => {
    const id = chatId(req, res);
    if (!id) return undefined;
    const { fid } = req.params;
    const result = ctx.sessions.shortToLong(id, fid);
    if (!result.error) {
      await Promise.all([ctx.sessions.flush(id), ctx.sessions.flushMemory()]);
      log.info('memory_moved', { to: 'long' });
      memoryChanged(id);
    }
    return answer(res, result);
  });

  return router;
}
