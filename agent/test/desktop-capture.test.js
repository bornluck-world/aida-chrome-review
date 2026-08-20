import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createDesktopCapture, MODES } from '../src/desktop/capture.js';
import { startTestAgent, fakeShells, NO_SHELLS } from './helpers.js';

const script = readFileSync(new URL('../src/desktop/capture.ps1', import.meta.url), 'utf8');
const shScript = readFileSync(new URL('../src/desktop/capture.sh', import.meta.url), 'utf8');

/** The shell each platform's capture script is written for. */
const CAPTURE_SHELL = { win32: 'powershell', darwin: 'bash' }[process.platform] ?? null;

test('a screen capture is a panel action and never a tool', async (t) => {
  // A desktop shot takes in whatever is visible — other windows, a password
  // manager, a notification. It happens because a person pressed a button. A
  // model that wants one still has to ask for the shell, where the approval
  // card is.
  const agent = await startTestAgent();
  t.after(() => agent.close());

  const tools = readFileSync(new URL('../src/routes/chat.js', import.meta.url), 'utf8');
  assert.ok(!tools.includes('desktop'), 'the chat route knows nothing about screen capture');
  const shellTool = readFileSync(new URL('../src/tools/shell-tool.js', import.meta.url), 'utf8');
  assert.ok(!shellTool.includes('desktop'), 'and neither does the tool definition');
});

test('the script reports every failure instead of claiming success', () => {
  // The first version let a non-terminating CopyFromScreen error through and
  // still printed ok:true — the panel then attaches a file that was never
  // written, and the model describes nothing.
  assert.match(script, /\$ErrorActionPreference = 'Stop'/);
  assert.match(script, /function Fail\(/);
  assert.match(script, /Fail 'capture_failed' \$_\.Exception\.Message/);
  // Success is only ever printed after the file is saved.
  // Newline-agnostic: this file is CRLF on Windows and LF in the repo.
  assert.ok(script.indexOf('$bitmap.Save(') < script.search(/ok = \$true\s+width/));
});

test('the drag overlay gets out of the way before the shutter', () => {
  // Otherwise its own 30% tint is in the picture — wrong, and the kind of
  // wrong nobody notices until they wonder why a screenshot looks washed out.
  // Sliced to the monitors block, not to the next `try {` — the DPI call at
  // the top of the file is a column-zero `try` and made this slice empty.
  const region = script.slice(script.indexOf('function Get-Region'), script.indexOf("if ($Mode -eq 'monitors')"));
  assert.ok(region.indexOf('$form.Dispose()') < region.indexOf('Start-Sleep -Milliseconds 250'),
    'the form goes before the wait, and the wait before the capture');
  // Escape and a click-without-drag both cancel, as the browser's drag does.
  assert.match(region, /Keys\]::Escape.*'escape'/s);
  assert.match(region, /\$w -lt 8 -or \$h -lt 8.*'too_small'/s);
  // And nobody is coming: an overlay left on somebody's screen is worse than a
  // cancelled capture.
  assert.match(region, /'timeout'/);
});

test('a window is measured by its visible frame, not its resize border', () => {
  // Windows 10 and 11 draw an invisible border outside the frame, so
  // GetWindowRect puts a rim of whatever is behind the window in the picture.
  assert.match(script, /AutomationElement\]::FocusedElement/);
  assert.match(script, /ControlType\]::Window/, 'walked up from the focused control to its window');
  assert.match(script, /Current\.BoundingRectangle/, 'the visible frame, not the resize border');
});

test('the image travels as a file, not down a pipe', () => {
  // A full-screen PNG is a megabyte or two and the shell runner caps output on
  // purpose, so the script writes the file and prints only where it went.
  const js = readFileSync(new URL('../src/desktop/capture.js', import.meta.url), 'utf8');
  assert.match(js, /readFile\(answer\.path\)/);
  // And it is deleted whatever happened: a picture of somebody's screen must
  // not be left behind because a read threw.
  assert.match(js, /\} finally \{[\s\S]*unlink\(answer\.path\)/);
});

test('a missing shell is a clear answer, not a crash', async () => {
  // Two distinct refusals, and they send you somewhere different: Windows keeps
  // `no_powershell` because the panel already maps that code to a sentence.
  const win = createDesktopCapture({ shells: NO_SHELLS, platform: 'win32' });
  await assert.rejects(win.shot({ mode: 'desktop' }), (err) => {
    assert.equal(err.code, 'no_powershell');
    return true;
  });

  const mac = createDesktopCapture({ shells: NO_SHELLS, platform: 'darwin' });
  await assert.rejects(mac.shot({ mode: 'desktop' }), (err) => {
    assert.equal(err.code, 'no_capture_shell');
    assert.match(err.message, /bash/);
    return true;
  });
});

test('an operating system with no capture script says so, rather than failing', async () => {
  // Distinct from "the shell is missing" on purpose. One is fixable by
  // installing something; the other is a capability that was never written, and
  // reporting them alike sends someone hunting for a shell that would not help.
  const capture = createDesktopCapture({ shells: fakeShells(['bash']), platform: 'linux' });
  await assert.rejects(capture.monitors(), (err) => {
    assert.equal(err.code, 'capture_unsupported');
    assert.match(err.message, /linux/);
    // And it says what still works, because the browser capture is unaffected.
    assert.match(err.message, /debug port/);
    return true;
  });
});

test('an unknown mode is refused before anything is spawned', async () => {
  const capture = createDesktopCapture({ shells: fakeShells(['powershell']), platform: 'win32' });
  await assert.rejects(capture.shot({ mode: 'everything' }), (err) => {
    assert.equal(err.code, 'invalid_request');
    assert.match(err.message, /desktop, monitor, window, region/);
    return true;
  });
  assert.deepEqual(MODES, ['desktop', 'monitor', 'window', 'region']);
});

test('one display comes back as a list, not as an object', async (t) => {
  // PowerShell collapses a one-element array into the element, which is the
  // classic way this breaks on exactly the machines most people have. The macOS
  // script builds its JSON by hand and cannot do that, so this also pins that
  // the two scripts answer in the same shape.
  //
  // Runs the real script for whichever platform this is. `monitors` reads no
  // pixels — it is the one mode that is safe to run in a test suite, and the
  // one that still answers on a locked machine.
  if (!CAPTURE_SHELL) return t.skip(`no capture script for ${process.platform}`);
  const shells = (await import('../src/shell/resolve.js')).resolveShells();
  if (!shells.found[CAPTURE_SHELL]) return t.skip(`no ${CAPTURE_SHELL} on this machine`);

  const capture = createDesktopCapture({ shells });
  const { monitors } = await capture.monitors();
  assert.ok(Array.isArray(monitors), 'always an array');
  assert.ok(monitors.length >= 1);
  assert.ok(Number.isInteger(monitors[0].width) && monitors[0].width > 0);
});

test('the route refuses a bad mode and a bad monitor', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const post = async (body) => {
    const res = await agent.fetch('/desktop/shot', {
      method: 'POST',
      headers: { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  assert.equal((await post({ mode: 'everything' })).status, 400);
  assert.equal((await post({ mode: 'monitor', monitor: -1 })).status, 400);
  assert.equal((await post({ mode: 'monitor', monitor: 1.5 })).status, 400);

  const unauth = await agent.fetch('/desktop/shot', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mode: 'desktop' }),
  });
  assert.equal(unauth.status, 401, 'a screen capture needs the token like everything else');
});

test('a locked screen says so instead of failing inside GDI', () => {
  // A locked workstation and a disconnected remote session both fail deep in
  // CopyFromScreen with "The handle is invalid", which says nothing about the
  // cause and reads like a bug. OpenInputDesktop is the honest test: it costs
  // nothing and fails for the same reason the capture would.
  assert.match(script, /function Test-ScreenAvailable/);
  assert.match(script, /Get-Process -Name LogonUI/);
  assert.match(script, /Fail 'screen_locked'/);
  // Checked before the capture, not after it fails.
  assert.ok(script.indexOf("Fail 'screen_locked'") < script.indexOf('$graphics.CopyFromScreen'));
  // And a disconnected session has no lock screen, so the GDI failure maps
  // back to the same answer.
  assert.match(script, /handle is invalid/);
});

test('what the script prints is plain ASCII', () => {
  // PowerShell hands stdout back in the console's encoding, and an em dash
  // came through as a replacement character the first time. Comments can say
  // what they like; anything the user reads has to survive the trip.
  // Block comments first, then line comments: prose may say what it likes.
  const blockless = script.replace(/<#[^]*?#>/g, (b) => b.replace(/[^\n]/g, ' '));
  for (const [i, line] of blockless.split('\n').entries()) {
    const code = line.replace(/#.*$/, '');
    if (!/['\"]/.test(code)) continue;
    const bad = [...code].find((c) => c.charCodeAt(0) > 127);
    assert.equal(bad, undefined, `line ${i + 1} has ${JSON.stringify(bad)}: ${code.trim().slice(0, 70)}`);
  }
});

test('the capture script carries no P/Invoke, and that is load-bearing', () => {
  // Windows Defender matches `Add-Type` + DllImport("user32.dll") beside
  // CopyFromScreen as HackTool:PowerShell/EmpireGetScreenshot.B and refuses to
  // parse the file — so nothing runs and the panel shows a ParserError about a
  // file the user did not write. Measured: removing the DPI call, the overlay,
  // the window mode or the lock check each left it blocked; removing every
  // DllImport cleared it.
  // The prose above explains why there is none, so the check is on code only.
  const code = script.replace(/<#[^]*?#>/g, '').replace(/^\s*#.*$/gm, '');
  assert.ok(!code.includes('DllImport'), 'a single DllImport is enough to get the file blocked');
  assert.ok(!code.includes('Add-Type -TypeDefinition'), 'and inline C# is how one gets in');
  // The managed replacements for what P/Invoke was doing.
  assert.match(script, /SetHighDpiMode/);
  assert.match(script, /Get-Process -Name LogonUI/);
  assert.match(script, /UIAutomationClient/);
});

test('a blocked script is reported as blocked, not as a syntax error', () => {
  // It arrives as a PowerShell ParserError, which tells the user their syntax
  // is wrong about a file they did not write and cannot fix.
  const js = readFileSync(new URL('../src/desktop/capture.js', import.meta.url), 'utf8');
  assert.match(js, /const BLOCKED = /);
  assert.match(js, /code: 'capture_blocked'/);
  // Checked on stderr *and* stdout: PowerShell hosts differ on where they put
  // a parser error.
  assert.match(js, /BLOCKED\.test\(noise\) \|\| BLOCKED\.test\(String\(stdout\)\)/);
  // The panel says what happened rather than showing the raw error.
  const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
  assert.match(panelJs, /capture_blocked: 'Your antivirus blocked/);
  // And nothing anywhere suggests an antivirus exclusion: that is a permanent
  // hole in somebody's defences, opened on behalf of a screenshot button.
  for (const [name, text] of [['capture.js', js], ['capture.ps1', script], ['panel.js', panelJs]]) {
    assert.ok(!/add an exclusion|Add-MpPreference|ExclusionPath/i.test(text), `${name} must not recommend an exclusion`);
  }
});

test('an attachment is named by Node, which already knows the mode', () => {
  // Every string the script does not carry is one that cannot push it back
  // over an antivirus similarity threshold — and naming needs nothing the
  // caller does not already have. The window title is the exception, because
  // only the script can see it.
  const js = readFileSync(new URL('../src/desktop/capture.js', import.meta.url), 'utf8');
  assert.match(js, /monitor: `display \$\{monitor \+ 1\}`/);
  assert.match(js, /window: answer\.title \|\| 'window'/);
  assert.ok(!script.includes("label = 'desktop'"), 'the script no longer names anything but the window');
});


test('the macOS script answers in the same shape as the Windows one', () => {
  // One contract, two scripts: `capture.js` parses both and cannot tell which
  // one answered. Every branch has to print JSON and exit 0 — a script that
  // exits non-zero with nothing on stdout is reported as "capture failed",
  // which loses the reason it had.
  assert.match(shScript, /fail\(\) \{[\s\S]*"ok":false[\s\S]*exit 0/);
  assert.match(shScript, /cancelled\(\) \{[\s\S]*"ok":true,"cancelled"[\s\S]*exit 0/);
  assert.match(shScript, /"ok":true,"monitors":/);
  assert.match(shScript, /"ok":true,"width":/);
});

test('the macOS script is bash 3.2, because that is what macOS ships', () => {
  // A capture script that needs a newer bash is one that fails on the machine
  // it was written for. These are the 4.x-only constructs that would.
  assert.ok(!/declare -A/.test(shScript), 'no associative arrays');
  assert.ok(!/\$\{[A-Za-z_]+,,\}|\$\{[A-Za-z_]+\^\^\}/.test(shScript), 'no case conversion');
  assert.ok(!/\bmapfile\b|\breadarray\b/.test(shScript), 'no mapfile');
  assert.match(shScript, /^#!\/usr\/bin\/env bash/);
});

test('a region drag is mouse selection only, and an interactive capture has an end', () => {
  // Without `-s`, space toggles into window selection — so a drag meant to be a
  // region comes back as somebody's whole window, captured successfully. That
  // is the wrong picture rather than a failure, which is the worse outcome.
  assert.match(shScript, /region\)[\s\S]*ARGS="-x -i -s"/);
  // And nobody is coming: a crosshair left on a stranger's screen is worse than
  // a cancelled capture. Same reasoning as the Windows overlay's own timeout.
  assert.match(shScript, /waited" -ge "\$TIMEOUT"[\s\S]*cancelled timeout/);
  // The shutter is silenced in every mode — a capture the panel took on
  // somebody's behalf should not announce itself across the room.
  assert.ok(!/ARGS="(?!-x)/.test(shScript), 'every mode passes -x');
});

test('the display index is converted once, next to the flag it belongs to', () => {
  // `screencapture -D` is 1-based and the rest of AIDA counts from zero. An
  // off-by-one here is a photograph of the wrong screen, taken successfully.
  assert.match(shScript, /-D \$\(\(MONITOR \+ 1\)\)/);
});
