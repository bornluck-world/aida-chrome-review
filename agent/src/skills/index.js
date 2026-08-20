import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { REPOSITORY_ROOT } from '../paths.js';
import { log } from '../logger.js';

/**
 * Skills: instructions a model is given for a particular job, and the tools it
 * may ask for while doing it.
 *
 * One folder, shared by every surface, with per-surface scoping — the same
 * shape as shell policy, where `shellMode`, `mcpShellMode` and `webShellMode`
 * are three ceilings over one mechanism because *who is asking* changes what is
 * safe. Two folders would duplicate every shared skill and then drift.
 *
 *   skills/<id>/skill.json   what it is, and where it may run
 *   skills/<id>/SKILL.md     the instructions themselves
 *
 * **A skill never ships executable code.** It may name tools that already
 * exist, and those still pass through their own approval and policy gates. A
 * skill folder that could define a handler would be a new, unreviewed execution
 * path, which is a trust decision to take deliberately and not one to arrive
 * behind a convenience feature.
 */

export const SURFACES = new Set(['chat', 'flow', 'relay']);

/**
 * How much skill text may reach one prompt.
 *
 * Not a safety limit — a legibility one. The model this is built for is 230M
 * parameters, and a long system prompt measurably degrades it. Trimming is
 * logged rather than silent, because a skill that half-arrived is worse than
 * one that plainly did not.
 */
export const SKILL_CHAR_BUDGET = 6_000;

export function skillsDirectory() {
  return process.env.AIDA_SKILLS_DIR || join(REPOSITORY_ROOT, 'skills');
}

/** JSON, not YAML frontmatter: this repo has no YAML parser and hand-rolling
 *  one is a well-known way to lose a day to quoting rules. */
function readSkill(dir, id) {
  const manifestPath = join(dir, 'skill.json');
  const bodyPath = join(dir, 'SKILL.md');

  if (!existsSync(manifestPath)) throw new Error('skill.json is missing');
  if (!existsSync(bodyPath)) throw new Error('SKILL.md is missing');

  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch (err) {
    throw new Error(`skill.json is not valid JSON: ${err.message}`);
  }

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
  const auto = manifest.auto ?? null;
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

  const body = fillPlaceholders(readFileSync(bodyPath, 'utf8').trim());
  if (!body) throw new Error('SKILL.md is empty');

  return {
    id,
    name: manifest.name ?? id,
    description: manifest.description ?? '',
    surfaces,
    tools: manifest.tools ?? [],
    // Absent means "any provider". Narrowing is what config is for; this is
    // the author saying a skill only makes sense on particular models.
    providers: manifest.providers ?? null,
    /**
     * Which shells this skill's commands are written for.
     *
     * Absent means "any", which is right for a skill whose commands are
     * shell-neutral — `browser-control` runs `node`, and `node` is `node`.
     * `machine-facts` is the other kind: it is a table of commands, and a table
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
};

export function fillPlaceholders(text) {
  let out = text;
  for (const [token, value] of Object.entries(PLACEHOLDERS)) {
    if (out.includes(token)) out = out.replaceAll(token, value());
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
export function autoApplies(auto, capability = {}) {
  if (!auto) return false;
  const checks = [];
  if (typeof auto.minContextTokens === 'number') {
    checks.push((capability.contextTokens ?? 0) >= auto.minContextTokens);
  }
  if (auto.requiresTools) checks.push(Boolean(capability.supportsTools));
  // No requirements at all would auto-enable everywhere, which is a footgun
  // rather than a feature.
  if (checks.length === 0) return false;
  return auto.match === 'any' ? checks.some(Boolean) : checks.every(Boolean);
}

/**
 * Load every skill on disk.
 *
 * A malformed skill is recorded and skipped, never thrown — the same choice
 * `createRegistry` makes for a provider that fails to construct. One bad folder
 * must not stop the agent from starting, and the reason has to reach the UI.
 */
export function loadSkills(directory = skillsDirectory()) {
  const skills = new Map();
  const broken = new Map();

  let entries = [];
  try {
    entries = readdirSync(directory);
  } catch {
    return { skills, broken }; // no skills/ directory is the normal empty case
  }

  for (const id of entries.sort()) {
    const dir = join(directory, id);
    try {
      if (!statSync(dir).isDirectory()) continue;
      skills.set(id, readSkill(dir, id));
    } catch (err) {
      broken.set(id, err.message);
      log.warn('skill_invalid', { skill: id, message: err.message });
    }
  }

  return { skills, broken };
}

/**
 * The skills that apply to one surface, provider and set of capabilities.
 *
 * A skill reaches a prompt one of two ways:
 *
 *   - **config names it** for that surface, or
 *   - it declares `auto` requirements the provider meets.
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
  const named = Array.isArray(enabled) ? enabled : [];
  const disabled = new Set(config?.skills?.disabled ?? []);

  const candidates = new Set(named);
  for (const [id, skill] of skills) {
    if (autoApplies(skill.auto, capability)) candidates.add(id);
  }

  /**
   * A session's own selection.
   *
   * `null` means "no opinion" — config and `auto` decide, which is what every
   * caller did before sessions existed. An array is an explicit choice, and it
   * behaves like every other layer here: it may *narrow* and never widen. A
   * session cannot switch on a skill this surface does not declare, and it
   * cannot revive one `disabled` has switched off.
   *
   * The empty array is therefore meaningful and must not be confused with
   * `null`: it means "none", which is exactly what unticking every box says.
   */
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
      if (named.includes(id)) {
        log.warn('skill_surface_not_declared', { skill: id, surface, declares: skill.surfaces });
      }
      continue;
    }
    if (skill.providers && provider && !skill.providers.includes(provider)) continue;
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
    const block = `## Skill: ${skill.name}\n\n${skill.body}`;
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
