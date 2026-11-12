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
 * An assistant line with the commands it ran written in front of it —
 * `withEvidence`, with reasoning left out as a turn sends it.
 */
export function withEvidence(m, { thinking = false, describedBy = null } = {}) {
  // A command the person ran again from its card (D318), or one a task they
  // scheduled ran (D321): their line, read as what they did rather than as
  // something the model ran.
  const rerun = m.role === 'user' && Boolean(m.rerun) && Array.isArray(m.tools);
  const scheduledRun = m.role === 'user' && Boolean(m.scheduled) && !m.content && Array.isArray(m.tools) && m.tools.length > 0;
  const byUser = rerun || scheduledRun;
  if ((m.role !== 'assistant' && !byUser) || typeof m.content !== 'string') return m.content;
  const parts = [];
  if (rerun) parts.push('[rerun] The user ran this command again themselves, from its card. The result is theirs.');
  if (scheduledRun) parts.push('[scheduled] A task the user scheduled ran this command, in a window on their machine. The result is theirs.');
  // Only for a compaction, which is the one reader the reasoning is worth the
  // tokens for (D353); a turn leaves it out.
  if (thinking && m.thinking) parts.push(`[reasoning]\n${m.thinking}\n[/reasoning]`);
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
    else if (byUser) lines.push('[result] Still running');
    if (run.output) lines.push('[output]', run.output);
    if (run.clipped) lines.push(`[note] ${run.clipped.toLocaleString()} characters of this run were not kept`);
    parts.push(`${lines.join('\n')}\n[/ran]`);
  }
  if (m.content) parts.push(m.content);
  return parts.join('\n\n');
}

/**
 * `forWire(liveView().tail)`: what a turn in this conversation is sent. With
 * `thinking`, `forWire(tail, { thinking: true })`: what a compaction is sent.
 */
export function wireMessages(session, { thinking = false } = {}) {
  const compactions = Array.isArray(session?.compactions) ? session.compactions : [];
  const byId = new Map(compactions.map((g) => [g.id, g]));
  const describedBy = (run) => byId.get(run.compactId) ?? null;
  return liveTail(session)
    // A scheduled ping's or command's line (D394): shown, never sent.
    .filter((m) => !m.aside)
    .filter((m) => !(m.role === 'assistant' && !m.content && !m.tools?.length))
    .map((m) => ({ role: m.role, content: withEvidence(m, { thinking, describedBy }) }));
}
