import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { loadSkills, skillsFor, composeSkills, currentSkillIds, SOURCE_FILE } from '../src/skills/index.js';
import { MADE_LIMITS, createMadeSkill, updateMadeSkill, removeMadeSkill } from '../src/skills/manage.js';
import { MANAGE_SKILLS_TOOL, createSkillCalls, manageSkillsTool } from '../src/chat/skill-tools.js';
import { HOUSE_TOOLS, houseTools, createHouseCalls } from '../src/chat/house-tools.js';
import { createSessionStore } from '../src/sessions/store.js';
import { startTestAgent } from './helpers.js';

/**
 * `manage_skills` (D618): list, read, make, change and remove skills from a
 * conversation; skills made there land in `skills/<id>/`, off until ticked;
 * AIDA's own are named `aida-*`, and the two renamed keep their ticks.
 */

const scratch = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'aida-manage-skills-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const put = (root, files) => {
  mkdirSync(root, { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(join(root, name), text);
  return root;
};

/** Both shelves in scratch folders, read by every `loadSkills()` while the test runs. */
function shelves(t) {
  const root = scratch(t);
  const caps = put(join(root, 'capabilities', 'browser-control'), { 'SKILL.md': 'Drive the browser.', 'skill.json': JSON.stringify({ surfaces: ['chat'], auto: { requiresTools: true } }) });
  const skillsDir = join(root, 'skills');
  put(join(skillsDir, 'aida-machine-facts'), { 'SKILL.md': '---\nname: aida-machine-facts\ndescription: Facts.\n---\nRun one command.' });
  put(join(skillsDir, 'pdf'), { 'SKILL.md': '---\nname: pdf\ndescription: PDFs.\n---\nRead PDFs.', [SOURCE_FILE]: JSON.stringify({ type: 'github', owner: 'o', repo: 'r' }) });
  const before = { skills: process.env.AIDA_SKILLS_DIR, caps: process.env.AIDA_CAPABILITIES_DIR };
  process.env.AIDA_SKILLS_DIR = skillsDir;
  process.env.AIDA_CAPABILITIES_DIR = join(root, 'capabilities');
  t.after(() => {
    for (const [key, value] of [['AIDA_SKILLS_DIR', before.skills], ['AIDA_CAPABILITIES_DIR', before.caps]]) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  return { skillsDir, caps };
}

/** A turn's runner with the house tools' `call` and a session store of plain objects. */
function runner(sessions, { sessionId = 'c-one' } = {}) {
  const ctx = {
    skills: loadSkills(),
    config: { skills: {} },
    sessions: {
      list: () => Object.values(sessions).map((s) => ({ id: s.id })),
      get: (id) => sessions[id] ?? null,
    },
    live: { told: 0, announceActivity() { this.told += 1; } },
  };
  const notes = [];
  const call = (name, input, fn) => fn((payload, note) => {
    notes.push(note);
    return { content: JSON.stringify(payload), isError: !['listed', 'read', 'created', 'updated', 'removed'].includes(payload.status), payload };
  });
  const calls = createSkillCalls(ctx, { sessionId, call });
  const run = (input) => calls.run(MANAGE_SKILLS_TOOL, input);
  return { ctx, run, notes };
}

test('a skill made in a conversation is a SKILL.md the loader reads, off until ticked, Chat only', (t) => {
  const { skillsDir } = shelves(t);
  const out = createMadeSkill(
    { name: 'Release notes', description: 'Write release notes: from "git log"', text: '1. Read the log.\n2. Group by type.' },
    { skillsDir, session: { id: 'c-one', title: 'Shipping' }, now: new Date('2026-12-10T10:00:00Z') },
  );
  assert.equal(out.id, 'release-notes');
  const file = readFileSync(join(skillsDir, 'release-notes', 'SKILL.md'), 'utf8');
  assert.match(file, /^---\nname: "Release notes"\ndescription: "Write release notes: from 'git log'"\n---\n\n1\. Read the log\./);
  const source = JSON.parse(readFileSync(join(skillsDir, 'release-notes', SOURCE_FILE), 'utf8'));
  assert.deepEqual(source, { made: { session: 'c-one', title: 'Shipping' }, madeAt: '2026-12-10T10:00:00.000Z' });

  const { skills } = loadSkills();
  const skill = skills.get('release-notes');
  assert.equal(skill.name, 'Release notes');
  assert.equal(skill.description, "Write release notes: from 'git log'");
  assert.equal(skill.body, '1. Read the log.\n2. Group by type.');
  assert.deepEqual(skill.surfaces, ['chat']);
  assert.deepEqual(skill.tools, []);
  assert.equal(skill.auto, null);
  assert.ok(skill.installed?.made, 'installed, so removable and never auto');
  // Not sent unless ticked.
  const pick = (selected) => skillsFor({ skills, config: {}, surface: 'chat', provider: 'x', capability: { supportsTools: true }, selected }).map((s) => s.id);
  assert.ok(!pick(null).includes('release-notes'));
  assert.ok(pick(['release-notes']).includes('release-notes'));
});

test('a made skill is refused an aida- name, a taken name, an empty or too long field', (t) => {
  const { skillsDir } = shelves(t);
  const { skills } = loadSkills();
  const make = (input) => () => createMadeSkill({ name: 'x', description: 'd', text: 't', ...input }, { skillsDir, skills });
  assert.throws(make({ name: 'AIDA Helper' }), /kept for AIDA's own skills/);
  assert.throws(make({ name: 'browser-control' }), /one of AIDA's capabilities/);
  assert.throws(make({ name: 'pdf' }), /already there/);
  assert.throws(make({ name: '!!!' }), /no letters or digits/);
  assert.throws(make({ text: '  ' }), /`text` is empty/);
  assert.throws(make({ description: 'd'.repeat(MADE_LIMITS.description + 1) }), /at most 300/);
  put(join(skillsDir, 'stray'), { 'notes.txt': 'not a skill' });
  assert.throws(make({ name: 'stray' }), /folder for "stray" is already there/);
});

test('only a skill a conversation made can be changed or removed', (t) => {
  const { skillsDir } = shelves(t);
  createMadeSkill({ name: 'mine', description: 'd', text: 'Use {{AIDA_ROOT}}/cdp.' }, { skillsDir, session: { id: 'c-one' } });
  const { skills } = loadSkills();
  for (const id of ['browser-control', 'aida-machine-facts', 'pdf']) {
    assert.throws(() => updateMadeSkill(id, { text: 'x' }, { skills }), /only a skill made in a conversation/);
    assert.throws(() => removeMadeSkill(id, { skills }), /only a skill made in a conversation/);
  }
  assert.throws(() => updateMadeSkill('nope', { text: 'x' }, { skills }), /No skill "nope"/);
  assert.throws(() => updateMadeSkill('mine', {}, { skills }), /Nothing to change/);

  // The description alone: the text keeps its placeholder as written.
  const out = updateMadeSkill('mine', { description: 'new' }, { skills });
  assert.equal(out.textChanged, false);
  assert.match(readFileSync(join(skillsDir, 'mine', 'SKILL.md'), 'utf8'), /Use \{\{AIDA_ROOT\}\}\/cdp\./);
  assert.ok(JSON.parse(readFileSync(join(skillsDir, 'mine', SOURCE_FILE), 'utf8')).updatedAt);

  removeMadeSkill('mine', { skills });
  assert.equal(existsSync(join(skillsDir, 'mine')), false);
});

test('manage_skills lists, reads, makes, changes and removes, and says what each does to the cache', async (t) => {
  shelves(t);
  const sessions = {
    'c-one': { id: 'c-one', title: 'Shipping', skills: null },
    'c-two': { id: 'c-two', title: 'Other', skills: [] },
  };
  const { ctx, run, notes } = runner(sessions);

  const listed = (await run({ action: 'list' })).payload;
  assert.equal(listed.status, 'listed');
  const byId = Object.fromEntries(listed.skills.map((s) => [s.id, s]));
  assert.equal(byId['browser-control'].from, 'aida');
  assert.equal(byId['browser-control'].ticked, true, 'auto, and this chat has no ticks of its own');
  assert.equal(byId['aida-machine-facts'].from, 'aida');
  assert.equal(byId.pdf.from, 'installed');
  assert.equal(byId.pdf.ticked, false);

  const read = (await run({ action: 'read', id: 'pdf' })).payload;
  assert.equal(read.status, 'read');
  assert.equal(read.text, 'Read PDFs.');
  assert.equal((await run({ action: 'read', id: 'nope' })).payload.status, 'missing');

  const before = JSON.stringify(manageSkillsTool());
  const made = (await run({ action: 'create', name: 'Release notes', description: 'When shipping.', text: 'Group by type.' })).payload;
  assert.equal(made.status, 'created');
  assert.equal(made.id, 'release-notes');
  assert.match(made.detail, /off in every conversation until the user ticks it/);
  assert.match(made.detail, /instructions and cache are unchanged/);
  assert.ok(ctx.skills.skills.has('release-notes'), 'the loaded set is read again at once');
  assert.ok(ctx.live.told >= 1, 'panels are told');
  assert.equal(JSON.stringify(manageSkillsTool()), before, 'the tool is the same after a skill is made');
  const again = (await run({ action: 'list' })).payload.skills.find((s) => s.id === 'release-notes');
  assert.deepEqual([again.from, again.madeIn, again.ticked], ['conversation', 'Shipping', false]);

  // Read-only shelves.
  assert.equal((await run({ action: 'update', id: 'pdf', text: 'x' })).payload.status, 'refused');
  assert.equal((await run({ action: 'remove', id: 'browser-control' })).payload.status, 'refused');

  // Nobody ticks it: no cache changes. The description alone never does.
  assert.match((await run({ action: 'update', id: 'release-notes', text: 'Group by type, newest first.' })).payload.detail, /No conversation ticks it/);
  sessions['c-two'].skills = ['release-notes'];
  sessions['c-one'].pending = { skills: ['release-notes'] };
  assert.match((await run({ action: 'update', id: 'release-notes', description: 'Shipping.' })).payload.detail, /Only the description changed/);
  assert.match((await run({ action: 'update', id: 'release-notes', name: 'Release notes v2' })).payload.detail,
    /2 conversations tick it, this one included: their next message is sent with it changed, which starts a new cache there\./);
  const removed = (await run({ action: 'remove', id: 'release-notes' })).payload;
  assert.equal(removed.status, 'removed');
  assert.match(removed.detail, /2 conversations tick it.*sent with it gone/);
  assert.equal(ctx.skills.skills.has('release-notes'), false);
  assert.ok(notes.includes('Made skill Release notes · 14 characters'));

  assert.equal((await run({ action: 'tick', id: 'pdf' })).payload.status, 'refused', 'nothing here ticks');
});

test('manage_skills makes at most five skills a turn, and refuses when the Skills tab turned it off', async (t) => {
  shelves(t);
  const sessions = { 'c-one': { id: 'c-one', title: 'T', skills: null } };
  const { run } = runner(sessions);
  for (let i = 1; i <= MADE_LIMITS.perTurn; i += 1) {
    assert.equal((await run({ action: 'create', name: `s${i}`, description: 'd', text: 't' })).payload.status, 'created');
  }
  assert.match((await run({ action: 'create', name: 's6', description: 'd', text: 't' })).payload.detail, /At most 5 new skills in one turn/);

  sessions['c-one'].autoSkills = false;
  const off = (await run({ action: 'list' })).payload;
  assert.equal(off.status, 'refused');
  assert.match(off.detail, /switched off for this conversation in its Skills tab/);
});

test('manage_skills names no skill in its schema, and is an AIDA tool', () => {
  const tool = manageSkillsTool();
  assert.equal(tool.name, 'manage_skills');
  assert.ok(HOUSE_TOOLS.has(MANAGE_SKILLS_TOOL));
  assert.deepEqual(tool.input_schema.properties.action.enum, ['list', 'read', 'create', 'update', 'remove']);
  assert.equal(tool.input_schema.properties.id.enum, undefined);
  assert.doesNotMatch(JSON.stringify(tool), /machine-facts|browser-control|traffic-capture/);
});

test('the two shipped skills are named aida-*, and a tick saved under an old id keeps applying', async (t) => {
  const repo = new URL('../../', import.meta.url);
  const { skills } = loadSkills([{ dir: new URL('skills', repo).pathname, kind: 'skill' }]);
  assert.ok(skills.has('aida-machine-facts') && skills.has('aida-machine-facts-unix'));
  assert.ok(!skills.has('machine-facts'));
  const gitignore = readFileSync(new URL('.gitignore', repo), 'utf8');
  assert.match(gitignore, /^!\/skills\/aida-machine-facts\/$/m);
  assert.match(gitignore, /^!\/skills\/aida-machine-facts-unix\/$/m);

  assert.deepEqual(currentSkillIds(['machine-facts', 'aida-machine-facts', 'pdf']), ['aida-machine-facts', 'pdf']);
  const pick = (selected, config = {}) => skillsFor({ skills, config, surface: 'chat', provider: 'x', capability: { supportsTools: true }, shells: ['bash'], selected }).map((s) => s.id);
  assert.deepEqual(pick(['machine-facts-unix']), ['aida-machine-facts-unix']);
  assert.deepEqual(pick(null, { skills: { chat: ['machine-facts-unix'] } }), ['aida-machine-facts-unix']);
  assert.deepEqual(pick(['aida-machine-facts-unix'], { skills: { disabled: ['machine-facts-unix'] } }), []);
  assert.ok(composeSkills([]).text === '');

  // Read from disk, and saved through a patch.
  const home = scratch(t);
  const first = createSessionStore({ home });
  const one = first.create({ title: 'Old ticks' });
  first.update(one.id, { skills: ['machine-facts', 'pdf'] });
  assert.deepEqual(first.get(one.id).skills, ['aida-machine-facts', 'pdf']);
  await first.flushAll();
  const path = join(home, 'sessions', `${one.id}.json`);
  const saved = JSON.parse(readFileSync(path, 'utf8'));
  writeFileSync(path, JSON.stringify({ ...saved, skills: ['machine-facts-unix'], pending: { skills: ['machine-facts'] } }));
  const second = createSessionStore({ home });
  assert.deepEqual(second.get(one.id).skills, ['aida-machine-facts-unix']);
  assert.deepEqual(second.get(one.id).pending.skills, ['aida-machine-facts']);
});

test('the Skills tab Refresh reads both shelves again and says what came, went and changed', async (t) => {
  const { skillsDir } = shelves(t);
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const headers = { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' };
  const reload = async () => {
    const res = await agent.fetch('/skills/reload', { method: 'POST', headers, body: '{}' });
    return { status: res.status, data: await res.json() };
  };

  assert.deepEqual((await reload()).data.added, [], 'the agent read the same folders at start');
  put(join(skillsDir, 'copied'), { 'SKILL.md': 'Copied by hand.' });
  writeFileSync(join(skillsDir, 'pdf', 'SKILL.md'), '---\nname: pdf\ndescription: Changed only here.\n---\nRead PDFs.');
  rmSync(join(skillsDir, 'aida-machine-facts'), { recursive: true });
  let out = await reload();
  assert.equal(out.status, 200);
  assert.deepEqual([out.data.added, out.data.removed, out.data.changed], [['copied'], ['aida-machine-facts'], []], 'a description is not what a prompt carries');

  writeFileSync(join(skillsDir, 'pdf', 'SKILL.md'), '---\nname: pdf\n---\nRead PDFs, page by page.');
  out = await reload();
  assert.deepEqual(out.data.changed, ['pdf']);
  const list = await (await agent.fetch('/skills', { headers })).json();
  assert.ok(list.skills.some((s) => s.id === 'copied'));
});

test('the panel: Skills/Capabilities, a Refresh, and the manage_skills tick on unless turned off', () => {
  const html = readFileSync(new URL('../../extension/sidepanel/index.html', import.meta.url), 'utf8');
  const js = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  assert.match(html, /id="skillsRefresh"[^>]*>|id="skillsRefresh"/);
  assert.match(html, /<input type="checkbox" id="skillsAuto" \/>\s*Let the model list, read and make skills \(manage_skills\)/);
  assert.match(js, /\['skillsAuto', 'autoSkills'\]/);
  assert.match(js, /field === 'autoMemory' \|\| field === 'autoSkills' \? record\?\.\[field\] !== false/);
  assert.match(js, /el\('skillsRefresh'\)\?\.addEventListener\('click', refreshSkillShelves\)/);
  assert.match(js, /send\(MSG\.SKILLS_RELOAD\)/);
  assert.match(js, /event\.change === 'skills'/);
  const messages = readFileSync(new URL('../../extension/lib/messages.js', import.meta.url), 'utf8');
  const handlers = readFileSync(new URL('../../extension/lib/worker-handlers.js', import.meta.url), 'utf8');
  assert.match(messages, /SKILLS_RELOAD: 'aida\/skillsReload'/);
  assert.match(handlers, /\[MSG\.SKILLS_RELOAD\]: \(\) => agent\.reloadSkills\(\)/);
});

test('a turn is offered manage_skills by default, not when the tick is off, delegated, or the model cannot call tools', async (t) => {
  shelves(t);
  const store = createSessionStore({ home: scratch(t) });
  const chat = store.create();
  const ctx = { sessions: store, config: {}, skills: loadSkills(), live: { announceActivity: () => 1 } };
  const names = (session, options = {}) => houseTools(ctx, session, { provider: { supportsTools: true }, ...options }).map((x) => x.name);
  assert.ok(names(store.get(chat.id)).includes(MANAGE_SKILLS_TOOL), 'on in a new chat');
  assert.ok(!names(store.get(chat.id), { delegated: true }).includes(MANAGE_SKILLS_TOOL));
  assert.ok(!names(store.get(chat.id), { provider: { supportsTools: false } }).includes(MANAGE_SKILLS_TOOL));
  store.update(chat.id, { autoSkills: false });
  assert.equal(store.get(chat.id).autoSkills, false);
  assert.ok(!names(store.get(chat.id)).includes(MANAGE_SKILLS_TOOL));

  // Through the house tools' own runner: a card, and an answer the model reads.
  store.update(chat.id, { autoSkills: true });
  const events = [];
  const turn = { id: 'n-1', emit: (e) => events.push(e), signal: new AbortController().signal };
  const house = createHouseCalls(ctx, { turn, sessionId: chat.id, provider: { supportsTools: true } });
  const result = await house.run(MANAGE_SKILLS_TOOL, { action: 'read', id: 'pdf' });
  assert.equal(result.isError, false, 'read is a success');
  assert.equal(JSON.parse(result.content).text, 'Read PDFs.');
  assert.equal(events.at(-1).note, 'Read skill pdf · 10 characters');
});
