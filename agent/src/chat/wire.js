/**
 * A stored conversation, as the messages a model is sent.
 *
 * The panel has always built these itself — `forWire(liveView().tail)` in
 * `panel.js` — and the agent only ever received the result. A conversation
 * asked by another one as a subagent has no panel doing that, so the agent
 * needs the same answer from the same record.
 *
 * **A port, not a second opinion.** Every rule here is the panel's, in the
 * panel's order, and `wire-parity.test.js` runs both against the same
 * conversations so the two cannot drift: a child that saw a different history
 * from the one its own panel would have sent is a child answering a
 * conversation nobody can see.
 *
 * What is deliberately absent: the compaction *summary*. It is the
 * conversation's `shortMemory`, which `memoryBlock` already puts in the system
 * prompt for every turn, panel or not.
 */

/** The lines no compaction stands in for — `liveView().tail`. */
export function liveTail(session) {
  const messages = Array.isArray(session?.messages) ? session.messages : [];
  const compactions = Array.isArray(session?.compactions) ? session.compactions : [];
  if (compactions.length === 0) return messages;
  const covered = new Set(compactions.flatMap((c) => c.covers ?? []));
  return messages.filter((m) => !covered.has(m.id));
}

/**
 * The opening line of AIDA's record of what a reply ran (D456).
 *
 * The record used to open the reply itself, in the model's own voice, so every
 * earlier reply a model read began with `[ran] … [output] … [/ran]` — and a
 * model continuing its own pattern wrote one more, output and all, for a
 * command it never ran. It now rides at the head of the next user line, says
 * who wrote it, and a reply never contains one.
 */
export const RECORD_OPEN = "[record] What AIDA ran for the assistant's reply above, from the real runs. AIDA wrote this; the assistant never writes one.";
export const RECORD_CLOSE = '[/record]';

/**
 * Does this text write a command record of its own (D456)?
 *
 * A line that *starts* with one of the record's markers. Mid-line mentions —
 * explaining the format, quoting `[ran]` in backticks — are not one.
 */
export function madeUpRecord(text) {
  return typeof text === 'string'
    && /^[ \t]*\[(?:ran\b[^\]\n]*\]|\/ran\]|output\]|result\]|record\]|\/record\])/m.test(text);
}

/**
 * A reply's prose with any record it wrote itself taken out (D456).
 *
 * Kept on disk and on screen as written; only the wire is changed. Sent back
 * whole, a made-up block reads to the next turn exactly like a real one — the
 * pattern this decision removes, put back by the model that broke it.
 */
export function disarm(prose) {
  if (!madeUpRecord(prose)) return prose;
  return prose.replace(
    /^[ \t]*\[(?:ran\b[^\]\n]*|record)\][\s\S]*?(?:^[ \t]*\[\/(?:ran|record)\][ \t]*$|(?![\s\S]))/gm,
    '(AIDA removed a command record the assistant wrote itself here. Nothing was run for it.)',
  ).replace(/^([ \t]*)\[(\/ran|output|result|record|\/record)\]/gm, '$1($2)');
}

/** The `[ran]` blocks for a line's runs, collapsed ones as their one line. */
function runBlocks(m, describedBy) {
  const parts = [];
  const spoken = new Set();
  for (const run of m.tools ?? []) {
    if (run.compactId) {
      const group = describedBy?.(run);
      if (group?.summary) {
        if (spoken.has(group.id)) continue;
        spoken.add(group.id);
        const count = (m.tools ?? []).filter((r) => r.compactId === group.id).length;
        const many = count > 1 ? `, ${count} commands` : '';
        parts.push(`[ran, compacted${many}] ${group.summary}\n[/ran]`);
        continue;
      }
    }
    const lines = [`[ran] ${run.command}`];
    if (run.purpose) lines.push(`[why] ${run.purpose}`);
    if (run.status) lines.push(`[result] ${run.status}`);
    else if (m.role === 'user') lines.push('[result] Still running');
    if (run.output) lines.push('[output]', run.output);
    if (run.clipped) lines.push(`[note] ${run.clipped.toLocaleString()} characters of this run were not kept`);
    parts.push(`${lines.join('\n')}\n[/ran]`);
  }
  return parts;
}

/**
 * A line as the model reads it — `withEvidence`.
 *
 * A command the person ran again or a task ran (D318, D321) carries its runs
 * in its own content: it is their line. An assistant line carries its words
 * and, for a compaction only, its reasoning (D353); what it ran goes on the
 * user line after it, through `forWire` (D456).
 */
export function withEvidence(m, { thinking = false, describedBy = null } = {}) {
  const rerun = m.role === 'user' && Boolean(m.rerun) && Array.isArray(m.tools);
  const scheduledRun = m.role === 'user' && Boolean(m.scheduled) && !m.content && Array.isArray(m.tools) && m.tools.length > 0;
  if (typeof m.content !== 'string') return m.content;
  // An agent's task as it was sent, framed (D536): the same bytes on every
  // later turn, so the prompt that cached it still matches.
  if (m.role === 'user' && typeof m.wire === 'string' && m.wire && !rerun && !scheduledRun) return m.wire;
  if (rerun || scheduledRun) {
    const parts = [];
    if (rerun) parts.push('[rerun] The user ran this command again themselves, from its card. The result is theirs.');
    if (scheduledRun) parts.push('[scheduled] A task the user scheduled ran this command, in a window on their machine. The result is theirs.');
    parts.push(...runBlocks(m, describedBy));
    if (m.content) parts.push(m.content);
    return parts.join('\n\n');
  }
  if (m.role !== 'assistant') return m.content;
  const parts = [];
  if (thinking && m.thinking) parts.push(`[reasoning]\n${m.thinking}\n[/reasoning]`);
  if (m.content) parts.push(disarm(m.content));
  return parts.join('\n\n');
}

/**
 * What reached a running turn at a round (D478), as the model read it at
 * the end of a tool result: the person's steers, then the agents' answers.
 */
export function arrivalsText(taken) {
  const steers = taken.filter((a) => a.kind === 'steer').map((a) => `The user says, while you work:\n${a.text}`);
  // An agent's note (D487) and the answers, in the order they came.
  const agents = taken.filter((a) => a.kind === 'answer' || a.kind === 'note').map((a) => (a.kind === 'note' ? noteText(a) : a.text));
  return ['(This reached the conversation while you worked.)', ...steers, ...agents].join('\n\n');
}

/**
 * An agent's note (D487) as the asking model reads it: who, and that it came
 * while the agent worked on the task, not as its answer.
 */
export function noteText(note) {
  const who = `${note.agent ?? 'An agent'}${note.title ? ` ("${note.title}")` : ''}`;
  return `${who} says, while it works on a task you gave it:\n${note.text ?? ''}`;
}

/** How much of an answer a reply keeps of it (D478); the model had it whole. */
export const ARRIVAL_KEPT = 4_000;
export function clipArrival(text) {
  if (typeof text !== 'string' || text.length <= ARRIVAL_KEPT) return text ?? '';
  return `${text.slice(0, ARRIVAL_KEPT)}\n… ${(text.length - ARRIVAL_KEPT).toLocaleString('en-US')} characters not kept here`;
}

/** A reply's arrivals (D478) in its record, so a compaction and another model read them. */
function arrivalBlocks(m) {
  return (Array.isArray(m.arrived) ? m.arrived : []).map((a) => {
    if (a.kind === 'steer') return `[steer] The user said this while the reply was being worked on, at round ${a.round ?? '?'}:\n${a.text ?? ''}\n[/steer]`;
    // An agent's note (D487): its own words, not the user's, and not its answer.
    if (a.kind === 'note') return `[note] ${a.agent ?? 'An agent'} sent this while working on its task, at round ${a.round ?? '?'}:\n${a.text ?? ''}\n[/note]`;
    return `[answer] Reached the reply at round ${a.round ?? '?'}:\n${a.text ?? ''}\n[/answer]`;
  });
}

/** AIDA's record of what an assistant line ran, or '' (D456), and what reached it (D478). */
export function recordOf(m, { describedBy = null } = {}) {
  if (m.role !== 'assistant') return '';
  const blocks = [...runBlocks(m, describedBy), ...arrivalBlocks(m)];
  return blocks.length ? `${RECORD_OPEN}\n\n${blocks.join('\n\n')}\n${RECORD_CLOSE}` : '';
}

/** A user line with AIDA's record in front of it. */
function withRecord(content, record) {
  if (Array.isArray(content)) return [{ type: 'text', text: record }, ...content];
  return typeof content === 'string' && content ? `${record}\n\n${content}` : record;
}

/**
 * A reply's rounds as the turn sent them (D463): each tool round's assistant
 * blocks and the results that answered them, then the reply's last words.
 *
 * Sent back as they are on every turn after, so the next request starts with
 * exactly what the last call of this one sent, and reads it from the cache.
 * They used to go back as the reply's words and a record of its runs, which
 * matched nothing that had been sent: every turn that ran a command was
 * written to the cache again from its question on.
 *
 * Two things are not as they went: pictures a result showed (D418) are not
 * kept or sent again, a line saying so in their place; and a call the turn
 * was stopped before answering gets a result saying that, without which the
 * request would be refused. Null for a turn with no tool round.
 */
export const STOPPED_RESULT = 'Not run: the turn was stopped first.';
export const PICTURES_NOT_AGAIN = '(The pictures this showed are not sent again.)';

export function sentOf(rounds, final = null, words = '') {
  if (!Array.isArray(rounds) || !rounds.length) return null;
  // A round cut before any of its calls came back (a stopped turn, D537) is
  // not one: calls with nothing after them cannot be sent again.
  const lastLine = rounds.at(-1);
  if (lastLine?.role === 'assistant' && Array.isArray(lastLine.content) && lastLine.content.some((b) => b?.type === 'tool_use')) {
    return sentOf(rounds.slice(0, -1), final, words);
  }
  // An adapter that handed back no blocks for a round left nothing to send
  // again: that reply goes back as its words and record, as before.
  const empty = (c) => (Array.isArray(c) ? c.length === 0 : !c);
  if (rounds.some((m) => empty(m.content))) return null;
  const block = (b) => {
    if (b?.type !== 'tool_result' || !Array.isArray(b.images) || !b.images.length) return JSON.parse(JSON.stringify(b));
    const { images: _images, ...rest } = b;
    const copy = JSON.parse(JSON.stringify(rest));
    copy.content = Array.isArray(copy.content)
      ? [...copy.content, { type: 'text', text: PICTURES_NOT_AGAIN }]
      : `${copy.content ?? ''}\n\n${PICTURES_NOT_AGAIN}`;
    return copy;
  };
  const out = rounds.map((m) => ({ role: m.role, content: Array.isArray(m.content) ? m.content.map(block) : m.content }));
  out.forEach((m, i) => {
    if (m.role !== 'assistant' || !Array.isArray(m.content)) return;
    const next = out[i + 1];
    if (next?.role !== 'user' || !Array.isArray(next.content)) return;
    const answered = new Set(next.content.filter((b) => b?.type === 'tool_result').map((b) => b.tool_use_id));
    for (const call of m.content.filter((b) => b?.type === 'tool_use' && !answered.has(b.id))) {
      next.content.push({ type: 'tool_result', tool_use_id: call.id, content: STOPPED_RESULT, is_error: true });
    }
  });
  const last = Array.isArray(final) ? final.filter((b) => b && b.type !== 'tool_use').map(block) : [];
  if (last.length) out.push({ role: 'assistant', content: last });
  else if (words) out.push({ role: 'assistant', content: [{ type: 'text', text: words }] });
  return out;
}

/**
 * Whether a reply goes back as its kept rounds: only to the model that sent
 * them (another model is a reset, and cannot read the first one's thinking),
 * and never to a compaction, which reads the reply's words and reasoning.
 */
function replaysSent(m, { thinking = false, binding = null } = {}) {
  return !thinking
    && Array.isArray(m.sent) && m.sent.length > 0
    && Boolean(binding?.provider) && m.provider === binding.provider && m.model === binding.model;
}

/** An assistant line's blocks with any command record it wrote itself taken out (D456). */
function disarmBlocks(content) {
  if (typeof content === 'string') return disarm(content);
  if (!Array.isArray(content)) return content;
  // Claude's text blocks, and Gemini's parts, which carry text with no type.
  return content.map((b) => ((b?.type === 'text' || (b && b.type === undefined)) && typeof b.text === 'string' ? { ...b, text: disarm(b.text) } : b));
}

/**
 * `forWire`, over lines already filtered to the ones that are sent.
 *
 * An assistant line goes as its words; the record of what it ran waits for
 * the next user line and leads it. A line that ran things and said nothing is
 * not sent at all — its record still is. One left at the end with no user
 * line after it is a user line of its own, unless `ask` names the question
 * that comes next.
 */
export function carryRecords(list, { thinking = false, describedBy = null, ask, binding = null, ends = null, owners = null, updatesAfter = null } = {}) {
  // A line's update from before the last Apply is not sent (D471): the head
  // composed since has everything it told, and the cache was written fresh.
  const updateOf = (m) => (typeof m.update === 'string' && m.update
    && !(Number.isFinite(updatesAfter) && Number.isFinite(m.at) && m.at <= updatesAfter) ? m.update : null);
  const out = [];
  let pending = [];
  // Which stored message each line sent ends with (D468), into `ends` when
  // asked: a compaction that finished only its first lines covers up to there.
  // A record rides on the line after its reply, so that line ends with it; a
  // reply sent as several rounds ends on its last; the asked question on none.
  // And whose own words each line carries (D472), into `owners`: never none,
  // so a compaction stopped partway can say which live message its summary
  // already holds part of. A record's line is the user line's, as in `ends`.
  const ended = (id, own = id) => {
    if (ends) ends.push(id ?? null);
    if (owners) owners.push(own ?? null);
  };
  let last = null;
  for (const m of list) {
    last = m.id ?? null;
    // A reply whose rounds were kept as sent goes back as them (D463).
    if (m.role === 'assistant' && replaysSent(m, { thinking, binding })) {
      m.sent.forEach((line, i) => {
        out.push({ role: line.role, content: line.role === 'assistant' ? disarmBlocks(line.content) : line.content });
        ended(i === m.sent.length - 1 ? last : null, last);
      });
      continue;
    }
    if (m.role === 'assistant') {
      const record = recordOf(m, { describedBy });
      if (record) pending.push(record);
      const content = withEvidence(m, { thinking, describedBy });
      if (content) { out.push({ role: 'assistant', content }); ended(record ? null : last, last); }
      continue;
    }
    const content = withEvidence(m, { thinking, describedBy });
    // The records first, then the line's own update (D462), then its words.
    const update = updateOf(m);
    const lead = [...pending, ...(update ? [update] : [])];
    out.push({ role: m.role, content: lead.length ? withRecord(content, lead.join('\n\n')) : content });
    ended(last);
    pending = [];
  }
  if (ask !== undefined) { out.push({ role: 'user', content: pending.length ? withRecord(ask, pending.join('\n\n')) : ask }); ended(null, null); }
  else if (pending.length) { out.push({ role: 'user', content: pending.join('\n\n') }); ended(last); }
  return out;
}

/**
 * The stored messages a compaction of the first `covered` lines it sent stands
 * for (D468): every message of `tail` up to the one the last of those lines
 * ends with (`ends`, from `carryRecords`), asides between them included. None
 * when no such line ends on a message.
 */
export function coversUpTo(tail, ends, covered) {
  for (let i = Math.min(covered, ends?.length ?? 0) - 1; i >= 0; i -= 1) {
    if (!ends[i]) continue;
    const at = tail.findIndex((m) => m.id === ends[i]);
    if (at >= 0) return tail.slice(0, at + 1).map((m) => m.id);
  }
  return [];
}

/**
 * The live messages a compaction stopped partway already holds part of
 * (D472): those whose words are on a line its finished parts reached
 * (`reached`, the last line any of them touched, a first piece included) but
 * that `covers` leaves live, in order. `owners` is from `carryRecords`. Its
 * summary has them in part; the next compaction reads them whole again.
 */
export function partlyAfter(tail, owners, reached, covers) {
  if (!Array.isArray(owners) || !Number.isInteger(reached) || reached < 0) return [];
  const done = new Set(covers);
  const live = new Set((tail ?? []).map((m) => m.id));
  const out = [];
  for (let i = 0; i <= Math.min(reached, owners.length - 1); i += 1) {
    const id = owners[i];
    if (id && live.has(id) && !done.has(id) && !out.includes(id)) out.push(id);
  }
  return out;
}

/**
 * A user line's content with its update put where `carryRecords` puts a stored
 * one (D462): after the records leading it, before its own words.
 *
 * For the line a turn is asking, which the caller built before the update was
 * known. The records are recognised by their markers: each opens with
 * `RECORD_OPEN` and ends on a line of its own with `RECORD_CLOSE`.
 */
export function insertUpdate(content, update) {
  if (!update) return content;
  if (Array.isArray(content)) {
    const first = content[0];
    if (first?.type === 'text' && typeof first.text === 'string' && first.text.startsWith(RECORD_OPEN)) {
      return [{ ...first, text: `${first.text}\n\n${update}` }, ...content.slice(1)];
    }
    return [{ type: 'text', text: update }, ...content];
  }
  const text = typeof content === 'string' ? content : '';
  let at = 0;
  while (text.startsWith(RECORD_OPEN, at)) {
    const end = text.indexOf(`\n${RECORD_CLOSE}`, at);
    if (end === -1) break;
    at = end + RECORD_CLOSE.length + 1;
    if (text.startsWith('\n\n', at)) at += 2;
  }
  if (at === 0) return text ? `${update}\n\n${text}` : update;
  const records = text.slice(0, at).replace(/\n\n$/, '');
  const own = text.slice(at);
  return own ? `${records}\n\n${update}\n\n${own}` : `${records}\n\n${update}`;
}

/**
 * `forWire(liveView().tail)`: what a turn in this conversation is sent. With
 * `thinking`, `forWire(tail, { thinking: true })`: what a compaction is sent.
 * With `ask`, the question a headless turn adds, carrying the last reply's
 * record in front of it.
 */
export function wireMessages(session, { thinking = false, ask, ends = null, owners = null } = {}) {
  const compactions = Array.isArray(session?.compactions) ? session.compactions : [];
  // A collapsed run's description goes on the wire from the next compaction
  // on (D464): sent before it, it would change a line already sent, and the
  // cache with it. The groups up to the last one covering lines, or up to the
  // last record when the waiting changes were applied (D469), the later.
  const covering = compactions.reduce((at, g, i) => (Array.isArray(g?.covers) && g.covers.length ? i : at), -1);
  const through = session?.applied?.through ? compactions.findIndex((g) => g?.id === session.applied.through) : -1;
  const lastCover = Math.max(covering, through);
  const byId = new Map(compactions.filter((g, i) => i <= lastCover).map((g) => [g.id, g]));
  const describedBy = (run) => byId.get(run.compactId) ?? null;
  const sent = liveTail(session)
    // A scheduled ping's or command's line (D394): shown, never sent.
    .filter((m) => !m.aside)
    .filter((m) => !(m.role === 'assistant' && !m.content && !m.tools?.length));
  // The model the conversation is on, which a reply's kept rounds go back to (D463).
  const binding = session?.provider ? { provider: session.provider, model: session.model ?? null } : null;
  return carryRecords(sent, { thinking, describedBy, binding, ends, owners, updatesAfter: session?.applied?.at ?? null, ...(ask !== undefined ? { ask } : {}) });
}
