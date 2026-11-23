import { createHash } from 'node:crypto';

/**
 * A conversation's cached head (D462): the tools and system text a run of
 * turns is sent with, held still from one reset to the next.
 *
 * Claude, Codex and Gemini cache a request by its prefix, in the order tools →
 * system → messages, and miss from the first byte that changed. The system
 * text carried memory, the clock and the drawboard, and the tools carried the
 * agents, the other conversations and the pictures, so any of those changing
 * missed the whole conversation behind them. Now the head is composed once
 * and sent as it was until something the user chose to reset it happens:
 *
 * - a compaction (a new summary, fewer lines);
 * - a tick: the tools offered (Chat → Tools, the "model may add…" ticks), the
 *   skills, an agent attached, removed, or switched on or off;
 * - another model, which has a cache of its own anyway.
 *
 * Everything else that changes in between — memory, the drawboard, the
 * instruction, a skill's text, the working directory, the agents' and
 * pictures' lists in the tools' descriptions, the time — is told to the model
 * in an `[update]` in front of the next user line, stored on that line and
 * sent the same way on every turn after. The head is rewritten with it at the
 * next reset.
 */

export const UPDATE_OPEN = '[update] What has changed since the start of these instructions, as of this message. AIDA wrote this; the user did not.';
export const UPDATE_CLOSE = '[/update]';

const digest = (text) => createHash('sha256').update(String(text ?? '')).digest('hex').slice(0, 16);

/** Where `told` keeps what the model was last told of the held ticks (D471). */
const HELD_KEY = 'held';
export const HELD_CANCELLED = 'Pending — the user cancelled the settings changes they had not applied. The tools, skills and agents stay as they are now.';

/**
 * What resets the head: everything else is an update.
 *
 * Tool *names*, not definitions: a tick adds or takes away a tool, while a
 * definition also changes when an agent is renamed or a picture is added.
 * Compactions by the groups that cover lines; a collapsed run's description is
 * a group too, and it is not a compaction.
 */
export function headKey({ provider, model, tools = [], skills = [], session = null, parentTools = null }) {
  const compacted = (Array.isArray(session?.compactions) ? session.compactions : [])
    .filter((g) => Array.isArray(g?.covers) && g.covers.length)
    .map((g) => g.id);
  const agents = (Array.isArray(session?.agents) ? session.agents : [])
    .filter((a) => a && !a.off)
    .map((a) => a.id)
    .sort();
  return JSON.stringify({
    provider: provider ?? null,
    model: model ?? null,
    tools: tools.map((t) => t.name).sort(),
    skills: [...skills].sort(),
    agents,
    compacted: [compacted.length, compacted.at(-1) ?? null],
    ...(parentTools ? { parentTools: [...parentTools].sort() } : {}),
  });
}

/**
 * Why the next turn starts a new head, in words (D469): what differs between
 * the stored head's key and the one it would be sent with. Ticks name the
 * tools and skills by name, on or off; agents by their conversation's title.
 * With no head stored: Apply, or nothing sent yet.
 */
export function resetReasons(head, key, { applied = null, title = () => null } = {}) {
  if (!head?.key) return [applied ? 'Apply was pressed' : 'nothing has been sent in this cache run yet'];
  let a;
  let b;
  try {
    a = JSON.parse(head.key);
    b = JSON.parse(key);
  } catch {
    return ['the tools, skills or model changed'];
  }
  const out = [];
  if (a.provider !== b.provider || a.model !== b.model) out.push(`model: ${a.provider}/${a.model} → ${b.provider}/${b.model}`);
  const diff = (was = [], now = []) => ({ on: now.filter((x) => !was.includes(x)), off: was.filter((x) => !now.includes(x)) });
  const tools = diff(a.tools, b.tools);
  if (tools.off.length) out.push(`tools off: ${tools.off.join(', ')}`);
  if (tools.on.length) out.push(`tools on: ${tools.on.join(', ')}`);
  const skills = diff(a.skills, b.skills);
  if (skills.off.length) out.push(`skills off: ${skills.off.join(', ')}`);
  if (skills.on.length) out.push(`skills on: ${skills.on.join(', ')}`);
  const agents = diff(a.agents, b.agents);
  const named = (ids) => ids.map((id) => title(id) || id).join(', ');
  if (agents.off.length) out.push(`agents removed or switched off: ${named(agents.off)}`);
  if (agents.on.length) out.push(`agents attached or switched on: ${named(agents.on)}`);
  if (JSON.stringify(a.compacted) !== JSON.stringify(b.compacted)) out.push('compacted');
  if (JSON.stringify(a.parentTools ?? null) !== JSON.stringify(b.parentTools ?? null)) out.push('the asking conversation\'s tools changed');
  return out.length ? out : ['the tools, skills or model changed'];
}

/** The texts a run of turns can see change: each system part by its label, each tool by its name. */
function sourcesOf(systemParts, tools) {
  const out = {};
  for (const part of systemParts) out[`part:${part.label}`] = part.text ?? '';
  for (const tool of tools) out[`tool:${tool.name}`] = JSON.stringify(tool);
  return out;
}

/** What the model has been told of each source, as digests: the head's own at first. */
export function toldOf(systemParts, tools) {
  return Object.fromEntries(Object.entries(sourcesOf(systemParts, tools)).map(([k, v]) => [k, digest(v)]));
}

/**
 * A fresh head, from a composition made now, with the rung it starts on.
 *
 * The rung is held with it until the next reset (D464): a different effort
 * is a different request to the model, which misses the cached history.
 */
export function newHead(key, { systemParts, tools }, now = Date.now(), effort = null) {
  // A copy as plain data: the head is stored, and sent as it is stored.
  const parts = systemParts.map(({ label, text, stable }) => ({ label, text, stable: Boolean(stable) }));
  const kept = JSON.parse(JSON.stringify(tools));
  return { key, at: now, effort: typeof effort === 'string' && effort ? effort : null, systemParts: parts, tools: kept, told: toldOf(parts, kept) };
}

/**
 * The update a user line carries: what the fresh composition says that the
 * model has not been told, each in full, and the time the line was written
 * when the turn can schedule. Null when there is nothing to say.
 *
 * `told` is advanced only when the caller stores the update with its line.
 */
export function updateFor(head, fresh, { clock = null, held = null } = {}) {
  const sources = sourcesOf(fresh.systemParts, fresh.tools);
  const told = { ...(head.told ?? {}) };
  const said = [];
  // Settings the user changed and has not applied (D471), told once per
  // change; their being cancelled is a change too.
  const heldText = typeof held === 'string' ? held : '';
  if (told[HELD_KEY] !== digest(heldText) && (heldText || told[HELD_KEY])) {
    said.push(heldText || HELD_CANCELLED);
    told[HELD_KEY] = digest(heldText);
  }
  // A part the head had that is gone now (memory emptied) is a change too.
  const labels = [
    ...fresh.systemParts.map((p) => `part:${p.label}`),
    ...Object.keys(told).filter((k) => k.startsWith('part:') && !(k in sources)),
  ];
  for (const k of labels) {
    const text = sources[k] ?? '';
    if (told[k] === digest(text) || (!(k in told) && !text)) continue;
    said.push(`Now — ${k.slice(5)}:\n${text || '(nothing)'}`);
    told[k] = digest(text);
  }
  for (const tool of fresh.tools) {
    const k = `tool:${tool.name}`;
    if (told[k] === digest(sources[k])) continue;
    said.push(`Now — the ${tool.name} tool (call it with what this says, not its first description):\n${tool.description ?? ''}\nParameters: ${JSON.stringify(tool.input_schema ?? {})}`);
    told[k] = digest(sources[k]);
  }
  if (!said.length && !clock) return { text: null, told };
  const body = [clock, ...said].filter(Boolean).join('\n\n');
  return { text: `${UPDATE_OPEN}\n\n${body}\n${UPDATE_CLOSE}`, told };
}
