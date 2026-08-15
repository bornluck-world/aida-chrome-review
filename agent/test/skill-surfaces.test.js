import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSkills } from '../src/skills/index.js';
import { createRelay } from '../src/relay/relay.js';

/**
 * Skills on Flow and Relay.
 *
 * Both surfaces type the text into a **third-party chat site**, so the tests
 * that matter are the ones asserting a skill cannot arrive there by accident.
 */

function withSkill(manifest, body, fn) {
  const dir = mkdtempSync(join(tmpdir(), 'aida-surface-'));
  mkdirSync(join(dir, 'demo'), { recursive: true });
  writeFileSync(join(dir, 'demo', 'skill.json'), JSON.stringify(manifest), 'utf8');
  writeFileSync(join(dir, 'demo', 'SKILL.md'), body, 'utf8');
  try {
    return fn(loadSkills(dir));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const relayWith = (skills, config) => createRelay({
  bridge: { call: async () => ({}) },
  config: { relay: { enabled: true, sites: { chatgpt: {}, gemini: {} } }, ...config },
  skills,
});

test('a relay skill reaches the opening message', () => {
  withSkill(
    { surfaces: ['relay'] },
    'Speak only in questions.',
    (skills) => {
      const relay = relayWith(skills, { skills: { relay: ['demo'] } });
      const run = relay.start({ peers: ['chatgpt', 'gemini'], opener: 'chatgpt', goal: 'Discuss lighthouses.' });
      relay.stop?.(run.id);
      assert.match(run.pending, /Speak only in questions\./);
      assert.match(run.pending, /Discuss lighthouses\./, 'and the goal survives');
      assert.ok(
        run.pending.indexOf('Speak only in questions') < run.pending.indexOf('Discuss lighthouses'),
        'instructions come before the goal',
      );
    },
  );
});

test('a chat-only skill never reaches a relay peer', () => {
  // The disclosure rule: this text would be typed into two third-party sites.
  withSkill(
    { surfaces: ['chat'] },
    'Internal notes that must not leave the machine.',
    (skills) => {
      const relay = relayWith(skills, { skills: { relay: ['demo'], chat: ['demo'] } });
      const run = relay.start({ peers: ['chatgpt', 'gemini'], opener: 'chatgpt', goal: 'Hello.' });
      relay.stop?.(run.id);
      assert.equal(run.pending, 'Hello.', 'enabling it for relay does not widen what it declared');
    },
  );
});

test('a relay with no skills enabled sends the goal unchanged', () => {
  withSkill({ surfaces: ['relay'] }, 'Unused.', (skills) => {
    const relay = relayWith(skills, { skills: {} });
    const run = relay.start({ peers: ['chatgpt', 'gemini'], opener: 'chatgpt', goal: 'Plain.' });
    relay.stop?.(run.id);
    assert.equal(run.pending, 'Plain.');
  });
});

test('Flow composes its skill text from the flow surface only', async () => {
  // Flow's prompt is built inside a run, so this checks the wiring the run
  // uses: the same `skillsFor` call, with the same surface.
  const { skillsFor, composeSkills } = await import('../src/skills/index.js');
  withSkill({ surfaces: ['chat'] }, 'Chat only.', (skills) => {
    const chosen = skillsFor({
      skills: skills.skills,
      config: { skills: { flow: ['demo'] } },
      surface: 'flow',
      capability: {},
    });
    assert.deepEqual(chosen, [], 'a chat skill cannot be typed into a chat site by Flow');
  });

  withSkill({ surfaces: ['flow'] }, 'Flow rules.', (skills) => {
    const chosen = skillsFor({
      skills: skills.skills,
      config: { skills: { flow: ['demo'] } },
      surface: 'flow',
      capability: {},
    });
    assert.equal(chosen.length, 1);
    assert.match(composeSkills(chosen).text, /Flow rules\./);
  });
});
