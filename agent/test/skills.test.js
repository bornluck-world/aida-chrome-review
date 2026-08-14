import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSkills, skillsFor, composeSkills, SKILL_CHAR_BUDGET } from '../src/skills/index.js';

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
