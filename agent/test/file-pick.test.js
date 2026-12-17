import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync, readdirSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { startTestAgent } from './helpers.js';
import { createFilePicker, parseAnswer } from '../src/desktop/pick.js';
import { lastFileDir, setLastFileDir } from '../src/panel-state.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const pickJs = readFileSync(join(HERE, '../src/desktop/pick.js'), 'utf8');
const pickPs1 = readFileSync(join(HERE, '../src/desktop/pick.ps1'), 'utf8');
const capturePs1 = readFileSync(join(HERE, '../src/desktop/capture.ps1'), 'utf8');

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

/* ---------- the macOS arm ---------- */

const pickSh = readFileSync(join(HERE, '../src/desktop/pick.sh'), 'utf8');
const pickApple = readFileSync(join(HERE, '../src/desktop/pick.applescript'), 'utf8');
/**
 * `osascript` is the whole of the macOS dialog, so a machine without it cannot
 * run these — and they say which machine they need rather than passing
 * vacuously on a Linux runner.
 */
const notMac = { skip: process.platform === 'darwin' ? false : 'the macOS file dialog needs osascript' };

test('macOS has an arm of its own, and it names bash rather than PowerShell', () => {
  // The gap this fills was stated in `pick.js`: an entry in PLATFORMS and a
  // script beside pick.ps1. Both failures stay distinct — no arm at all, or an
  // arm whose shell is not installed — because they send you somewhere
  // different, and "could not open a dialog" covers up which you have.
  const ready = createFilePicker({ shells: { found: { bash: { bin: '/bin/bash' } } }, platform: 'darwin' });
  assert.equal(ready.available(), true);

  const noBash = createFilePicker({ shells: { found: {} }, platform: 'darwin' });
  assert.equal(noBash.available(), false);
  assert.rejects(noBash.pick(), (err) => err.code === 'no_bash' && /No bash/.test(err.message));

  // PowerShell missing on a Mac is not the reason a Mac has no dialog.
  assert.rejects(
    createFilePicker({ shells: { found: { powershell: { bin: 'pwsh' } } }, platform: 'darwin' }).pick(),
    (err) => err.code === 'no_bash',
  );
});

test('a missing capability is marked, not enumerated by the route', async (t) => {
  // The route used to name the two codes that mean "this machine cannot". A
  // list is the trap: the next arm adds a code, nobody updates the list, and a
  // missing capability starts reporting as a failure worth retrying.
  for (const [platform, code] of [['linux', 'picker_unsupported'], ['darwin', 'no_bash'], ['win32', 'no_powershell']]) {
    const picker = createFilePicker({ shells: { found: {} }, platform });
    await assert.rejects(picker.pick(), (err) => {
      assert.equal(err.code, code, platform);
      assert.equal(err.absent, true, `${platform} marks the capability absent`);
      return true;
    });
  }

  // And the route reads the mark: 503, the status that leaves the typed box as
  // the thing to use.
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const { status, body } = await pickVia(agent, {
    pick: async () => { throw Object.assign(new Error('nope'), { code: 'no_bash', absent: true }); },
  });
  assert.equal(status, 503);
  assert.equal(body.error, 'no_bash');
});

/**
 * A stand-in for bash that answers with its own argv.
 *
 * The command line is the thing under test, so it is read back from the
 * process that was actually started rather than matched in `pick.js`'s source
 * — a regex over the source would have been satisfied by the code written to
 * satisfy it, and the first attempt at one matched the word `script` in the
 * parameter list and asserted nothing.
 */
function argvEcho(t) {
  const dir = mkdtempSync(join(tmpdir(), 'aida-pick-argv-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, 'fake-shell');
  writeFileSync(bin, [
    '#!/bin/bash',
    "printf '{\"ok\":true,\"paths\":['",
    'sep=',
    'for a in "$@"; do printf \'%s"%s"\' "$sep" "$a"; sep=,; done',
    "printf ']}'",
    '',
  ].join('\n'), { mode: 0o755 });
  return bin;
}

const noBash = { skip: process.platform === 'win32' ? 'bash is the thing being stood in for' : false };

test('the macOS dialog is invoked as bash running pick.sh, switches before the script', noBash, async (t) => {
  const bin = argvEcho(t);
  const picker = createFilePicker({ shells: { found: { bash: { bin } } }, platform: 'darwin' });

  const { paths } = await picker.pick({ startIn: '/Users/x/docs', title: 'Attach files' });

  // `--noprofile --norc` before the script, the way capture.js runs capture.sh:
  // a dialog that depended on somebody's dotfiles would work on the machine it
  // was written on and nowhere else.
  assert.deepEqual(paths.slice(0, 2), ['--noprofile', '--norc']);
  assert.match(paths[2], /pick\.sh$/, 'and then the script itself');
  assert.deepEqual(paths.slice(3), ['--start-in', '/Users/x/docs', '--title', 'Attach files']);

  // Omitted when there is none, rather than passed empty — a bare `--start-in`
  // would swallow `--title` as its value and the dialog would lose its name.
  const plain = await picker.pick({ title: 'Attach files' });
  assert.deepEqual(plain.paths.slice(3), ['--title', 'Attach files']);
});

test('the dialog takes its arguments through argv, never through the script text', () => {
  // A folder called `" & do shell script "` is a name somebody is allowed to
  // give a folder. Built into the AppleScript's source it would be a command;
  // passed as an argument it is a string.
  assert.match(pickSh, /osascript "\$HERE\/pick\.applescript" "\$TITLE" "\$START_IN"/);
  assert.match(pickApple, /on run argv/);
  assert.doesNotMatch(pickSh, /osascript -e/, 'no source assembled around a variable');

  // A start folder that has gone is dropped rather than failing the open, the
  // same check pick.ps1 makes with Test-Path.
  assert.match(pickSh, /! -d "\$START_IN"/);
});

test('the dialog script answers, never throws, and says when it has nothing to run', notMac, () => {
  // The contract pick.js parses: one line of JSON, and a failure reported
  // rather than signalled by an exit code. Driven for real — `pick.sh` without
  // its AppleScript beside it is the one failure reachable without a person.
  const alone = mkdtempSync(join(tmpdir(), 'aida-pick-sh-'));
  try {
    writeFileSync(join(alone, 'pick.sh'), pickSh);
    const out = execFileSync('/bin/bash', ['--noprofile', '--norc', join(alone, 'pick.sh'), '--title', 'x'], {
      encoding: 'utf8',
      timeout: 15_000,
    });
    const answer = JSON.parse(out);
    assert.equal(answer.ok, false);
    assert.equal(answer.error, 'picker_script_missing');
    // And `pick.js` turns that into a named error rather than a shrug.
    assert.throws(() => parseAnswer(out), (err) => err.code === 'picker_script_missing');
  } finally {
    rmSync(alone, { recursive: true, force: true });
  }
});

test('a hostile filename survives the trip out of AppleScript intact', notMac, () => {
  // The reason the JSON is built in AppleScript rather than by splitting lines
  // in bash: a macOS filename may contain a newline, and a path is exactly the
  // string that has to arrive whole. A quote and a backslash are legal too.
  //
  // The real handler, compiled from the real file — a copy of `esc` in here
  // would keep passing after that file changed its mind.
  const out = mkdtempSync(join(tmpdir(), 'aida-pick-osa-'));
  try {
    const compiled = join(out, 'pick.scpt');
    execFileSync('/usr/bin/osacompile', ['-o', compiled, join(HERE, '../src/desktop/pick.applescript')]);

    const hostile = '/Users/x/we"ird\nna\\me\ttab 报告 café 🚀.txt';
    const json = execFileSync('/usr/bin/osascript', [
      '-e', `set s to load script POSIX file ${JSON.stringify(compiled)}`,
      '-e', 'on encode(s, p)\nreturn "{\\"ok\\":true,\\"paths\\":[\\"" & (s\'s esc(p)) & "\\"]}"\nend encode',
      '-e', `encode(s, ${JSON.stringify(hostile)})`,
    ], { encoding: 'utf8' }).trim();

    assert.deepEqual(parseAnswer(json).paths, [hostile], 'out and back with every byte of the name');
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test('a dialog nobody answers is closed with everything it spawned', notMac, async (t) => {
  // The comment this replaces said killing the process closed the window with
  // it. True on Windows, where the dialog *is* the PowerShell process. Off
  // Windows it is a grandchild — bash spawns osascript and waits on it — so
  // signalling bash left both running, reparented to init, with whatever they
  // held still on screen. Measured after a real five-minute timeout, twice.
  const dir = mkdtempSync(join(tmpdir(), 'aida-pick-tree-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  // A shell that spawns a grandchild and waits forever, the shape `pick.sh`
  // has. The grandchild leaves a mark, so the test can see whether it outlived
  // the kill rather than trusting that it did not.
  const marker = join(dir, 'grandchild-was-still-running');
  const bin = join(dir, 'slow-shell');
  writeFileSync(bin, [
    '#!/bin/bash',
    `( sleep 3; touch ${JSON.stringify(marker)} ) &`,
    'while true; do sleep 1; done',
    '',
  ].join('\n'), { mode: 0o755 });

  const picker = createFilePicker({
    shells: { found: { bash: { bin } } },
    platform: 'darwin',
    // The same code path with the clock moved. Five real minutes is not a test.
    timeoutMs: 700,
  });

  await assert.rejects(picker.pick(), (err) => err.code === 'picker_timeout');
  await new Promise((r) => setTimeout(r, 3500));
  assert.equal(existsSync(marker), false, 'the grandchild went with the shell it was under');

  // And the shipped deadline is still the one the comment describes.
  assert.match(pickJs, /const PICK_TIMEOUT_MS = 5 \* 60_000;/);
});

/**
 * The real pick.sh, beside a stand-in pick.applescript that answers without
 * putting anything on screen, and the app built into a throwaway cache. `-g -j`
 * launches it without taking the front from whoever runs the tests.
 */
function appPicker(t, body, { timeoutMs } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'aida-pick-app-'));
  const cache = join(dir, 'cache');
  const pidMark = join(dir, 'app.pid');
  const saved = { cache: process.env.AIDA_PICK_CACHE, flags: process.env.AIDA_PICK_OPEN_FLAGS };
  process.env.AIDA_PICK_CACHE = cache;
  process.env.AIDA_PICK_OPEN_FLAGS = '-g -j';
  t.after(() => {
    for (const [key, value] of [['AIDA_PICK_CACHE', saved.cache], ['AIDA_PICK_OPEN_FLAGS', saved.flags]]) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  });
  writeFileSync(join(dir, 'pick.sh'), pickSh);
  const script = (text) => writeFileSync(join(dir, 'pick.applescript'), [
    'on run argv',
    '  set answerPath to system attribute "AIDA_PICK_OUT"',
    // Run by the osascript fallback there is no answer path; nothing to write.
    '  if answerPath is "" then return "{\\"ok\\":false,\\"error\\":\\"not_the_app\\"}"',
    `  do shell script "echo $PPID > " & quoted form of (answerPath & ".pid") & "; echo $PPID > " & quoted form of ${JSON.stringify(pidMark)}`,
    text,
    'end run',
    '',
  ].join('\n'));
  script(body);
  // pick.js names the real pick.sh; this stand-in for bash runs the copy in
  // `dir` instead. `exec`, so the process the picker signals is the script.
  const bin = join(dir, 'bash');
  writeFileSync(bin, `#!/bin/bash\nshift 3\nexec /bin/bash --noprofile --norc ${JSON.stringify(join(dir, 'pick.sh'))} "$@"\n`, { mode: 0o755 });
  const pickerFor = (ms) => createFilePicker({ shells: { found: { bash: { bin } } }, platform: 'darwin', timeoutMs: ms });
  return { cache, pidMark, picker: pickerFor(timeoutMs), pickerFor, script };
}

// Each builds and launches a real app through LaunchServices: about 3 s and
// 4 s alone, past the suite's 15 s under full-suite load (CHECKLIST). The time
// is the machine's, not the code's, so they get room of their own.
const appTest = { ...notMac, timeout: 90_000 };

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test('on macOS the dialog is asked by an app of its own, built once and rebuilt when the script changes', appTest, async (t) => {
  // Run by osascript the dialog opened behind the browser; asked by the Finder
  // it came forward only once an Automation permission was granted. An app
  // launched by `open` is brought to the front by LaunchServices, and the
  // dialog is its own. The arguments reach it in the environment.
  const { cache, picker, script } = appPicker(t, [
    '  set answer to "{\\"ok\\":true,\\"paths\\":[\\"" & (system attribute "AIDA_PICK_TITLE") & "\\",\\"" & (system attribute "AIDA_PICK_START") & "\\"]}"',
    '  do shell script "printf %s " & quoted form of answer & " > " & quoted form of answerPath',
  ].join('\n'));

  const start = mkdtempSync(join(tmpdir(), 'aida-pick-start-'));
  t.after(() => rmSync(start, { recursive: true, force: true }));
  const { paths } = await picker.pick({ startIn: start, title: 'Attach files' });
  assert.deepEqual(paths, ['Attach files', start], 'the title and the folder, through --env');

  const built = readdirSync(cache).filter((n) => n.startsWith('pick-'));
  assert.equal(built.length, 1);
  assert.ok(existsSync(join(cache, built[0], 'AIDA Files.app')));
  const first = statSync(join(cache, built[0])).mtimeMs;

  // The same script: the same app, not built again.
  await picker.pick({ title: 'Attach files' });
  assert.equal(statSync(join(cache, built[0])).mtimeMs, first);

  // An edited script is a new app, and the old one is gone.
  script('  do shell script "printf %s " & quoted form of "{\\"ok\\":true,\\"paths\\":[\\"/edited\\"]}" & " > " & quoted form of answerPath');
  assert.deepEqual((await picker.pick({ title: 'x' })).paths, ['/edited']);
  const now = readdirSync(cache).filter((n) => n.startsWith('pick-'));
  assert.equal(now.length, 1);
  assert.notEqual(now[0], built[0]);
});

test('a dialog nobody answers closes the app, which no tree kill reaches', appTest, async (t) => {
  // `open` starts the app, so it is launchd's child and not the script's. The
  // picker sends TERM first; the script closes the app by the pid it wrote.
  // Under full-suite load the app took about 7 s to be built and launched, and
  // a 4 s deadline closed it before it had written its pid. So a first pick
  // builds it and answers, and the deadline for the one that waits is twice
  // what that took: more than a launch alone needs, and still 4 s on an idle
  // machine. The hold file makes the same app, not rebuilt, wait.
  const hold = join(mkdtempSync(join(tmpdir(), 'aida-pick-hold-')), 'hold');
  t.after(() => rmSync(dirname(hold), { recursive: true, force: true }));
  const { pidMark, picker: warm, pickerFor } = appPicker(t, [
    `  if (do shell script "test -e " & quoted form of ${JSON.stringify(hold)} & " && echo held || echo free") is "held" then`,
    '    delay 60',
    '  else',
    '    do shell script "printf %s " & quoted form of "{\\"ok\\":true,\\"paths\\":[\\"/warm\\"]}" & " > " & quoted form of answerPath',
    '  end if',
  ].join('\n'), { timeoutMs: 45_000 });
  const started = Date.now();
  assert.deepEqual((await warm.pick({ title: 'x' })).paths, ['/warm']);
  const deadline = Math.min(30_000, Math.max(4_000, 2 * (Date.now() - started)));
  rmSync(pidMark, { force: true });
  writeFileSync(hold, '');

  await assert.rejects(pickerFor(deadline).pick({ title: 'x' }), (err) => err.code === 'picker_timeout');
  const pid = Number(readFileSync(pidMark, 'utf8').trim());
  assert.ok(pid > 0);
  for (let i = 0; i < 30 && alive(pid); i += 1) await new Promise((r) => setTimeout(r, 100));
  assert.equal(alive(pid), false, 'the app went with the dialog');
});

test('D651: a folder with a Chinese name opens the dialog there, and comes back whole', appTest, async (t) => {
  // The shipped script in the real app, with only the dialog itself replaced:
  // it answers with the folder it was told to start in, as a picked file would
  // be. `as alias` fails on a path that is not there, which is what the
  // garbled name was.
  const { pidMark, picker } = appPicker(t, '');
  const shipped = pickApple.replace(/on chooseHere\([\s\S]*?end chooseHere/, 'on chooseHere(thePrompt, startIn)\n  return {(POSIX file startIn) as alias}\nend chooseHere');
  assert.notEqual(shipped, pickApple);
  writeFileSync(join(dirname(pidMark), 'pick.applescript'), shipped);
  const start = join(mkdtempSync(join(tmpdir(), 'aida-pick-zh-')), '中文 资料夹 🚀');
  t.after(() => rmSync(dirname(start), { recursive: true, force: true }));
  mkdirSync(start);
  const { paths } = await picker.pick({ startIn: start, title: '附件' });
  assert.equal(paths.length, 1);
  // /var is a link to /private/var, and an alias is resolved.
  assert.ok(paths[0].normalize('NFC').endsWith(`${start}/`), paths[0]);
});

test('D651: an answer split inside a Chinese letter is put back together', noBash, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'aida-pick-split-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const json = Buffer.from('{"ok":true,"paths":["/Users/x/报告.txt"]}');
  const cut = json.indexOf(Buffer.from('报')) + 1;
  writeFileSync(join(dir, 'a'), json.subarray(0, cut));
  writeFileSync(join(dir, 'b'), json.subarray(cut));
  const bin = join(dir, 'bash');
  writeFileSync(bin, `#!/bin/bash\ncat ${JSON.stringify(join(dir, 'a'))}\nsleep 0.3\ncat ${JSON.stringify(join(dir, 'b'))}\n`, { mode: 0o755 });
  const picker = createFilePicker({ shells: { found: { bash: { bin } } }, platform: 'darwin' });
  assert.deepEqual((await picker.pick()).paths, ['/Users/x/报告.txt']);
});

test('D651: the Windows scripts answer in ASCII alone, so no code page can lose a letter', () => {
  for (const [name, text] of [['pick.ps1', pickPs1], ['capture.ps1', capturePs1]]) {
    assert.match(text, /function ConvertTo-AsciiJson\(\$value\) \{[\s\S]*?\[regex\]::Replace\(\$json, '\[\^\\x00-\\x7e\]', \{ param\(\$m\) '\\u\{0:x4\}' -f \[int\]\$m\.Value\[0\] \}\)/, name);
    const writes = text.split('\n').filter((l) => l.includes('[Console]::Out.Write('));
    assert.ok(writes.length > 0);
    for (const line of writes) assert.match(line, /ConvertTo-AsciiJson/, `${name}: ${line.trim()}`);
  }
});

test('D651: on Windows, a Chinese path through the real function', { skip: process.platform !== 'win32' }, () => {
  // The machine's own code page, whatever it is: no output encoding is set.
  const fn = /function ConvertTo-AsciiJson[\s\S]*?\n\}/.exec(pickPs1)[0];
  const path = 'C:\\资料\\报告 café 🚀.txt';
  const command = `${fn}\n$p = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(path).toString('base64')}'))\n[Console]::Out.Write((ConvertTo-AsciiJson @{ ok = $true; paths = @($p) }))`;
  const out = execFileSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64')], { encoding: 'utf8' });
  assert.match(out, /^[\x20-\x7e\s]+$/);
  assert.deepEqual(parseAnswer(out.trim()).paths, [path]);
});

test('the real script reads the app\'s environment before argv, and takes the front', () => {
  // In the app there is no argv, and reading it fails — so the environment is
  // checked first, and only osascript reaches `item 1 of argv`.
  const run = pickApple.slice(pickApple.indexOf('on run argv'));
  assert.ok(run.indexOf('system attribute "AIDA_PICK_OUT"') < run.indexOf('item 1 of argv'));
  const app = pickApple.slice(pickApple.indexOf('on runAsApp'), pickApple.indexOf('end runAsApp'));
  assert.match(app, /echo \$PPID > /, 'its pid, for the script to close it by');
  assert.match(app, /\n  activate\n/);
  assert.match(app, /answerFor\(.*, false\)/, 'asked by the app itself, not handed to the Finder');
  // And the script launches it, keeping osascript only as what is left.
  assert.match(pickSh, /open -n -W/);
  assert.ok(pickSh.indexOf('open -n -W') < pickSh.indexOf('osascript "$HERE/pick.applescript"'));
});

test('on Windows the dialog opens on the pointer\'s screen, and asks for the foreground with Alt only when refused', () => {
  assert.match(pickPs1, /\$owner\.StartPosition = \[System\.Windows\.Forms\.FormStartPosition\]::Manual/);
  assert.match(pickPs1, /\$owner\.Location = \[System\.Windows\.Forms\.Cursor\]::Position/);
  const front = pickPs1.slice(pickPs1.indexOf('function Request-Front'));
  const check = front.indexOf('if ([System.Windows.Forms.Form]::ActiveForm) { return }');
  assert.ok(check > 0 && check < front.indexOf("SendKeys('%')"), 'the tap only after Activate did not take');
  assert.ok(pickPs1.indexOf('Request-Front $owner') < pickPs1.indexOf('ShowDialog($owner)'));
});
