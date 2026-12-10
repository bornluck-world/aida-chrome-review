import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readdirSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadSkills, skillsFor, composeSkills, defaultShelves, fillPlaceholders, SKILL_CHAR_BUDGET } from '../src/skills/index.js';

/**
 * Skills are instructions plus a request for tools, scoped per surface.
 *
 * The rules worth defending here are the ones that fail quietly if broken: a
 * skill reaching a surface it never declared, a malformed folder taking the
 * agent down with it, and a skill appearing to grant itself a tool.
 */

function withSkills(folders, fn) {
  const dir = mkdtempSync(join(tmpdir(), 'aida-skills-'));
  try {
    for (const [id, files] of Object.entries(folders)) {
      mkdirSync(join(dir, id), { recursive: true });
      for (const [file, content] of Object.entries(files)) {
        writeFileSync(join(dir, id, file), content);
      }
    }
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const manifest = (extra = {}) => JSON.stringify({ surfaces: ['chat'], ...extra });

test('a skill is its manifest plus its instructions', () => {
  withSkills({
    tidy: { 'skill.json': manifest({ name: 'Tidy', tools: ['run_powershell'] }), 'SKILL.md': 'Be tidy.' },
  }, (dir) => {
    const { skills, broken } = loadSkills(dir);
    assert.equal(broken.size, 0);
    const skill = skills.get('tidy');
    assert.equal(skill.name, 'Tidy');
    assert.equal(skill.body, 'Be tidy.');
    assert.deepEqual(skill.tools, ['run_powershell']);
    assert.equal(skill.providers, null, 'absent providers means any');
  });
});

test('a malformed skill is skipped, not fatal', () => {
  // One bad folder must not stop the agent from serving everything else — the
  // same choice the provider registry makes for a provider that will not build.
  withSkills({
    good: { 'skill.json': manifest(), 'SKILL.md': 'Fine.' },
    'bad-json': { 'skill.json': '{ not json', 'SKILL.md': 'x' },
    'no-body': { 'skill.json': manifest() },
    'no-surfaces': { 'skill.json': JSON.stringify({ name: 'x' }), 'SKILL.md': 'x' },
    'unknown-surface': { 'skill.json': JSON.stringify({ surfaces: ['telepathy'] }), 'SKILL.md': 'x' },
    'empty-body': { 'skill.json': manifest(), 'SKILL.md': '   ' },
  }, (dir) => {
    const { skills, broken } = loadSkills(dir);
    assert.deepEqual([...skills.keys()], ['good']);
    assert.deepEqual(
      [...broken.keys()].sort(),
      ['bad-json', 'empty-body', 'no-body', 'no-surfaces', 'unknown-surface'],
    );
    assert.match(broken.get('no-surfaces'), /surfaces must be a non-empty array/);
  });
});

test('a missing skills directory is empty, not an error', () => {
  const { skills, broken } = loadSkills(join(tmpdir(), 'aida-no-such-skills-dir'));
  assert.equal(skills.size, 0);
  assert.equal(broken.size, 0);
});

test('config enables a skill; the skill decides where it may run', () => {
  withSkills({
    chatty: { 'skill.json': JSON.stringify({ surfaces: ['chat'] }), 'SKILL.md': 'chat only' },
    flowy: { 'skill.json': JSON.stringify({ surfaces: ['flow'] }), 'SKILL.md': 'flow only' },
  }, (dir) => {
    const { skills } = loadSkills(dir);

    // Enabled for chat, and only the one that declares chat arrives.
    const config = { skills: { chat: ['chatty', 'flowy'] } };
    const chosen = skillsFor({ skills, config, surface: 'chat' });
    assert.deepEqual(chosen.map((s) => s.id), ['chatty'],
      'config cannot widen a skill past the surfaces it declares');

    // And nothing is enabled by merely existing.
    assert.deepEqual(skillsFor({ skills, config: {}, surface: 'chat' }), []);
    assert.deepEqual(skillsFor({ skills, config: { skills: { chat: [] } }, surface: 'chat' }), []);
  });
});

test('a skill can be pinned to particular providers', () => {
  withSkills({
    tiny: {
      'skill.json': JSON.stringify({ surfaces: ['chat'], providers: ['lfm2.5-230m'] }),
      'SKILL.md': 'for the small one',
    },
  }, (dir) => {
    const { skills } = loadSkills(dir);
    const config = { skills: { chat: ['tiny'] } };
    assert.equal(skillsFor({ skills, config, surface: 'chat', provider: 'lfm2.5-230m' }).length, 1);
    assert.equal(skillsFor({ skills, config, surface: 'chat', provider: 'minicpm5-1b' }).length, 0);
  });
});

test('an enabled skill that is not on disk is skipped rather than crashing', () => {
  withSkills({}, (dir) => {
    const { skills } = loadSkills(dir);
    assert.deepEqual(skillsFor({ skills, config: { skills: { chat: ['ghost'] } }, surface: 'chat' }), []);
  });
});

test('composing collects the text and the tools asked for', () => {
  const chosen = [
    { id: 'a', name: 'A', body: 'first', tools: ['run_powershell'] },
    { id: 'b', name: 'B', body: 'second', tools: ['run_powershell', 'other'] },
  ];
  const { text, tools, trimmed } = composeSkills(chosen);
  assert.match(text, /## Skill: A/);
  assert.match(text, /second/);
  assert.deepEqual(tools.sort(), ['other', 'run_powershell'], 'union, deduplicated');
  assert.deepEqual(trimmed, []);
});

test('the prompt budget drops whole skills rather than half of one', () => {
  // A 230M model degrades with a long prompt, so there is a cap. Half a skill
  // is worse than no skill: the instructions would end mid-sentence.
  const chosen = [
    { id: 'small', name: 'S', body: 'x'.repeat(100), tools: [] },
    { id: 'huge', name: 'H', body: 'y'.repeat(SKILL_CHAR_BUDGET), tools: ['run_powershell'] },
  ];
  const { text, tools, trimmed } = composeSkills(chosen);
  assert.match(text, /x{100}/);
  assert.doesNotMatch(text, /y{50}/, 'the oversized skill is absent entirely');
  assert.deepEqual(trimmed, ['huge']);
  assert.deepEqual(tools, [], 'a skill that did not fit does not get its tools either');
});

/* ---------- auto-enable by capability ---------- */

test('a skill can enable itself for any provider that meets its requirements', () => {
  withSkills({
    big: {
      'skill.json': manifest({ auto: { match: 'any', minContextTokens: 1_000_000, requiresTools: true } }),
      'SKILL.md': 'Drive the browser.',
    },
  }, (dir) => {
    const { skills } = loadSkills(dir);
    // Nothing named in config at all — this is the whole point of `auto`.
    const config = { skills: {} };

    const roomy = skillsFor({ skills, config, surface: 'chat', capability: { contextTokens: 1_050_000, supportsTools: false } });
    assert.deepEqual(roomy.map((s) => s.id), ['big'], 'the context half qualifies on its own');

    const toolish = skillsFor({ skills, config, surface: 'chat', capability: { contextTokens: 4_096, supportsTools: true } });
    assert.deepEqual(toolish.map((s) => s.id), ['big'], 'so does the tools half');

    const neither = skillsFor({ skills, config, surface: 'chat', capability: { contextTokens: 131_072, supportsTools: false } });
    assert.deepEqual(neither, [], 'and a provider meeting neither is left alone');
  });
});

test('"all" is the default, so a quiet manifest gets the strict reading', () => {
  withSkills({
    strict: {
      'skill.json': manifest({ auto: { minContextTokens: 1_000_000, requiresTools: true } }),
      'SKILL.md': 'Careful.',
    },
  }, (dir) => {
    const { skills } = loadSkills(dir);
    const config = { skills: {} };
    const half = skillsFor({ skills, config, surface: 'chat', capability: { contextTokens: 1_050_000, supportsTools: false } });
    assert.deepEqual(half, [], 'one requirement out of two is not enough');
    const both = skillsFor({ skills, config, surface: 'chat', capability: { contextTokens: 1_050_000, supportsTools: true } });
    assert.deepEqual(both.map((s) => s.id), ['strict']);
  });
});

test('an unknown capability is not a pass', () => {
  // A provider that publishes no context window must not clear a context gate
  // by virtue of the field being absent.
  withSkills({
    big: { 'skill.json': manifest({ auto: { minContextTokens: 1_000_000 } }), 'SKILL.md': 'Big.' },
  }, (dir) => {
    const { skills } = loadSkills(dir);
    const chosen = skillsFor({
      skills,
      config: { skills: {} },
      surface: 'chat',
      capability: { contextTokens: null, supportsTools: true },
    });
    assert.deepEqual(chosen, []);
  });
});

test('auto still cannot reach a surface the skill does not declare', () => {
  withSkills({
    chatonly: {
      'skill.json': manifest({ surfaces: ['chat'], auto: { requiresTools: true } }),
      'SKILL.md': 'Chat only.',
    },
  }, (dir) => {
    const { skills } = loadSkills(dir);
    const capability = { contextTokens: 1_050_000, supportsTools: true };
    assert.deepEqual(skillsFor({ skills, config: { skills: {} }, surface: 'flow', capability }), []);
    assert.equal(skillsFor({ skills, config: { skills: {} }, surface: 'chat', capability }).length, 1);
  });
});

test('disabled wins over both routes', () => {
  // Auto-enabling is the one way a skill reaches a model without being named,
  // so saying no must not require editing the skill.
  withSkills({
    pushy: {
      'skill.json': manifest({ auto: { requiresTools: true } }),
      'SKILL.md': 'Everywhere.',
    },
  }, (dir) => {
    const { skills } = loadSkills(dir);
    const capability = { contextTokens: 1_050_000, supportsTools: true };
    const off = skillsFor({
      skills,
      config: { skills: { chat: ['pushy'], disabled: ['pushy'] } },
      surface: 'chat',
      capability,
    });
    assert.deepEqual(off, [], 'named in config and still refused');
  });
});

test('an auto block with no requirements enables nothing', () => {
  // Otherwise an empty object is a skill that turns itself on everywhere.
  withSkills({
    empty: { 'skill.json': manifest({ auto: {} }), 'SKILL.md': 'Hello.' },
  }, (dir) => {
    const { skills } = loadSkills(dir);
    const chosen = skillsFor({
      skills,
      config: { skills: {} },
      surface: 'chat',
      capability: { contextTokens: 1_050_000, supportsTools: true },
    });
    assert.deepEqual(chosen, []);
  });
});

test('a malformed auto block is skipped, not fatal', () => {
  withSkills({
    bad: { 'skill.json': manifest({ auto: { match: 'sometimes' } }), 'SKILL.md': 'Hm.' },
    good: { 'skill.json': manifest({}), 'SKILL.md': 'Fine.' },
  }, (dir) => {
    const { skills, broken } = loadSkills(dir);
    assert.match(broken.get('bad'), /auto\.match/);
    assert.ok(skills.has('good'), 'one bad folder does not stop the rest');
  });
});

test('the shipped browser-control skill reaches every model that can call tools, and no other', async () => {
  // The real folder, not a fixture: this is the one that reaches a model
  // without anyone naming it, so its manifest is worth pinning.
  const { skills, broken } = loadSkills();
  assert.equal(broken.size, 0, 'every shipped skill parses');
  const skill = skills.get('browser-control');
  assert.ok(skill, 'browser-control is on disk');
  assert.deepEqual(skill.surfaces, ['chat'], 'chat only — never typed into a third-party site');
  assert.deepEqual(skill.tools, ['run_shell']);

  // `all`, not `any`. It shipped as `any`, which OR'd its clauses and made one
  // of them inert ([D162](../../SUMMARIZE.md#d162)). With one clause left the
  // two read the same, which is exactly when a later second clause would
  // quietly inherit the wrong one.
  assert.equal(skill.auto.match, 'all');
  assert.equal(skill.requires.requiresTools, true);
  // No window floor, by decision (D263): it kept the skill from every local
  // model and from any added endpoint that states no window, and the skill is
  // ~4k tokens — a floor of 200k was measuring something other than fit.
  assert.equal(skill.requires.minContextTokens, undefined);
  assert.equal(skill.auto.minContextTokens, undefined);

  const pick = (capability) => skillsFor({
    skills,
    config: { skills: {} },
    surface: 'chat',
    provider: 'openrouter',
    capability,
  }).map((s) => s.id);

  assert.ok(pick({ contextTokens: 1_050_000, supportsTools: true }).includes('browser-control'));
  assert.ok(pick({ contextTokens: 32_768, supportsTools: true }).includes('browser-control'), 'a local window');
  // An added endpoint that never said how big its window is. Unknown still
  // fails a floor (D73) — there is simply no floor left for it to fail.
  assert.ok(pick({ contextTokens: null, supportsTools: true }).includes('browser-control'), 'an unknown window');
  // The one shape it must still not reach, and the one the old `any` let
  // through: a model with no way to call the tool the whole skill is about.
  assert.ok(!pick({ contextTokens: 1_050_000, supportsTools: false }).includes('browser-control'));
});

test('aida-machine-facts is off until ticked, for every model, and a tick reaches any model that can call tools', () => {
  // D263 auto-enabled it for any model with tools, and the shipped config also
  // named both variants under `skills.chat` — either one alone put it in every
  // conversation's prompt. Off by decision (D264): nothing turns it on but a
  // tick in a conversation, or somebody naming it in their own config.
  const { skills } = loadSkills();
  for (const id of ['aida-machine-facts', 'aida-machine-facts-unix']) {
    assert.equal(skills.get(id).auto, null, `${id} has no auto block`);
    assert.equal(skills.get(id).providers, null, `${id} names no provider`);
    assert.equal(skills.get(id).requires.requiresTools, true);
  }
  const shipped = JSON.parse(readFileSync(fileURLToPath(new URL('../../config.json', import.meta.url)), 'utf8'));
  for (const id of ['aida-machine-facts', 'aida-machine-facts-unix']) {
    assert.ok(!(shipped.skills?.chat ?? []).includes(id), `the shipped config does not name ${id}`);
  }

  const pick = (provider, capability, shells, selected = null) => skillsFor({
    skills, config: { skills: {} }, surface: 'chat', provider, capability, shells, selected,
  }).map((s) => s.id);

  // Nobody asked: neither variant, however capable the model.
  const quiet = pick('openrouter', { contextTokens: 1_050_000, supportsTools: true }, ['powershell', 'bash']);
  assert.ok(!quiet.includes('aida-machine-facts') && !quiet.includes('aida-machine-facts-unix'));
  assert.ok(!pick('lfm2.5-230m', { contextTokens: 32_768, supportsTools: true }, ['bash']).includes('aida-machine-facts-unix'));

  // Ticked: any provider with tools, the shell still choosing the variant.
  const both = ['aida-machine-facts', 'aida-machine-facts-unix'];
  assert.deepEqual(pick('openrouter', { supportsTools: true }, ['powershell'], both), ['aida-machine-facts']);
  assert.deepEqual(pick('qwen', { contextTokens: 32_768, supportsTools: true }, ['bash'], both), ['aida-machine-facts-unix']);
  // And a tick is still not a way past the floor: no tools, neither.
  assert.deepEqual(pick('openrouter', { supportsTools: false }, ['powershell', 'bash'], both), []);
});

test('a skill a model cannot use is refused, not trimmed', () => {
  // The change P3 settled. It used to be decided by character count and
  // first-fit over a list ordered by config file order and then readdir, which
  // dropped `browser-control` for *every* model — the 230M one and the
  // 1,050,000-token one alike — because it sorted last. Nothing was wrong with
  // the model; the skill just lost a race nobody entered it in.
  const { skills } = loadSkills();
  const config = { skills: { chat: ['aida-machine-facts', 'aida-machine-facts-unix'] } };
  const run = (capability) => {
    const chosen = skillsFor({ skills, config, surface: 'chat', capability, shells: ['bash'] });
    const { trimmed } = composeSkills(chosen);
    return { ids: chosen.map((s) => s.id), trimmed };
  };

  const big = run({ contextTokens: 1_050_000, supportsTools: true });
  assert.ok(big.ids.includes('browser-control'), 'a model that can use it gets it');
  assert.deepEqual(big.trimmed, [], 'and nothing is dropped to make room');

  // A small window is no longer a reason to refuse (D263); every shipped skill
  // together still fits the character budget, so it gets the lot, whole.
  const small = run({ contextTokens: 32_768, supportsTools: true });
  assert.ok(small.ids.includes('browser-control'), 'a small window with tools gets it too');
  assert.deepEqual(small.trimmed, []);

  const toolless = run({ contextTokens: 1_050_000, supportsTools: false });
  assert.ok(!toolless.ids.includes('browser-control'), 'a model that cannot call tools is refused');
  // The distinction that matters: absent because it was never chosen, rather
  // than absent because it did not fit. One is a decision with a reason, the
  // other is arithmetic.
  assert.deepEqual(toolless.trimmed, [], 'refused, not trimmed');
});

test('requires binds a config-named skill, which auto never did', () => {
  // The reason `requires` is not just `auto` with match:"all". `candidates` is
  // seeded from config and `autoApplies` only ever *adds* to it, so a floor
  // expressed as `auto` is silently overridden by anyone naming the skill.
  const skills = new Map([
    ['big', {
      id: 'big', name: 'big', body: 'x', surfaces: ['chat'],
      providers: null, shells: null, auto: null,
      requires: { minContextTokens: 200_000 },
    }],
  ]);
  const pick = (capability) => skillsFor({
    skills, config: { skills: { chat: ['big'] } }, surface: 'chat', capability,
  }).map((s) => s.id);

  assert.deepEqual(pick({ contextTokens: 1_050_000 }), ['big']);
  assert.deepEqual(pick({ contextTokens: 32_768 }), [], 'named in config and still refused');
  // Unknown is not a pass — D73's rule. A provider that cannot say how big its
  // window is must not be handed a skill written for a large one.
  assert.deepEqual(pick({}), [], 'a window nobody reported fails the floor');
});

test('requires has no match, because a requirement is a conjunction', () => {
  const dir = mkdtempSync(join(tmpdir(), 'aida-requires-'));
  mkdirSync(join(dir, 'bad'), { recursive: true });
  writeFileSync(join(dir, 'bad', 'skill.json'),
    JSON.stringify({ surfaces: ['chat'], requires: { match: 'any', requiresTools: true } }), 'utf8');
  writeFileSync(join(dir, 'bad', 'SKILL.md'), 'Body.', 'utf8');
  const dispose = () => rmSync(dir, { recursive: true, force: true });

  const { skills, broken } = loadSkills(dir);
  dispose();
  // Refused at load rather than honoured, because "meet either of my
  // requirements" is not a thing anybody means — and it is the exact mistake
  // browser-control shipped with on `auto`.
  assert.equal(skills.size, 0);
  assert.match(broken.get('bad'), /every requirement must be met/);
});

test('every shipped skill fits the budget on its own', () => {
  // The budget is no longer what decides which skill a model gets — `requires`
  // is ([D162](../../SUMMARIZE.md#d162)) — so this is a smaller claim than it
  // used to be, and worth keeping for what it still catches: a skill larger
  // than the whole backstop can never be included under any surface or any
  // provider, and `composeSkills` would skip it whole with a warning nobody
  // reads. That is how `browser-control` used to disappear.
  //
  // On its own, because that is the weakest claim that still catches it:
  // skills are chosen per surface and per provider, so no fixed set is "the"
  // set.
  const { skills, broken } = loadSkills();
  // Both come back as Maps; `size` is the honest way to ask either of them.
  assert.equal(broken.size ?? Object.keys(broken).length, 0, 'a shipped skill must not be malformed');
  const shipped = [...(skills.values?.() ?? Object.values(skills))];
  assert.ok(shipped.length > 0, 'the repository ships skills');

  for (const skill of shipped) {
    const { text, trimmed } = composeSkills([skill]);
    assert.deepEqual(trimmed, [], `${skill.id} is over the ${SKILL_CHAR_BUDGET}-character budget`);
    assert.ok(text.length > 0, `${skill.id} composed to nothing`);
  }

  // And it still fits on a machine whose checkout is nowhere near this one.
  //
  // A shipped skill's size stopped being a property of the repository alone
  // when `{{AIDA_ROOT}}` arrived: it expands to wherever this clone lives, so a
  // deep enough path could push a skill over the ceiling on somebody's machine
  // and nowhere else — and the symptom is a capability quietly not being there,
  // which is the failure [D116](../../SUMMARIZE.md#d116) exists to stop. Far
  // less likely against a 64,000 backstop than against the old 6,000, and kept
  // because the cost of the check is nothing and the failure is invisible.
  //
  // Measured rather than given a flat allowance: the cost is the token count
  // times the path length, and a flat number is either too strict when a skill
  // names the root once or useless when it names it six times.
  const LONG_ROOT = 200;
  const TOKEN = '{{AIDA_ROOT}}';
  for (const { dir: shelf } of defaultShelves()) for (const id of readdirSync(shelf)) {
    const file = join(shelf, id, 'SKILL.md');
    if (!existsSync(file)) continue;
    const raw = readFileSync(file, 'utf8').trim();
    const uses = raw.split(TOKEN).length - 1;
    const worst = raw.length + uses * (LONG_ROOT - TOKEN.length);
    assert.ok(
      worst < SKILL_CHAR_BUDGET,
      `${id} would be ${worst} characters in a checkout ${LONG_ROOT} characters deep, over the `
      + `${SKILL_CHAR_BUDGET} budget — it names {{AIDA_ROOT}} ${uses} time(s) and is ${raw.length} raw`,
    );
  }
});

test('a skill is left out when its shell is not on the machine', () => {
  // A table of PowerShell commands handed to bash is a model confidently
  // running things that do not exist, and the exit code it reads back is a
  // shell error it will try to debug as a command error. Narrowed the same way
  // `providers` narrows, because it is the same kind of fact.
  const skills = new Map([
    ['ps', { id: 'ps', name: 'ps', body: 'Get-Date', surfaces: ['chat'], shells: ['powershell'], providers: null, auto: null }],
    ['sh', { id: 'sh', name: 'sh', body: 'date', surfaces: ['chat'], shells: ['bash'], providers: null, auto: null }],
    ['any', { id: 'any', name: 'any', body: 'node x.mjs', surfaces: ['chat'], shells: null, providers: null, auto: null }],
  ]);
  const pick = (shells) => skillsFor({
    skills,
    config: { skills: { chat: ['ps', 'sh', 'any'] } },
    surface: 'chat',
    capability: {},
    shells,
  }).map((s) => s.id).sort();

  assert.deepEqual(pick(['bash']), ['any', 'sh']);
  assert.deepEqual(pick(['powershell']), ['any', 'ps']);
  assert.deepEqual(pick(['bash', 'powershell']), ['any', 'ps', 'sh']);
  // Unknown is not a pass: with nothing to check against, a shell-specific
  // skill stays out rather than being sent on the chance that it fits. The
  // shell-neutral one is unaffected, which is what makes the default safe.
  assert.deepEqual(pick([]), ['any']);
  assert.deepEqual(pick(null), ['any']);
});

test('the shipped aida-machine-facts skills are one per shell, and shell-scoped', () => {
  // Two skills rather than one with a branch, because a skill is static prose
  // and cannot ask what it landed on. Only one of them can ever load on a given
  // machine, so this costs nothing against the budget.
  const { skills } = loadSkills();
  assert.deepEqual(skills.get('aida-machine-facts')?.shells, ['powershell']);
  assert.deepEqual(skills.get('aida-machine-facts-unix')?.shells, ['bash']);
  // And the shell-neutral one declares nothing, so it reaches both.
  assert.equal(skills.get('browser-control')?.shells, null);
});

test('a skill\'s checkout path is filled in, and an unknown token is left alone', () => {
  // `browser-control` carried `C:\\Development\\aida-chrome\\cdp\\cdp.mjs` written
  // into it six times — right on one machine and wrong on every other.
  const { skills } = loadSkills();
  const body = skills.get('browser-control').body;
  assert.ok(!body.includes('{{AIDA_ROOT}}'), 'the token is expanded');
  assert.match(body, /node \S+[\\/]cdp[\\/]cdp\.mjs/);

  /*
   * The absence is asserted against the **source**, not the expansion.
   *
   * This used to read `!body.includes('C:\\Development')` on the expanded body,
   * which cannot tell a hardcoded path from a correct one: `{{AIDA_ROOT}}`
   * legitimately expands to wherever the repository is, and on the machine this
   * was written on that is `C:\Development\aida-chrome` — so it failed for
   * anyone whose checkout lives there and passed for everyone else, whether or
   * not the skill was right ([D191](../../SUMMARIZE.md#d191)).
   *
   * What is forbidden is a path written into the file, and the file is where to
   * look for it.
   */
  const source = readFileSync(new URL('../../capabilities/browser-control/SKILL.md', import.meta.url), 'utf8');
  assert.ok(source.includes('{{AIDA_ROOT}}'), 'the source names the token rather than a path');
  // A drive letter is exactly one letter, so the lookbehind is what keeps
  // `https://example.com` out of it — the first draft of this matched the `s:`
  // in every URL the skill quotes.
  assert.ok(!/(?<![A-Za-z])[A-Za-z]:[\\/]/.test(source), 'and no drive-lettered path is written down');
  assert.ok(!/^\s*\/(Users|home)\//m.test(source), 'nor a POSIX home');

  // And the expansion really is this checkout, which is the other half: a token
  // replaced by the wrong root is as broken as one never replaced.
  const root = fileURLToPath(new URL('../../', import.meta.url)).replace(/[\\/]+$/, '');
  assert.ok(body.includes(root), 'the token expands to the repository this is running from');

  // An unknown token is left exactly as it is rather than blanked, so a typo
  // shows up in Overview as itself instead of as a hole where a path should be.
  assert.equal(fillPlaceholders('a {{NOPE}} b'), 'a {{NOPE}} b');
});

test('a skill that did not fit is not reported as used', () => {
  // The budget skips a whole skill rather than truncating it, so the caller has
  // to be told which ones went in. Reporting the *chosen* list instead made the
  // Overview pane name a skill that was not in the prompt it claimed to show —
  // and today's two shipped skills are 7.6k characters against a 6k budget, so
  // this is the live case and not a hypothetical.
  const big = 'x'.repeat(SKILL_CHAR_BUDGET - 200);
  const chosen = [
    { id: 'first', name: 'first', body: big, tools: ['run_powershell'] },
    { id: 'second', name: 'second', body: big, tools: ['other_tool'] },
  ];
  const { text, tools, trimmed } = composeSkills(chosen);

  assert.deepEqual(trimmed, ['second'], 'the one that did not fit is named');
  assert.ok(!text.includes('## Skill: second'), 'and its text is genuinely absent');
  // A trimmed skill takes its tool request with it: it cannot ask for something
  // from a prompt it is not in.
  assert.deepEqual(tools, ['run_powershell']);
});

