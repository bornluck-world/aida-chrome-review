import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { SHIPPED_PREFIX, SOURCE_FILE, parseFrontmatter } from './index.js';
import { skillId } from './install.js';

/**
 * Skills a conversation makes with `manage_skills` (D618), on disk.
 *
 * Each is a folder in `skills/` holding a `SKILL.md` (name and description as
 * frontmatter, then the instructions) and the same `SOURCE_FILE` an installed
 * skill has, saying which conversation made it. That file is what makes it
 * *installed* to the loader: off until ticked, never `auto`, and removable.
 * `made` in it is what lets a conversation change or remove it again; a
 * capability, a shipped skill or one installed from elsewhere has none, and is
 * read-only to a model.
 *
 * Only prose: no `skill.json` and no files beside it, so the loader gives it
 * the bare defaults, Chat only and asking for no tool.
 */

export const MADE_LIMITS = {
  name: 64,
  description: 300,
  text: 20_000,
  /** How many skills one turn may make. */
  perTurn: 5,
};

export class ManageError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** Whether a conversation made this skill, so a model may change or remove it. */
export const madeByConversation = (skill) => Boolean(skill?.installed?.made);

/**
 * One frontmatter value, as `parseFrontmatter` reads it back: one line, in
 * double quotes, which it strips as one pair. A `"` inside becomes `'`, so the
 * file stays plain YAML for any other tool that reads it.
 */
const frontValue = (text) => `"${String(text).replace(/\s+/g, ' ').trim().replaceAll('"', "'")}"`;

function skillFile({ name, description, text }) {
  return `---\nname: ${frontValue(name)}\ndescription: ${frontValue(description)}\n---\n\n${text.trim()}\n`;
}

const clean = (value) => (typeof value === 'string' ? value.trim() : '');

/** A field checked against its limit; `required` refuses an empty one. */
function field(input, key, { required }) {
  const value = clean(input?.[key]);
  if (!value) {
    if (required) throw new ManageError('invalid', `\`${key}\` is empty.`);
    return null;
  }
  const max = MADE_LIMITS[key];
  if (value.length > max) throw new ManageError('invalid', `\`${key}\` is ${value.length.toLocaleString('en-US')} characters; at most ${max.toLocaleString('en-US')}.`);
  return value;
}

/**
 * Make a skill. Its id, and folder, come from its name: lower case, `a-z0-9`,
 * `-` and `_`. Refused when that id is taken by anything on either shelf or on
 * disk, or starts with `aida-`, which is kept for AIDA's own.
 */
export function createMadeSkill(input, { skillsDir, skills = new Map(), session = null, now = new Date() }) {
  const name = field(input, 'name', { required: true });
  const description = field(input, 'description', { required: true });
  const text = field(input, 'text', { required: true });
  const id = skillId(name);
  if (!id) throw new ManageError('invalid', `"${name}" has no letters or digits to name a folder by.`);
  if (id.startsWith(SHIPPED_PREFIX)) {
    throw new ManageError('invalid', `Names starting with "${SHIPPED_PREFIX}" are kept for AIDA's own skills; choose another name.`);
  }
  const existing = skills.get(id);
  if (existing) {
    throw new ManageError('exists', existing.kind === 'capability'
      ? `"${id}" is one of AIDA's capabilities; choose another name.`
      : `A skill "${id}" is already there; choose another name, or update it if this conversation made it.`);
  }
  const dir = join(skillsDir, id);
  if (existsSync(dir)) throw new ManageError('exists', `The folder for "${id}" is already there; choose another name.`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'SKILL.md'), skillFile({ name, description, text }));
  writeFileSync(join(dir, SOURCE_FILE), `${JSON.stringify({
    made: { session: session?.id ?? null, title: session?.title ?? null },
    madeAt: now.toISOString(),
  }, null, 2)}\n`);
  return { id, dir, name, description, chars: text.length };
}

function ownSkill(id, skills) {
  const skill = skills.get(id);
  if (!skill) throw new ManageError('not_found', `No skill "${id || '(none given)'}".`);
  if (!madeByConversation(skill)) {
    const what = skill.kind === 'capability'
      ? 'one of AIDA\'s capabilities'
      : (skill.installed ? 'installed by the user' : 'shipped with AIDA');
    throw new ManageError('read_only', `"${id}" is ${what}: only a skill made in a conversation can be changed or removed here.`);
  }
  return skill;
}

/** Rewrite a skill a conversation made. Only what is passed changes; its id stays. */
export function updateMadeSkill(id, input, { skills = new Map(), now = new Date() }) {
  const skill = ownSkill(id, skills);
  // The text as written, not as loaded: a `{{AIDA_ROOT}}` in it stays itself.
  let written = skill.body;
  try { written = parseFrontmatter(readFileSync(join(skill.dir, 'SKILL.md'), 'utf8')).body.trim(); } catch { /* the loaded text, then */ }
  const name = field(input, 'name', { required: false }) ?? skill.name;
  const description = field(input, 'description', { required: false }) ?? skill.description;
  const text = field(input, 'text', { required: false }) ?? written;
  if (name === skill.name && description === skill.description && text === written) {
    throw new ManageError('invalid', 'Nothing to change: pass a new `name`, `description` or `text`.');
  }
  writeFileSync(join(skill.dir, 'SKILL.md'), skillFile({ name, description, text }));
  const sourcePath = join(skill.dir, SOURCE_FILE);
  let source = {};
  try { source = JSON.parse(readFileSync(sourcePath, 'utf8')); } catch { source = { made: skill.installed.made }; }
  writeFileSync(sourcePath, `${JSON.stringify({ ...source, updatedAt: now.toISOString() }, null, 2)}\n`);
  return { id, name, description, chars: text.length, textChanged: text !== written };
}

/** Remove a skill a conversation made. */
export function removeMadeSkill(id, { skills = new Map() }) {
  const skill = ownSkill(id, skills);
  rmSync(skill.dir, { recursive: true, force: true });
  return { id, name: skill.name };
}
