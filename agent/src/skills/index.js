import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { REPOSITORY_ROOT } from '../paths.js';
import { log } from '../logger.js';

/**
 * Skills: instructions a model is given for a particular job, and the tools it
 * may ask for while doing it.
 *
 * Two shelves over one mechanism. **Capabilities** are AIDA's own, shipped in
 * `capabilities/`; **skills** are everything else, in `skills/` — the two this
 * repository ships, and any installed from GitHub, a folder or a zip
 * (`install.js`). Both load, gate and compose identically, and each is shared
 * by every surface with per-surface scoping — the same shape as shell policy,
 * where `shellMode`, `mcpShellMode` and `webShellMode` are three ceilings over
 * one mechanism because *who is asking* changes what is safe.
 *
 *   <shelf>/<id>/SKILL.md     the instructions themselves (required)
 *   <shelf>/<id>/skill.json   what it is, and where it may run (optional)
 *
 * A folder with only a `SKILL.md` — the shape skills are published in — takes
 * `name` and `description` from its frontmatter and a fixed set of defaults
 * for the rest (`bareManifest`).
 *
 * **A skill never defines a handler.** It may name tools that already exist,
 * and those still pass through their own approval and policy gates. An
 * installed skill may carry files beside its `SKILL.md` — scripts, references
 * — and the model is told where they are, but running one is a `run_shell`
 * call like any other, approved or refused by the same policy. Nothing in a
 * skill folder is executed by AIDA itself.
 */

export const SURFACES = new Set(['chat', 'flow', 'relay']);

/**
 * AIDA's own skills are named `aida-*` (D618), a prefix `manage_skills`
 * refuses, so a folder an update ships can never land on one a person or a
 * conversation made. The two shipped before then were renamed; a saved tick
 * or a config line naming the old id is read as the new one.
 */
export const SHIPPED_PREFIX = 'aida-';
export const RENAMED_SKILLS = Object.freeze({
  'machine-facts': 'aida-machine-facts',
  'machine-facts-unix': 'aida-machine-facts-unix',
});

/** A skill id as it is named now: an old shipped id becomes its new one. */
export const currentSkillId = (id) => (typeof id === 'string' && Object.hasOwn(RENAMED_SKILLS, id) ? RENAMED_SKILLS[id] : id);

/** A list of skill ids with old shipped ids renamed, duplicates dropped; anything not an array as it is. */
export function currentSkillIds(ids) {
  return Array.isArray(ids) ? [...new Set(ids.map(currentSkillId))] : ids;
}

/**
 * A backstop against an unbounded skills folder. **Not a rationing device.**
 *
 * It used to be one, at 6,000 characters, and the reasoning was sound as far as
 * it went: the model this was built for is 230M parameters and a long system
 * prompt measurably degrades it. What it could not do is decide *which* skill a
 * model loses, and it was deciding — first-fit over a list whose order comes
 * from config file order and then `readdirSync`. Measured before it changed:
 * `browser-control` was dropped for every model, the 230M one and the
 * 1,050,000-token one alike, because it sorted last. A capability nobody chose
 * to remove, removed by an arithmetic nobody chose.
 *
 * The floor moved to where it belongs: `requires` on the skill, checked against
 * what the model can actually do. A skill a model cannot use is refused with a
 * reason; a skill it can use is not trimmed to make room for one it cannot.
 * ([D162](../../../SUMMARIZE.md#d162))
 *
 * So this number is now only what stops a folder someone has filled with fifty
 * skills from producing a prompt nothing will accept. Trimming and its warning
 * stay, because if this is ever hit again it must be visible — a skill that
 * half-arrived is worse than one that plainly did not.
 */
export const SKILL_CHAR_BUDGET = 64_000;

export function skillsDirectory() {
  return process.env.AIDA_SKILLS_DIR || join(REPOSITORY_ROOT, 'skills');
}

export function capabilitiesDirectory() {
  return process.env.AIDA_CAPABILITIES_DIR || join(REPOSITORY_ROOT, 'capabilities');
}

/** The two shelves, capabilities first: on an id clash the capability wins. */
export function defaultShelves() {
  return [
    { dir: capabilitiesDirectory(), kind: 'capability' },
    { dir: skillsDirectory(), kind: 'skill' },
  ];
}

/**
 * Written into an installed skill's folder by `install.js`: where it came from
 * and when. Its presence is what makes a skill *installed* — removable, and
 * never switched on by anything but a tick.
 */
export const SOURCE_FILE = '.aida-source.json';

/** The files a skill folder is made of, as opposed to the files it carries. */
const OWN_FILES = new Set(['SKILL.md', 'skill.json', SOURCE_FILE]);

/**
 * `name` and `description` from a `SKILL.md`'s frontmatter, and the body
 * without it.
 *
 * **Not a YAML parser**, and deliberately: this repository has none, and a
 * hand-rolled one is a well-known way to lose a day to quoting rules. It reads
 * `key: value` lines, one level deep, strips one pair of matching quotes, and
 * joins indented continuation lines — which covers how published skills write
 * these two fields, including a folded `description: >`. Every other key is
 * ignored rather than misread; anything richer belongs in `skill.json`.
 *
 * The frontmatter never reaches the model: it is metadata about the skill,
 * and a model shown `name: pdf` above its instructions reads it as content.
 */
export function parseFrontmatter(text) {
  const match = String(text).match(/^\uFEFF?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
  if (!match) return { meta: {}, body: String(text) };
  const meta = {};
  let key = null;
  for (const line of match[1].split(/\r?\n/)) {
    const field = line.match(/^([A-Za-z_][\w-]*):[ \t]*(.*)$/);
    if (field) {
      key = field[1];
      const value = field[2].trim();
      // `>` and `|` (with their `-`/`+` chomping) open a block on the lines below.
      meta[key] = /^[>|][+-]?$/.test(value) ? '' : unquote(value);
      continue;
    }
    if (key && /^[ \t]+\S/.test(line)) meta[key] = `${meta[key]} ${line.trim()}`.trim();
  }
  return { meta, body: text.slice(match[0].length) };
}

function unquote(value) {
  const q = value[0];
  return (q === '"' || q === "'") && value.endsWith(q) && value.length >= 2 ? value.slice(1, -1) : value;
}

/**
 * What a `SKILL.md` with no `skill.json` beside it is taken to say.
 *
 * Chat only: `flow` and `relay` type the text into a third-party chat site,
 * and a skill that never said it could go there must not. No `auto`, so it is
 * off until ticked. Asks for the shell only when it carries files of its own,
 * because those are what it would run — a skill that is only prose asks for
 * nothing and so needs nothing of the model.
 */
function bareManifest(meta, bundled) {
  return {
    name: typeof meta.name === 'string' && meta.name ? meta.name : undefined,
    description: typeof meta.description === 'string' ? meta.description : '',
    surfaces: ['chat'],
    tools: bundled ? ['run_shell'] : [],
    ...(bundled ? { requires: { requiresTools: true } } : {}),
  };
}

function readSkill(dir, id, kind = 'skill') {
  const manifestPath = join(dir, 'skill.json');
  const bodyPath = join(dir, 'SKILL.md');

  if (!existsSync(bodyPath)) throw new Error('SKILL.md is missing');
  const { meta, body: rawBody } = parseFrontmatter(readFileSync(bodyPath, 'utf8'));
  const bundled = readdirSync(dir).some((name) => !OWN_FILES.has(name));

  let manifest;
  if (existsSync(manifestPath)) {
    try {
      manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    } catch (err) {
      throw new Error(`skill.json is not valid JSON: ${err.message}`);
    }
  } else {
    manifest = bareManifest(meta, bundled);
  }

  let source = null;
  if (existsSync(join(dir, SOURCE_FILE))) {
    try {
      source = JSON.parse(readFileSync(join(dir, SOURCE_FILE), 'utf8'));
    } catch {
      source = {};
    }
  }
  const installed = source !== null;

  const surfaces = manifest.surfaces;
  // No default. Silence must not grant a surface — least of all `flow`, where
  // the text would be typed into a third-party chat site and disclosed to it.
  if (!Array.isArray(surfaces) || surfaces.length === 0) {
    throw new Error('surfaces must be a non-empty array, e.g. ["chat"]');
  }
  const unknown = surfaces.filter((s) => !SURFACES.has(s));
  if (unknown.length) {
    throw new Error(`unknown surfaces: ${unknown.join(', ')} (known: ${[...SURFACES].join(', ')})`);
  }
  if (manifest.tools !== undefined && !Array.isArray(manifest.tools)) {
    throw new Error('tools must be an array of tool names');
  }
  if (manifest.providers !== undefined && !Array.isArray(manifest.providers)) {
    throw new Error('providers must be an array of provider names');
  }
  if (manifest.shells !== undefined && !Array.isArray(manifest.shells)) {
    throw new Error('shells must be an array of shell ids');
  }
  // An installed skill is off until ticked, whatever its own `skill.json`
  // says: `auto` is the one route by which a skill reaches a model without
  // anybody naming it, and a folder from the internet does not get to take it.
  const auto = installed ? null : (manifest.auto ?? null);
  if (auto !== null) {
    if (typeof auto !== 'object' || Array.isArray(auto)) {
      throw new Error('auto must be an object, e.g. { "requiresTools": true }');
    }
    if (auto.match !== undefined && auto.match !== 'any' && auto.match !== 'all') {
      throw new Error('auto.match must be "any" or "all"');
    }
    if (auto.minContextTokens !== undefined && typeof auto.minContextTokens !== 'number') {
      throw new Error('auto.minContextTokens must be a number');
    }
  }
  const requires = manifest.requires ?? null;
  if (requires !== null) {
    if (typeof requires !== 'object' || Array.isArray(requires)) {
      throw new Error('requires must be an object, e.g. { "minContextTokens": 200000 }');
    }
    if (requires.minContextTokens !== undefined && typeof requires.minContextTokens !== 'number') {
      throw new Error('requires.minContextTokens must be a number');
    }
    // No `match` here, deliberately. A requirement is a conjunction by
    // definition, and `match: "any"` on a requirement would mean "meet either
    // of my two requirements", which is not a thing anybody means. It is also
    // the exact mistake `browser-control` shipped with on `auto`.
    if (requires.match !== undefined) {
      throw new Error('requires has no match: every requirement must be met');
    }
  }

  const body = fillPlaceholders(rawBody.trim(), { skillDir: dir });
  if (!body) throw new Error('SKILL.md is empty');

  return {
    id,
    // Which shelf: AIDA's own, or anything else. Only where it is listed.
    kind,
    // Where it came from, for one that was installed; `null` for one shipped.
    installed: installed ? { ...source } : null,
    // Its folder, and whether it carries files of its own the model may need.
    dir,
    bundled,
    name: manifest.name ?? meta.name ?? id,
    description: manifest.description ?? meta.description ?? '',
    surfaces,
    tools: manifest.tools ?? [],
    // Absent means "any provider". Narrowing is what config is for; this is
    // the author saying a skill only makes sense on particular models.
    providers: manifest.providers ?? null,
    /**
     * What a model must be able to do for this skill to work at all.
     *
     * The same fields as `auto` and a different question. `auto` is "turn me on
     * without being asked"; `requires` is "I cannot work below this", and the
     * difference matters because **a config-named skill never consults `auto`
     * at all** — `candidates` is seeded from `config.skills.<surface>` and
     * `autoApplies` only ever *adds* to it. So a floor expressed as `auto` is
     * not a floor; it is a suggestion that anyone naming the skill in config
     * silently overrides.
     *
     * Binding either way, and checked beside `shells` and `providers`, which
     * are the same kind of statement: facts about where a skill can land.
     *
     * This is what replaced rationing by character count. A skill a model
     * cannot use is now *refused* rather than trimmed, so it is absent for a
     * stated reason instead of absent because it sorted late
     * ([D162](../../../SUMMARIZE.md#d162)).
     */
    requires: manifest.requires ?? null,
    /**
     * Which shells this skill's commands are written for.
     *
     * Absent means "any", which is right for a skill whose commands are
     * shell-neutral — `browser-control` runs `node`, and `node` is `node`.
     * `aida-machine-facts` is the other kind: it is a table of commands, and a table
     * of PowerShell commands handed to bash is a model confidently running
     * things that do not exist.
     *
     * The same shape as `providers` and `surfaces` on purpose. A skill narrows
     * itself by facts about where it will land, and the machine's shells are
     * one of those facts — measured at startup like everything else here.
     */
    shells: manifest.shells ?? null,
    // Absent means "only when config names it" — the original behaviour.
    auto,
    body,
  };
}

/**
 * The handful of facts a skill cannot know when it is written.
 *
 * `browser-control` had `C:\\Development\\aida-chrome\\cdp\\cdp.mjs` written into
 * it six times — correct on the machine it was written on and wrong on every
 * other, including this one. That is not a bash problem as such; it is the same
 * class of assumption, and adding a second platform is what made it visible.
 *
 * Deliberately **one token and no expression language**. A skill is prose a
 * model reads, and the moment this grows conditionals it becomes a template
 * language nobody asked for, with its own syntax errors landing inside somebody
 * else's system prompt. An unknown token is left exactly as it is rather than
 * blanked, so a typo shows up in the Overview pane as itself instead of as a
 * hole where a path should be.
 *
 * No separator token either, and that is a decision rather than an omission:
 * these paths are arguments to `node`, which takes forward slashes on Windows
 * as readily as on anything else. A skill writes `{{AIDA_ROOT}}/cdp/cdp.mjs`
 * and it is correct on both. The trailing separator is trimmed here so the
 * skill can put one in and read as a path rather than as a concatenation.
 */
const PLACEHOLDERS = {
  '{{AIDA_ROOT}}': () => REPOSITORY_ROOT.replace(/[\\/]+$/, ''),
  // The skill's own folder, for one that carries scripts or references. Only
  // filled when the caller says which folder that is; otherwise left as itself.
  '{{SKILL_DIR}}': ({ skillDir }) => (skillDir ? skillDir.replace(/[\\/]+$/, '') : null),
};

export function fillPlaceholders(text, context = {}) {
  let out = text;
  for (const [token, value] of Object.entries(PLACEHOLDERS)) {
    if (!out.includes(token)) continue;
    const filled = value(context);
    if (filled !== null) out = out.replaceAll(token, filled);
  }
  return out;
}

/**
 * Does this provider meet a skill's `auto` requirements?
 *
 * `match: "any"` qualifies on a single requirement; the default `"all"` is the
 * stricter reading, because auto-enabling is the thing that happens without
 * anyone asking and the quiet default should be the narrow one.
 *
 * A requirement the provider cannot answer for — a null context window, say —
 * counts as unmet rather than met. Unknown is not a pass.
 */
/**
 * The one place a capability clause is read, used for both questions.
 *
 * `auto` and `requires` ask different things of the same fields, so they share
 * the parsing and differ only in what an empty list and a failed check mean.
 * Two copies of this would drift, and the field that drifted would be the one
 * nobody tested.
 */
function capabilityChecks(clause, capability) {
  const checks = [];
  if (typeof clause.minContextTokens === 'number') {
    checks.push((capability.contextTokens ?? 0) >= clause.minContextTokens);
  }
  if (clause.requiresTools) checks.push(Boolean(capability.supportsTools));
  return checks;
}

export function autoApplies(auto, capability = {}) {
  if (!auto) return false;
  const checks = capabilityChecks(auto, capability);
  // No requirements at all would auto-enable everywhere, which is a footgun
  // rather than a feature.
  if (checks.length === 0) return false;
  return auto.match === 'any' ? checks.some(Boolean) : checks.every(Boolean);
}

/**
 * Can this model use the skill at all?
 *
 * Absent means yes — most skills have no floor, and one that does is making a
 * claim about itself rather than about the model.
 *
 * **Always a conjunction**, and unlike `autoApplies` an empty clause passes:
 * `requires: {}` is a skill that has stated no requirement, which is the same
 * as not stating one. `auto` has to treat that as "no" because auto-enabling
 * on nothing means auto-enabling everywhere.
 *
 * **Unknown is not a pass**, the [D73](../../../SUMMARIZE.md#d73) rule: a
 * capability the provider cannot answer for reads as 0 and fails a floor. A
 * skill written for a large model must not reach a model whose window is
 * simply unknown.
 */
export function meetsRequirements(requires, capability = {}) {
  if (!requires) return true;
  return capabilityChecks(requires, capability).every(Boolean);
}

/**
 * Load every skill on disk.
 *
 * A malformed skill is recorded and skipped, never thrown — the same choice
 * `createRegistry` makes for a provider that fails to construct. One bad folder
 * must not stop the agent from starting, and the reason has to reach the UI.
 */
export function loadSkills(shelves = defaultShelves()) {
  const skills = new Map();
  const broken = new Map();
  // A bare path is one shelf of skills — how every caller before capabilities
  // asked, and still the shape a test with one scratch folder wants.
  const list = typeof shelves === 'string' ? [{ dir: shelves, kind: 'skill' }] : shelves;

  for (const { dir: directory, kind } of list) {
    let entries = [];
    try {
      entries = readdirSync(directory);
    } catch {
      continue; // a missing shelf is the normal empty case
    }

    for (const id of entries.sort()) {
      const dir = join(directory, id);
      try {
        if (id.startsWith('.') || !statSync(dir).isDirectory()) continue;
        // First shelf wins, and capabilities are first: a skill cannot stand
        // in for one of AIDA's own by taking its name.
        if (skills.has(id)) throw new Error(`"${id}" is already a ${skills.get(id).kind}; rename this folder`);
        skills.set(id, readSkill(dir, id, kind));
      } catch (err) {
        broken.set(id, err.message);
        log.warn('skill_invalid', { skill: id, message: err.message });
      }
    }
  }

  return { skills, broken };
}

/**
 * The skills that apply to one surface, provider and set of capabilities.
 *
 * A skill reaches a prompt one of three ways:
 *
 *   - **config names it** for that surface,
 *   - it declares `auto` requirements the provider meets, or
 *   - **a conversation ticks it**.
 *
 * The third is the only way an off-by-default skill is ever used. A skill
 * with no `auto` block and no config entry exists precisely so that nothing
 * turns it on without somebody asking — `traffic-capture` puts a certificate
 * authority in the user's trust store — and a tick in one conversation is that
 * asking, scoped to where it was asked. Before this a session could only
 * narrow, so ticking one did nothing at all while the panel drew it as on.
 *
 * The surface gate binds either way: a skill enabled — by config or by `auto` —
 * for a surface it does not declare stays off. Same rule as `webShellMode`,
 * which may make a run stricter and never more permissive.
 *
 * `config.skills.disabled` is the off switch for the auto path, and it wins
 * over everything. Auto-enabling is the one route by which a skill reaches a
 * model without anyone naming it, so there has to be a way to say no that does
 * not involve editing the skill.
 */
export function skillsFor({ skills, config, surface, provider, capability, shells = null, selected = null }) {
  const enabled = config?.skills?.[surface];
  // Old shipped ids read as their new names (D618), in config and in a tick.
  const named = Array.isArray(enabled) ? currentSkillIds(enabled) : [];
  const disabled = new Set(currentSkillIds(config?.skills?.disabled ?? []));
  selected = currentSkillIds(selected);

  const candidates = new Set(named);
  for (const [id, skill] of skills) {
    if (autoApplies(skill.auto, capability)) candidates.add(id);
  }
  // A ticked skill is a candidate in its own right. Every gate below still
  // binds — the surface, `disabled`, the provider pin, the requirements floor,
  // the shell — so a tick is consent to a skill, never a way past what makes
  // one safe to send.
  if (Array.isArray(selected)) for (const id of selected) candidates.add(id);

  /**
   * A session's own selection.
   *
   * `null` means "no opinion" — config and `auto` decide, which is what every
   * caller did before sessions existed. An array is an explicit choice: what is
   * in it is what the conversation uses, including an off-by-default skill
   * ticked on purpose. It still cannot switch on a skill this surface does not
   * declare, and it cannot revive one `disabled` has switched off.
   *
   * The empty array is therefore meaningful and must not be confused with
   * `null`: it means "none", which is exactly what unticking every box says.
   */
  const askedFor = (id) => named.includes(id) || (Array.isArray(selected) && selected.includes(id));
  const chosen = [];
  for (const id of candidates) {
    if (disabled.has(id)) continue;
    if (Array.isArray(selected) && !selected.includes(id)) continue;
    const skill = skills.get(id);
    if (!skill) {
      log.warn('skill_enabled_but_missing', { skill: id, surface });
      continue;
    }
    if (!skill.surfaces.includes(surface)) {
      // Only worth a warning when someone asked for it by name. An auto skill
      // declining a surface it never claimed is the mechanism working.
      if (askedFor(id)) {
        log.warn('skill_surface_not_declared', { skill: id, surface, declares: skill.surfaces });
      }
      continue;
    }
    if (skill.providers && provider && !skill.providers.includes(provider)) continue;
    // Binding however the skill was enabled, which is the whole point of it
    // being here rather than in `auto`: a config-named skill never reaches
    // `autoApplies` at all. Logged when someone asked for it by name, silent
    // when `auto` offered it — the same rule the surface check above follows,
    // because an auto skill declining a model it cannot work on is the
    // mechanism working, and a named one declining is a thing worth knowing.
    if (!meetsRequirements(skill.requires, capability)) {
      if (askedFor(id)) {
        log.warn('skill_requirements_not_met', { skill: id, requires: skill.requires, capability });
      }
      continue;
    }
    // A skill written for a shell this machine does not have is left out
    // silently, the same as a provider mismatch. Unknown is not a pass: with no
    // shell list to check against, a shell-specific skill stays out rather than
    // being sent on the chance it fits — the [D73](../../../SUMMARIZE.md#d73)
    // rule, and the safe direction when the cost of being wrong is a model
    // running commands from the wrong language.
    if (skill.shells && !skill.shells.some((id) => shells?.includes(id))) continue;
    chosen.push(skill);
  }
  return chosen;
}

/**
 * Fold the chosen skills into one block of instructions.
 *
 * Returns `{ text, tools, trimmed }`. `tools` is what the skills *ask* for; the
 * caller intersects that with what is actually permitted. A skill can request a
 * tool and can never grant one.
 */
export function composeSkills(chosen, { budget = SKILL_CHAR_BUDGET } = {}) {
  const parts = [];
  const tools = new Set();
  let used = 0;
  let trimmed = [];

  for (const skill of chosen) {
    // A skill that carries files is told where they are, unless its text
    // already says so through `{{SKILL_DIR}}`: published skills name their
    // scripts by relative path, and relative to the conversation's working
    // directory those paths are wrong.
    const where = skill.bundled && skill.dir && !skill.body.includes(skill.dir)
      ? `Files for this skill are in \`${skill.dir}\`; paths below are relative to it.\n\n`
      : '';
    const block = `## Skill: ${skill.name}\n\n${where}${skill.body}`;
    if (used + block.length > budget) {
      trimmed.push(skill.id);
      continue;
    }
    parts.push(block);
    used += block.length;
    for (const tool of skill.tools) tools.add(tool);
  }

  if (trimmed.length) {
    log.warn('skills_over_budget', { budget, skipped: trimmed });
  }

  return { text: parts.join('\n\n'), tools: [...tools], trimmed };
}
