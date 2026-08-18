import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSkills, skillsFor, composeSkills, skillsDirectory, SKILL_CHAR_BUDGET } from '../src/skills/index.js';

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

test('the shipped browser-control skill auto-enables on a 1M or tool-using model', async () => {
  // The real folder, not a fixture: this is the one that reaches a hosted
  // model without anyone naming it, so its manifest is worth pinning.
  const { skills, broken } = loadSkills();
  assert.equal(broken.size, 0, 'every shipped skill parses');
  const skill = skills.get('browser-control');
  assert.ok(skill, 'browser-control is on disk');
  assert.deepEqual(skill.surfaces, ['chat'], 'chat only — never typed into a third-party site');
  assert.deepEqual(skill.tools, ['run_powershell']);
  assert.equal(skill.auto.match, 'any');

  const chosen = skillsFor({
    skills,
    config: { skills: {} },
    surface: 'chat',
    provider: 'openrouter',
    capability: { contextTokens: 1_050_000, supportsTools: true },
  });
  assert.ok(chosen.some((s) => s.id === 'browser-control'));
});

test('every shipped skill fits the budget on its own', () => {
  // A skill over the budget is not truncated — `composeSkills` skips the whole
  // block and logs a warning nobody reads, so the model silently loses a
  // capability and the only symptom is that it stops doing something it used
  // to. Measured: two paragraphs added to `browser-control` took it from 5,501
  // to 6,763 characters and dropped it entirely, which showed up three tests
  // away as an empty system prompt.
  //
  // On its own, because that is the weakest claim that still catches the
  // mistake: skills are chosen per surface and per provider, so no fixed set is
  // "the" set, but a skill bigger than the whole budget can never be included
  // under any of them.
  const { skills, broken } = loadSkills(skillsDirectory());
  // Both come back as Maps; `size` is the honest way to ask either of them.
  assert.equal(broken.size ?? Object.keys(broken).length, 0, 'a shipped skill must not be malformed');
  const shipped = [...(skills.values?.() ?? Object.values(skills))];
  assert.ok(shipped.length > 0, 'the repository ships skills');

  for (const skill of shipped) {
    const { text, trimmed } = composeSkills([skill]);
    assert.deepEqual(trimmed, [], `${skill.id} is over the ${SKILL_CHAR_BUDGET}-character budget`);
    assert.ok(text.length > 0, `${skill.id} composed to nothing`);
  }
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

