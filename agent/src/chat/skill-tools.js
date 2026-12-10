import { loadSkills, skillsDirectory } from '../skills/index.js';
import { MADE_LIMITS, ManageError, createMadeSkill, madeByConversation, removeMadeSkill, updateMadeSkill } from '../skills/manage.js';

/**
 * `manage_skills` (D618): one AIDA tool to list, read, make, change and
 * remove skills, on unless the Skills tab's tick turns it off
 * (`session.autoSkills`).
 *
 * **Cache-aware by shape.** A ticked skill's text is in the system prompt,
 * so ticking one rewrites the conversation's cache. This tool never ticks:
 *
 *   - `read` hands a skill's text back as a tool result, which is appended to
 *     the conversation and cached like any other message, so a model can
 *     follow a skill without the prompt changing;
 *   - `create` writes a skill that is off in every conversation until the
 *     user ticks it, so no conversation's prompt changes;
 *   - `update` and `remove` touch only skills a conversation made, and say
 *     how many conversations have one ticked, as their next message starts a
 *     new cache;
 *   - the tool's description and fields never name a skill (the D462 rule),
 *     so a skill made or removed leaves the tool list as it was.
 *
 * A change on disk never reaches the turn under way: the prompt it was sent
 * with stands.
 */

export const MANAGE_SKILLS_TOOL = 'manage_skills';

const ACTIONS = ['list', 'read', 'create', 'update', 'remove'];

/** Whether this chat's model may manage skills: on unless the Skills tab turned it off. */
export const skillsOffered = (session) => Boolean(session) && session.autoSkills !== false;

export function manageSkillsTool() {
  return {
    name: MANAGE_SKILLS_TOOL,
    description:
      'Skills are written instructions for a particular kind of job, kept on this machine and shared by every conversation. '
      + 'Call `list` when a task might have a skill, and `read` one to follow it: its text comes back here, and is yours to follow '
      + 'for the rest of this conversation. A skill the user ticked is already in your instructions. '
      + '`create` saves a new skill from what was worked out in this conversation, when the user asks for one or a workflow will '
      + 'clearly be needed again: a short `name`, a one-line `description` of when to use it, and `text` with the steps. '
      + 'A new skill is off in every conversation until the user ticks it in the Skills tab. '
      + '`update` and `remove` work only on skills a conversation made; capabilities, AIDA\'s own skills and installed ones are read-only. '
      + 'Nothing here ticks a skill on or off.',
    input_schema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ACTIONS, description: 'list, read, create, update or remove.' },
        // No `enum` of ids (D462): the list moves with every skill made, and
        // the tools are held still between resets. An unknown id is refused.
        id: { type: 'string', description: 'For read, update and remove: the skill, by its id from list.' },
        name: { type: 'string', description: `For create, or to rename in update: a short name, at most ${MADE_LIMITS.name} characters. Its id is made from it.` },
        description: { type: 'string', description: `For create and update: one line on what the skill is for and when to use it, at most ${MADE_LIMITS.description} characters.` },
        text: { type: 'string', description: `For create and update: the instructions, in Markdown, at most ${MADE_LIMITS.text.toLocaleString('en-US')} characters.` },
      },
      required: ['action'],
    },
  };
}

/** Where a skill came from, as the model reads it. */
function fromOf(skill) {
  if (skill.kind === 'capability') return 'aida';
  if (madeByConversation(skill)) return 'conversation';
  return skill.installed ? 'installed' : 'aida';
}

/** Whether a conversation sends this skill: its own tick, or with none, config or `auto`. */
function tickedIn(ctx, session, skill) {
  const own = Array.isArray(session?.pending?.skills) ? session.pending.skills : session?.skills;
  if (Array.isArray(own)) return own.includes(skill.id);
  return (ctx.config?.skills?.chat ?? []).includes(skill.id) || Boolean(skill.auto);
}

/** The conversations that tick this skill, by id: the ones whose next message changes with it. */
function chatsTicking(ctx, id) {
  const out = [];
  for (const { id: sid } of ctx.sessions?.list?.() ?? []) {
    const s = ctx.sessions.get(sid);
    if (!s) continue;
    if ((Array.isArray(s.skills) && s.skills.includes(id)) || (Array.isArray(s.pending?.skills) && s.pending.skills.includes(id))) out.push(s);
  }
  return out;
}

/**
 * One turn's runner for `manage_skills`, on the house tools' `call`.
 * Returns `{ run(name, input) }`, null for a name that is not this one.
 */
export function createSkillCalls(ctx, { sessionId, call }) {
  let made = 0;
  /** The loaded set read again in place, so every surface holding `ctx.skills` sees the change, and every panel is told. */
  const reload = () => {
    Object.assign(ctx.skills, loadSkills());
    ctx.live?.announceActivity?.('skills', 'skills');
  };
  const refused = (done, err, what) => done({ status: err instanceof ManageError ? (err.code === 'not_found' ? 'missing' : 'refused') : 'failed', detail: err.message }, `Not ${what}`);

  function list(done, session) {
    const skills = [...ctx.skills.skills.values()]
      .filter((s) => s.surfaces?.includes('chat'))
      .map((s) => ({
        id: s.id,
        name: s.name,
        description: s.description,
        from: fromOf(s),
        ticked: tickedIn(ctx, session, s),
        ...(madeByConversation(s) ? { madeIn: s.installed.made.title ?? s.installed.made.session ?? null } : {}),
        chars: s.body.length,
      }));
    return done({
      status: 'listed',
      skills,
      detail: 'Ticked skills are already in your instructions. Read any other with action "read".',
    }, `Listed skills · ${skills.length}`);
  }

  function read(done, session, input) {
    const id = typeof input?.id === 'string' ? input.id.trim() : '';
    const skill = ctx.skills.skills.get(id);
    if (!skill || !skill.surfaces?.includes('chat')) return done({ status: 'missing', detail: `No skill "${id || '(none given)'}"; call list for the ids.` }, 'Not read');
    const where = skill.bundled && skill.dir && !skill.body.includes(skill.dir)
      ? `Files for this skill are in \`${skill.dir}\`; paths below are relative to it.\n\n`
      : '';
    return done({
      status: 'read',
      id: skill.id,
      name: skill.name,
      from: fromOf(skill),
      ticked: tickedIn(ctx, session, skill),
      ...(skill.tools?.length ? { asksForTools: skill.tools } : {}),
      text: `${where}${skill.body}`,
    }, `Read skill ${skill.name} · ${skill.body.length.toLocaleString('en-US')} characters`);
  }

  function create(done, session, input) {
    if (made >= MADE_LIMITS.perTurn) {
      return done({ status: 'refused', detail: `At most ${MADE_LIMITS.perTurn} new skills in one turn.` }, 'Not made');
    }
    try {
      const out = createMadeSkill(input, { skillsDir: skillsDirectory(), skills: ctx.skills.skills, session });
      made += 1;
      reload();
      return done({
        status: 'created',
        id: out.id,
        path: `${out.dir}`,
        detail: 'Saved. It is off in every conversation until the user ticks it in the Skills tab; this conversation\'s instructions and cache are unchanged. '
          + 'Follow it here from what you wrote, or read it again with action "read".',
      }, `Made skill ${out.name} · ${out.chars.toLocaleString('en-US')} characters`);
    } catch (err) {
      reload();
      return refused(done, err, 'made');
    }
  }

  /** What a change or removal does to the conversations that tick it. */
  const cacheNote = (ticking, verb) => (ticking.length
    ? `${ticking.length === 1 ? 'One conversation ticks' : `${ticking.length} conversations tick`} it${ticking.some((s) => s.id === sessionId) ? ', this one included' : ''}: `
      + `their next message is sent with it ${verb}, which starts a new cache there.`
    : 'No conversation ticks it, so no cache changes.');

  function update(done, _session, input) {
    const id = typeof input?.id === 'string' ? input.id.trim() : '';
    try {
      const out = updateMadeSkill(id, input, { skills: ctx.skills.skills });
      const before = ctx.skills.skills.get(id);
      const promptChanged = out.textChanged || out.name !== before?.name;
      reload();
      // Only the name and text reach a prompt; the description is for lists.
      const ticking = promptChanged ? chatsTicking(ctx, id) : [];
      return done({
        status: 'updated',
        id,
        detail: promptChanged ? cacheNote(ticking, 'changed') : 'Only the description changed, which no prompt carries: no cache changes.',
      }, `Changed skill ${out.name}`);
    } catch (err) {
      reload();
      return refused(done, err, 'changed');
    }
  }

  function remove(done, _session, input) {
    const id = typeof input?.id === 'string' ? input.id.trim() : '';
    try {
      const ticking = ctx.skills.skills.get(id) ? chatsTicking(ctx, id) : [];
      const out = removeMadeSkill(id, { skills: ctx.skills.skills });
      reload();
      return done({ status: 'removed', id, detail: cacheNote(ticking, 'gone') }, `Removed skill ${out.name}`);
    } catch (err) {
      reload();
      return refused(done, err, 'removed');
    }
  }

  const actions = { list, read, create, update, remove };

  return {
    run(name, input) {
      if (name !== MANAGE_SKILLS_TOOL) return null;
      return call(MANAGE_SKILLS_TOOL, input, async (done) => {
        // Asked again at the call: the tick may have been turned off since the turn began.
        const session = ctx.sessions.get(sessionId);
        if (!skillsOffered(session)) {
          return done({ status: 'refused', detail: 'Managing skills is switched off for this conversation in its Skills tab.' }, 'Not done');
        }
        const action = typeof input?.action === 'string' ? input.action.trim() : '';
        const act = actions[action];
        if (!act) return done({ status: 'refused', detail: `\`action\` must be one of ${ACTIONS.join(', ')}.` }, 'Not done');
        return act(done, session, input);
      });
    },
  };
}
