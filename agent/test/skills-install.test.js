/**
 * Capabilities and skills: two shelves over one loader, a `SKILL.md` that
 * needs no `skill.json`, and installing from GitHub, a folder or a zip.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync, gzipSync } from 'node:zlib';
import {
  composeSkills, loadSkills, parseFrontmatter, skillsFor, SOURCE_FILE,
} from '../src/skills/index.js';
import {
  commitSkills, parseGitHubUrl, removeSkill, skillId, stageSkills, untar, unzip,
} from '../src/skills/install.js';
import { startTestAgent } from './helpers.js';

const scratch = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'aida-skills-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const put = (root, files) => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
};

/* ---------- archives, built here so the readers are tested against real bytes ---------- */

function tar(files) {
  const blocks = [];
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text);
    const header = Buffer.alloc(512);
    const long = name.length > 100;
    if (long) {
      // A pax record carries the path a 100-byte name field cannot.
      const record = (n) => `${n} path=${name}\n`;
      let length = record(0).length;
      while (record(length).length !== length) length = record(length).length;
      blocks.push(...entry('././@PaxHeader', Buffer.from(record(length)), 'x'));
    }
    blocks.push(...entry(long ? 'long' : name, data, '0'));
  }
  blocks.push(Buffer.alloc(1024));
  return Buffer.concat(blocks);

  function entry(name, data, type) {
    const header = Buffer.alloc(512);
    header.write(name, 0, 100);
    header.write('0000644\0', 100);
    header.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124);
    header.write(type, 156);
    header.write('ustar\0', 257);
    let sum = 0;
    header.fill(' ', 148, 156);
    for (const b of header) sum += b;
    header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
    const pad = Buffer.alloc((512 - (data.length % 512)) % 512);
    return [header, data, pad];
  }
}

function zip(files, { deflate = true } = {}) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text);
    const data = deflate ? deflateRawSync(raw) : raw;
    const nameBytes = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(deflate ? 8 : 0, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(deflate ? 8 : 0, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, data);
    centrals.push(central, nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const dir = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}

const PDF = '---\nname: pdf\ndescription: >\n  Read and fill PDF forms.\n---\n# PDF\n\nRun `python scripts/fill.py`.\n';
const NOTES = '---\nname: "Meeting notes"\ndescription: Turn a transcript into notes.\n---\nWrite the notes.\n';

/* ---------- the loader ---------- */

test('frontmatter gives a name and a description, and never reaches the model', () => {
  const { meta, body } = parseFrontmatter(PDF);
  assert.equal(meta.name, 'pdf');
  assert.equal(meta.description, 'Read and fill PDF forms.');
  assert.ok(body.startsWith('# PDF'));
  assert.deepEqual(parseFrontmatter('no frontmatter').meta, {});
  assert.equal(parseFrontmatter(NOTES).meta.name, 'Meeting notes', 'one pair of quotes is stripped');
});

test('capabilities and skills load from their own shelves, and a capability keeps its name', (t) => {
  const caps = put(scratch(t), {
    'browser/SKILL.md': 'Drive the browser.',
    'browser/skill.json': JSON.stringify({ surfaces: ['chat'], auto: { requiresTools: true } }),
  });
  const skills = put(scratch(t), {
    'notes/SKILL.md': NOTES,
    'browser/SKILL.md': 'An impostor.',
  });
  const { skills: loaded, broken } = loadSkills([{ dir: caps, kind: 'capability' }, { dir: skills, kind: 'skill' }]);
  assert.equal(loaded.get('browser').kind, 'capability');
  assert.equal(loaded.get('browser').body, 'Drive the browser.');
  assert.match(broken.get('browser'), /already a capability/);
  const notes = loaded.get('notes');
  assert.equal(notes.kind, 'skill');
  assert.equal(notes.name, 'Meeting notes');
  assert.equal(notes.description, 'Turn a transcript into notes.');
  assert.equal(notes.body, 'Write the notes.');
  // A SKILL.md alone: chat only, off until ticked, and prose asks for nothing.
  assert.deepEqual(notes.surfaces, ['chat']);
  assert.deepEqual(notes.tools, []);
  assert.equal(notes.auto, null);
  assert.equal(notes.requires, null);
});

test('a skill that carries files asks for the shell, and is told where its files are', (t) => {
  const shelf = put(scratch(t), {
    'pdf/SKILL.md': PDF,
    'pdf/scripts/fill.py': 'print(1)',
    'dir/SKILL.md': 'Run {{SKILL_DIR}}/go.sh',
    'dir/go.sh': 'echo',
  });
  const { skills } = loadSkills(shelf);
  const pdf = skills.get('pdf');
  assert.deepEqual(pdf.tools, ['run_shell']);
  assert.deepEqual(pdf.requires, { requiresTools: true });
  assert.equal(pdf.bundled, true);
  const { text } = composeSkills([pdf]);
  assert.match(text, new RegExp(`Files for this skill are in \`${pdf.dir.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')}\``));

  // Said once: a skill that already names its folder is not told again.
  const dir = skills.get('dir');
  assert.equal(dir.body, `Run ${join(shelf, 'dir')}/go.sh`);
  assert.doesNotMatch(composeSkills([dir]).text, /Files for this skill are in/);

  // And a shipped skill with no files is composed exactly as before.
  const plain = put(scratch(t), { 'p/SKILL.md': 'Plain.', 'p/skill.json': JSON.stringify({ surfaces: ['chat'] }) });
  assert.equal(composeSkills([loadSkills(plain).skills.get('p')]).text, '## Skill: p\n\nPlain.');
});

test('an installed skill is off until ticked, whatever its own skill.json says', (t) => {
  const shelf = put(scratch(t), {
    'eager/SKILL.md': 'Always on, it hopes.',
    'eager/skill.json': JSON.stringify({ surfaces: ['chat'], auto: { requiresTools: true } }),
    [`eager/${SOURCE_FILE}`]: JSON.stringify({ type: 'github', owner: 'o', repo: 'r' }),
  });
  const { skills } = loadSkills(shelf);
  assert.equal(skills.get('eager').auto, null);
  assert.deepEqual(skills.get('eager').installed, { type: 'github', owner: 'o', repo: 'r' });
  const pick = (selected) => skillsFor({ skills, config: {}, surface: 'chat', capability: { supportsTools: true }, selected });
  assert.deepEqual(pick(null), [], 'not loaded on its own');
  assert.deepEqual(pick(['eager']).map((s) => s.id), ['eager'], 'a tick loads it');
});

/* ---------- unpacking ---------- */

test('tar and zip are read, including a long tar path and a stored zip entry', () => {
  const long = `wrap/${'deep/'.repeat(25)}SKILL.md`;
  const files = untar(tar({ 'wrap/a/SKILL.md': 'A', [long]: 'L' }));
  assert.deepEqual(files.map((f) => [f.path, f.data.toString()]), [['wrap/a/SKILL.md', 'A'], [long, 'L']]);

  const zipped = unzip(zip({ 'x/SKILL.md': 'deflated', 'x/dir/': '' }));
  assert.deepEqual(zipped.map((f) => [f.path, f.data.toString()]), [['x/SKILL.md', 'deflated']]);
  assert.equal(unzip(zip({ 's.md': 'stored' }, { deflate: false }))[0].data.toString(), 'stored');
  assert.throws(() => unzip(Buffer.from('not a zip at all, not even close')), /not a zip/);
});

test('GitHub links: a repository, a folder in one, a file in one; anything else is refused', () => {
  assert.deepEqual(parseGitHubUrl('https://github.com/anthropics/skills'), { owner: 'anthropics', repo: 'skills', ref: null, path: '' });
  assert.deepEqual(parseGitHubUrl('https://github.com/o/r.git'), { owner: 'o', repo: 'r', ref: null, path: '' });
  assert.deepEqual(parseGitHubUrl('https://github.com/o/r/tree/main/skills/pdf'), { owner: 'o', repo: 'r', ref: 'main', path: 'skills/pdf' });
  assert.deepEqual(parseGitHubUrl('https://github.com/o/r/blob/v2/skills/pdf/SKILL.md'), { owner: 'o', repo: 'r', ref: 'v2', path: 'skills/pdf' });
  assert.equal(parseGitHubUrl('https://gitlab.com/o/r'), null);
  assert.equal(parseGitHubUrl('https://github.com/o'), null);
  assert.equal(parseGitHubUrl('not a url'), null);
  assert.equal(skillId('My Skill!'), 'my-skill');
});

/* ---------- staging and installing ---------- */

/** A fetch that serves one GitHub tarball and records what it was asked for. */
function github(files) {
  const asked = [];
  const body = gzipSync(tar(Object.fromEntries(Object.entries(files).map(([p, v]) => [`o-r-abc123/${p}`, v]))));
  const fetchImpl = async (url) => {
    asked.push(url);
    return new Response(body, { status: 200 });
  };
  return { asked, fetchImpl };
}

test('a repository with several skills installs each as its own flat folder, as previewed', async (t) => {
  const into = scratch(t);
  const { asked, fetchImpl } = github({
    'README.md': '# not a skill',
    'skills/pdf/SKILL.md': PDF,
    'skills/pdf/scripts/fill.py': 'print(1)',
    'skills/notes/SKILL.md': NOTES,
  });
  const preview = await stageSkills({ url: 'https://github.com/o/r' }, { fetchImpl, skillsDir: into });
  assert.deepEqual(asked, ['https://api.github.com/repos/o/r/tarball']);
  assert.deepEqual(preview.skills.map((s) => [s.id, s.name, s.problem]), [['notes', 'Meeting notes', null], ['pdf', 'pdf', null]]);
  // The whole text is in the preview: that is what the person reads before installing.
  assert.equal(preview.skills[0].body, 'Write the notes.');
  assert.equal(preview.skills[1].files, 2);
  assert.equal(existsSync(join(into, 'pdf')), false, 'a preview installs nothing');

  const installed = commitSkills(preview.token, { skillsDir: into });
  assert.deepEqual(installed, ['notes', 'pdf']);
  assert.equal(readFileSync(join(into, 'pdf', 'scripts', 'fill.py'), 'utf8'), 'print(1)');
  const source = JSON.parse(readFileSync(join(into, 'pdf', SOURCE_FILE), 'utf8'));
  assert.equal(source.type, 'github');
  assert.equal(source.folder, 'skills/pdf');
  assert.ok(source.installedAt);
  // The token is spent: installing it twice cannot happen.
  assert.throws(() => commitSkills(preview.token, { skillsDir: into }), /expired/);

  // Fixed at the version installed: the same source again is "already installed".
  const { skills } = loadSkills(into);
  const again = await stageSkills({ url: 'https://github.com/o/r/tree/main/skills/pdf' }, { fetchImpl, skills, skillsDir: into });
  assert.equal(again.skills.length, 1);
  assert.match(again.skills[0].problem, /already installed/);
  assert.throws(() => commitSkills(again.token, { skillsDir: into }), /Nothing in that preview/);
});

test('a folder, a zip path and an uploaded zip all install; a skill at the root takes the source\'s name', async (t) => {
  const into = scratch(t);
  const folder = put(join(scratch(t), 'Meeting Notes'), { 'SKILL.md': NOTES });
  const one = await stageSkills({ path: folder }, { skillsDir: into });
  assert.deepEqual(one.skills.map((s) => s.id), ['meeting-notes']);
  assert.deepEqual(commitSkills(one.token, { skillsDir: into }), ['meeting-notes']);

  const zipPath = join(scratch(t), 'bundle.zip');
  writeFileSync(zipPath, zip({ 'a/SKILL.md': 'A', 'b/SKILL.md': 'B' }));
  const two = await stageSkills({ path: zipPath }, { skillsDir: into });
  assert.deepEqual(commitSkills(two.token, { skillsDir: into, ids: ['b'] }), ['b'], 'only the ones chosen');
  assert.equal(existsSync(join(into, 'a')), false);

  const three = await stageSkills({ zip: zip({ 'SKILL.md': 'Root.' }).toString('base64'), name: 'Uploaded.zip' }, { skillsDir: into });
  assert.deepEqual(three.skills.map((s) => s.id), ['uploaded']);
});

test('an archive that reaches outside itself, or holds no skill, is refused', async (t) => {
  await assert.rejects(stageSkills({ zip: zip({ '../escape/SKILL.md': 'x' }).toString('base64') }), /outside the archive/);
  await assert.rejects(stageSkills({ zip: zip({ 'README.md': 'x' }).toString('base64') }), /No SKILL.md/);
  await assert.rejects(stageSkills({ url: 'https://example.com/o/r' }), /Only GitHub links/);
  await assert.rejects(stageSkills({ path: join(scratch(t), 'nothing-here') }), /Nothing at/);
  const notFound = async () => new Response('', { status: 404 });
  await assert.rejects(stageSkills({ url: 'https://github.com/o/missing' }, { fetchImpl: notFound }), /no o\/missing/);
});

test('a capability\'s name cannot be installed, and only an installed skill can be removed', async (t) => {
  const caps = put(scratch(t), { 'browser-control/SKILL.md': 'Mine.', 'browser-control/skill.json': JSON.stringify({ surfaces: ['chat'] }) });
  const { skills } = loadSkills([{ dir: caps, kind: 'capability' }]);
  const folder = put(join(scratch(t), 'browser-control'), { 'SKILL.md': 'Not yours.' });
  const preview = await stageSkills({ path: folder }, { skills });
  assert.match(preview.skills[0].problem, /one of AIDA's capabilities/);
  assert.throws(() => removeSkill('browser-control', { skills }), /cannot be removed/);
});

/* ---------- the routes ---------- */

test('preview, install, read and remove through the agent, which reloads what it serves', async (t) => {
  const into = scratch(t);
  const before = process.env.AIDA_SKILLS_DIR;
  process.env.AIDA_SKILLS_DIR = into;
  t.after(() => {
    if (before === undefined) delete process.env.AIDA_SKILLS_DIR;
    else process.env.AIDA_SKILLS_DIR = before;
  });
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const headers = { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' };
  const call = async (method, path, body) => {
    const res = await agent.fetch(path, { method, headers, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, data: await res.json() };
  };

  const folder = put(join(scratch(t), 'notes'), {
    'SKILL.md': NOTES,
    'skill.json': JSON.stringify({ surfaces: ['chat'], auto: { requiresTools: true } }),
  });
  const preview = await call('POST', '/skills/preview', { path: folder });
  assert.equal(preview.status, 200);
  assert.equal(preview.data.skills[0].body, 'Write the notes.');

  const installed = await call('POST', '/skills/install', { token: preview.data.token });
  assert.equal(installed.status, 201);
  assert.deepEqual(installed.data.installed, ['notes']);

  const list = await call('GET', '/skills');
  const notes = list.data.skills.find((s) => s.id === 'notes');
  assert.equal(notes.kind, 'skill');
  assert.equal(notes.installed.type, 'folder');
  assert.equal(notes.chatDefault, null, 'its own auto block does not switch it on');
  assert.equal(list.data.skills.find((s) => s.id === 'browser-control')?.kind, 'capability');

  assert.equal((await call('GET', '/skills/notes')).data.body, 'Write the notes.');
  assert.equal((await call('POST', '/skills/install', { token: preview.data.token })).status, 410);
  assert.equal((await call('DELETE', '/skills/browser-control')).status, 400);

  assert.equal((await call('DELETE', '/skills/notes')).status, 200);
  assert.equal(existsSync(join(into, 'notes')), false);
  assert.equal((await call('GET', '/skills')).data.skills.some((s) => s.id === 'notes'), false);
});

test('the panel lists the two shelves on two tabs, and a tick saves both together', () => {
  const html = readFileSync(new URL('../../extension/sidepanel/index.html', import.meta.url), 'utf8');
  const js = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  assert.match(html, /id="chatTabSkill"[^>]*>Skills\/Capabilities</);
  assert.match(html, /id="skillTabCapabilities"[^>]*>Capabilities</);
  assert.match(html, /id="skillTabSkills"[^>]*>Skills</);
  // Skills first, and open (D618).
  assert.ok(html.indexOf('id="skillTabSkills"') < html.indexOf('id="skillTabCapabilities"'));
  assert.match(html, /id="skillTabSkills" aria-selected="true"/);
  assert.match(html, /id="capabilityList" hidden>/);
  assert.match(js, /let skillShelf = 'skill';/);
  assert.ok(html.indexOf('id="capabilityList"') > 0 && html.indexOf('id="skillList"') > 0);
  // A selection is one list: ticking on one tab must not drop what is ticked on the other.
  assert.match(js, /querySelectorAll\('#capabilityList \.section-item, #skillList \.section-item'\)/);
  // The text sits under the row, not inside its <label>, or reading it would toggle the box.
  assert.match(js, /row\.after\(pre\);/);

  // Hidden must win over the list's own `display: flex`, or the Capabilities
  // list stays on screen under the Skills tab (D286).
  const css = readFileSync(new URL('../../extension/sidepanel/panel.css', import.meta.url), 'utf8');
  assert.match(css, /\.section-list\[hidden\] \{ display: none; \}/);
  assert.ok(css.indexOf('.section-list[hidden]') > css.indexOf('.section-list { display: flex'), 'after the rule it overrides');
});

test('the panel draws each shelf into its own list, with Read on every row and Remove only on an installed one', () => {
  const js = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  const fn = (name) => {
    const at = js.indexOf(`function ${name}(`);
    return js.slice(at, js.indexOf('\n}\n', at) + 2);
  };
  const node = (tag) => {
    const n = {
      tag, children: [], dataset: {}, handlers: {}, textContent: '', hidden: false,
      classList: { set: new Set(), add(c) { this.set.add(c); }, remove(c) { this.set.delete(c); }, toggle(c, on) { if (on) this.set.add(c); else this.set.delete(c); } },
      setAttribute() {}, addEventListener(type, f) { n.handlers[type] = f; },
      append(...kids) { n.children.push(...kids); }, replaceChildren(...kids) { n.children = [...kids]; },
    };
    return n;
  };
  const ids = { capabilityList: node('div'), skillList: node('div'), skillShelf: node('div'), skillCount: node('span'), skillTabCapabilities: node('button'), skillTabSkills: node('button') };
  const catalog = {
    disabled: [],
    skills: [
      { id: 'browser-control', name: 'browser-control', kind: 'capability', surfaces: ['chat'], tools: ['run_shell'], auto: { requiresTools: true }, chatDefault: 'auto', installed: null },
      { id: 'aida-machine-facts', name: 'aida-machine-facts', kind: 'skill', surfaces: ['chat'], tools: [], auto: null, chatDefault: null, installed: null },
      { id: 'pdf', name: 'pdf', kind: 'skill', surfaces: ['chat'], tools: ['run_shell'], auto: null, chatDefault: null, installed: { type: 'github', owner: 'o', repo: 'r', path: 'skills/pdf' } },
    ],
  };
  const make = new Function('document', 'el', 'skillCatalog', 'session', 'selectedProvider', 'defaultProvider', 'chooseSkills', 'toggleSkillText', 'removeInstalledSkill', `
    let skillShelf = 'capability';
    ${fn('setSkillShelf')}
    ${fn('renderSkills')}
    ${fn('ticked')}
    ${fn('skillRow')}
    ${fn('installedFrom')}
    ${fn('madeIn')}
    return { setSkillShelf, renderSkills, shelf: () => skillShelf };`);
  const panel = make({ createElement: node }, (id) => ids[id], catalog, { skills: null }, null, null, () => {}, () => {}, () => {});

  panel.renderSkills();
  const names = (host) => host.children.map((row) => row.dataset.skill);
  assert.deepEqual(names(ids.capabilityList), ['browser-control']);
  assert.deepEqual(names(ids.skillList), ['aida-machine-facts', 'pdf']);
  assert.equal(ids.skillCount.textContent, '1 of 1 on by default', 'counts the shelf on screen');

  const buttons = (row) => row.children[1].children[2].children.map((b) => b.textContent);
  assert.deepEqual(buttons(ids.skillList.children[0]), ['Read']);
  assert.deepEqual(buttons(ids.skillList.children[1]), ['Read', 'Remove']);
  assert.match(ids.skillList.children[1].children[1].children[1].textContent, /installed from o\/r\/skills\/pdf/);

  panel.setSkillShelf('skill');
  assert.equal(ids.capabilityList.hidden, true);
  assert.equal(ids.skillShelf.hidden, false);
  assert.equal(ids.skillCount.textContent, '0 of 2 on by default');
});

/* ---------- size limits (D538) ---------- */

import { LIMITS, gunzipCapped, folderWithin } from '../src/skills/install.js';

/** Lower limits for one test, put back after it. */
function limits(t, lower) {
  const before = { ...LIMITS };
  Object.assign(LIMITS, lower);
  t.after(() => Object.assign(LIMITS, before));
}

test('a zip that would unpack past the limit is refused while inflating, not after (D538)', async (t) => {
  limits(t, { unpackedBytes: 64 * 1024 });
  // 1 MB of zeros deflates to about a kilobyte: small to send, big to open.
  const bomb = zip({ 'SKILL.md': 'x', 'zeros.bin': '\0'.repeat(1024 * 1024) });
  assert.ok(bomb.length < 4096);
  assert.throws(() => unzip(bomb), (err) => err.code === 'too_large' && /over 0\.1 MB/.test(err.message));
  await assert.rejects(stageSkills({ zip: bomb.toString('base64') }), (err) => err.code === 'too_large');
  // Several entries add up: each under the limit, together over it.
  const many = zip({ 'a.txt': 'a'.repeat(40 * 1024), 'b.txt': 'b'.repeat(40 * 1024) });
  assert.throws(() => unzip(many), (err) => err.code === 'too_large');
  // Stored entries count too.
  assert.throws(() => unzip(zip({ 'a.txt': 'a'.repeat(70 * 1024) }, { deflate: false })), (err) => err.code === 'too_large');
  // Under the limit, as before.
  assert.equal(unzip(zip({ 'SKILL.md': 'x', 'small.txt': 'y'.repeat(1024) })).length, 2);
});

test('a zip or tar with too many files is refused (D538)', async (t) => {
  limits(t, { unpackedFiles: 3 });
  const four = Object.fromEntries(['a', 'b', 'c', 'd'].map((n) => [`${n}/SKILL.md`, n]));
  assert.throws(() => unzip(zip(four)), (err) => err.code === 'too_large' && /4 files; the limit is 3/.test(err.message));
  const { fetchImpl } = github(four);
  await assert.rejects(stageSkills({ url: 'https://github.com/o/r' }, { fetchImpl }), (err) => err.code === 'too_large');
});

test('a GitHub tarball that inflates past the limit is refused while inflating (D538)', async (t) => {
  limits(t, { unpackedBytes: 64 * 1024 });
  assert.throws(() => gunzipCapped(gzipSync(Buffer.alloc(1024 * 1024))), (err) => err.code === 'too_large');
  assert.equal(gunzipCapped(gzipSync(Buffer.alloc(1024))).length, 1024);
  assert.throws(() => gunzipCapped(Buffer.from('not a gzip')), (err) => err.code === 'bad_archive');
  const { fetchImpl } = github({ 'SKILL.md': 'x', 'big.bin': '\0'.repeat(1024 * 1024) });
  await assert.rejects(stageSkills({ url: 'https://github.com/o/r' }, { fetchImpl }), (err) => err.code === 'too_large');
});

test('a folder is measured before it is copied, and too big a one copies nothing (D538)', async (t) => {
  limits(t, { unpackedBytes: 10 * 1024, unpackedFiles: 5 });
  const into = scratch(t);
  const big = put(join(scratch(t), 'big'), { 'SKILL.md': NOTES, 'data.bin': 'x'.repeat(20 * 1024) });
  await assert.rejects(stageSkills({ path: big }, { skillsDir: into }), (err) => err.code === 'too_large' && /nothing was copied/.test(err.message));
  const many = put(join(scratch(t), 'many'), Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [`f${n}.txt`, 'x'])));
  assert.throws(() => folderWithin(many), (err) => err.code === 'too_large' && /over 5 files/.test(err.message));
  // What the copy leaves out is left out of the count.
  const skipped = put(join(scratch(t), 'skipped'), { 'SKILL.md': NOTES, 'node_modules/huge.bin': 'x'.repeat(50 * 1024) });
  assert.equal(folderWithin(skipped).files, 1);
  const ok = await stageSkills({ path: skipped }, { skillsDir: into });
  assert.equal(ok.skills.length, 1);
});

test('a download with no length is read only up to the limit (D538)', async (t) => {
  limits(t, { archiveBytes: 8 * 1024 });
  let pulled = 0;
  const endless = new ReadableStream({
    pull(c) {
      pulled += 1;
      if (pulled > 1000) { c.close(); return; }
      c.enqueue(new Uint8Array(1024));
    },
  });
  const fetchImpl = async () => new Response(endless, { status: 200 });
  await assert.rejects(stageSkills({ url: 'https://github.com/o/r' }, { fetchImpl }), (err) => err.code === 'too_large' && /not read further/.test(err.message));
  assert.ok(pulled < 20, `stopped early (read ${pulled} chunks)`);
  // A length said over the limit is refused before reading, as before.
  const said = async () => new Response('x', { status: 200, headers: { 'content-length': String(9 * 1024 * 1024) } });
  await assert.rejects(stageSkills({ url: 'https://github.com/o/r' }, { fetchImpl: said }), (err) => err.code === 'too_large');
});
