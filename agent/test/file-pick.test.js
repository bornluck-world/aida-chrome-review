import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { startTestAgent } from './helpers.js';
import { createFilePicker, parseAnswer } from '../src/desktop/pick.js';
import { lastFileDir, setLastFileDir } from '../src/panel-state.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const pickJs = readFileSync(join(HERE, '../src/desktop/pick.js'), 'utf8');
const pickPs1 = readFileSync(join(HERE, '../src/desktop/pick.ps1'), 'utf8');

async function pickVia(agent, picker, token = agent.token) {
  agent.ctx.picker = picker;
  const res = await agent.fetch('/files/pick', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({}),
  });
  return { status: res.status, body: await res.json() };
}

test('several picked files come back as metadata, and only metadata', async (t) => {
  // The dialog does not relax the rule the typed box follows: picking a file
  // attaches its *path*, and the contents are read by the model through the
  // shell, where the approval card and the shellMode ceiling are.
  const agent = await startTestAgent();
  const dir = mkdtempSync(join(tmpdir(), 'aida-pick-'));
  t.after(() => { agent.close(); rmSync(dir, { recursive: true, force: true }); });

  const one = join(dir, 'api.LOG');
  const two = join(dir, 'notes.md');
  writeFileSync(one, 'secretsecret');
  writeFileSync(two, 'x'.repeat(2048));

  const { status, body } = await pickVia(agent, { pick: async () => ({ paths: [one, two] }) });
  assert.equal(status, 200);
  assert.equal(body.files.length, 2);
  assert.deepEqual(body.files.map((f) => f.name), ['api.LOG', 'notes.md']);
  assert.equal(body.files[0].ext, 'log', 'lower-cased, and without the dot');
  assert.equal(body.files[1].bytes, 2048);
  assert.deepEqual(Object.keys(body.files[0]).sort(), ['bytes', 'ext', 'name', 'path']);
  assert.ok(!JSON.stringify(body).includes('secretsecret'), 'no contents, ever');
});

test('a dismissed dialog is an answer, not a failure', async (t) => {
  // Same as a cancelled screen capture and a cancelled element pick. A 502
  // here would put a red error under a box because somebody changed their mind.
  const agent = await startTestAgent();
  t.after(() => agent.close());

  const { status, body } = await pickVia(agent, {
    pick: async () => ({ paths: [], cancelled: 'dismissed' }),
  });
  assert.equal(status, 200);
  assert.equal(body.cancelled, 'dismissed');
  assert.deepEqual(body.files, []);
});

test('the dialog opens where it was left, and remembers only after a file resolves', async (t) => {
  // Attaching a second file from the same folder is the common case by some
  // distance, and a dialog that starts at home every time makes you walk back
  // down the same tree on every attach.
  const agent = await startTestAgent();
  const dir = mkdtempSync(join(tmpdir(), 'aida-pick-'));
  t.after(() => { agent.close(); rmSync(dir, { recursive: true, force: true }); });

  const path = join(dir, 'kept.txt');
  writeFileSync(path, 'x');

  const asked = [];
  const remember = { pick: async (opts) => { asked.push(opts.startIn); return { paths: [path] }; } };

  await pickVia(agent, remember);
  assert.equal(asked[0], null, 'nothing remembered yet, so Windows chooses');
  assert.equal(lastFileDir({ home: agent.ctx.config.home }), dir);

  await pickVia(agent, remember);
  assert.equal(asked[1], dir, 'the second dialog opens where the first one was');

  // A dialog that came back with nothing must not move the memory: dismissing
  // is not a statement about where you want to be next time.
  await pickVia(agent, { pick: async () => ({ paths: [], cancelled: 'dismissed' }) });
  assert.equal(lastFileDir({ home: agent.ctx.config.home }), dir);
});

test('one unreadable file does not lose the other three', async (t) => {
  // Silently attaching three of the four you chose is the kind of thing you
  // find out about a turn later, so the one that failed is named.
  const agent = await startTestAgent();
  const dir = mkdtempSync(join(tmpdir(), 'aida-pick-'));
  t.after(() => { agent.close(); rmSync(dir, { recursive: true, force: true }); });

  const good = join(dir, 'here.txt');
  const gone = join(dir, 'not-here.txt');
  writeFileSync(good, 'x');

  const { status, body } = await pickVia(agent, { pick: async () => ({ paths: [good, gone] }) });
  assert.equal(status, 200);
  assert.deepEqual(body.files.map((f) => f.path), [good]);
  assert.equal(body.failed.length, 1);
  assert.equal(body.failed[0].error, 'not_found');
  assert.match(body.failed[0].detail, /not-here\.txt/);
});

test('a machine with no dialog says so as 503, and keeps the typed box honest', async (t) => {
  // 503 rather than 502: nothing failed, the capability is absent, and the
  // panel's answer to the two is different — type the path, or try again.
  const agent = await startTestAgent();
  t.after(() => agent.close());

  const { status, body } = await pickVia(agent, {
    pick: async () => {
      throw Object.assign(new Error('There is no file dialog for linux yet — type the path instead.'), {
        code: 'picker_unsupported',
      });
    },
  });
  assert.equal(status, 503);
  assert.equal(body.error, 'picker_unsupported');
  assert.match(body.detail, /type the path/);

  const busy = await pickVia(agent, {
    pick: async () => { throw Object.assign(new Error('already open'), { code: 'picker_busy' }); },
  });
  assert.equal(busy.status, 502, 'a dialog already on the screen is a failure to retry, not a missing capability');
});

test('the picker refuses before it spawns, and says which thing is missing', () => {
  // Two distinct failures, kept distinct because they send you somewhere
  // different: this platform has no dialog, or it has one and PowerShell is
  // not installed. "Could not open a dialog" covers up which you have.
  const nowhere = createFilePicker({ shells: { found: {} }, platform: 'linux' });
  assert.equal(nowhere.available(), false);
  assert.rejects(nowhere.pick(), (err) => err.code === 'picker_unsupported');

  const noShell = createFilePicker({ shells: { found: {} }, platform: 'win32' });
  assert.equal(noShell.available(), false);
  assert.rejects(noShell.pick(), (err) => err.code === 'no_powershell');

  const ready = createFilePicker({ shells: { found: { powershell: { bin: 'pwsh' } } }, platform: 'win32' });
  assert.equal(ready.available(), true);
});

test('one file comes back as a list, the way four do', () => {
  // ConvertTo-Json unwraps a one-element array into a scalar, so the single
  // pick — which is most picks — arrives as a bare string. The classic way
  // this breaks on the commonest case.
  assert.deepEqual(parseAnswer('{"ok":true,"paths":"C:\\\\one.txt"}').paths, ['C:\\one.txt']);
  assert.deepEqual(parseAnswer('{"ok":true,"paths":["C:\\\\a","C:\\\\b"]}').paths, ['C:\\a', 'C:\\b']);
  assert.deepEqual(parseAnswer('{"ok":true,"cancelled":"dismissed"}'), { paths: [], cancelled: 'dismissed' });

  assert.throws(() => parseAnswer('{"ok":false,"error":"picker_no_sta","detail":"multi-threaded"}'),
    (err) => err.code === 'picker_no_sta');
  // A shell writes its own errors to stdout in some hosts, so an unparseable
  // answer is quoted rather than replaced with a shrug.
  assert.throws(() => parseAnswer('ParserError: something'), (err) => err.code === 'picker_unreadable');
  assert.throws(() => parseAnswer(''), (err) => /answered with nothing/.test(err.message));
});

test('the dialog is asked for on a single-threaded apartment, and notices when it is not', () => {
  // A WinForms dialog on an MTA thread hangs, and from the panel a hang is
  // indistinguishable from somebody leaving the dialog open — no timeout can
  // tell those apart, so the switch is passed and the script checks.
  const args = pickJs.slice(pickJs.indexOf('args: (script, opts)'));
  const list = args.slice(0, args.indexOf('],'));
  assert.ok(list.indexOf("'-STA'") < list.indexOf("'-File'"), '-STA is a host switch, not a script argument');
  assert.match(pickPs1, /GetApartmentState\(\) -ne \[System\.Threading\.ApartmentState\]::STA/);
  assert.match(pickPs1, /picker_no_sta/);

  // Several at once, and a shortcut resolved to what it points at rather than
  // attaching a few hundred bytes of .lnk.
  assert.match(pickPs1, /\$dialog\.Multiselect = \$true/);
  assert.match(pickPs1, /\$dialog\.DereferenceLinks = \$true/);
});

test('no P/Invoke in the dialog script, for the reason capture.ps1 gives', () => {
  // PowerShell with DllImport in it is the shape antivirus signatures are
  // written for, and a script that will not *parse* fails in a way the panel
  // cannot explain. Nothing this file does needs it.
  // The code form, not the word: the comment at the top of the file explains
  // why it is absent, and a test that banned the explanation with it would be
  // asking for the reasoning to be deleted.
  assert.doesNotMatch(pickPs1, /\[DllImport\(/);
  assert.doesNotMatch(pickPs1, /-MemberDefinition/);
});

test('a remembered folder is an absolute directory or it is nothing', async (t) => {
  // A relative path here would be resolved against the agent's working
  // directory, which is not anywhere the user has ever been.
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const home = agent.ctx.config.home;

  assert.equal(lastFileDir({ home }), null, 'nothing recorded is not the home folder');
  assert.throws(() => setLastFileDir('logs', { home }));
  assert.throws(() => setLastFileDir('', { home }));
  setLastFileDir(tmpdir(), { home });
  assert.equal(lastFileDir({ home }), tmpdir());
});

test('remembering the folder does not throw away the rest of panel.json', async (t) => {
  // One file holds everything the panel remembers, so a setter that wrote only
  // its own key would drop the models tab every time somebody attached a file.
  const { setModelsTab, modelsTab, setSubExpanded, subsExpanded } = await import('../src/panel-state.js');
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const home = agent.ctx.config.home;

  setModelsTab('local', { home });
  setSubExpanded('codex', true, { home });
  setLastFileDir(tmpdir(), { home });

  assert.equal(modelsTab({ home }), 'local');
  assert.deepEqual(subsExpanded({ home }), { codex: true });
  assert.equal(lastFileDir({ home }), tmpdir());
});
