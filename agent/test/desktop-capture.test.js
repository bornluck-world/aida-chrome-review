import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createDesktopCapture, MODES } from '../src/desktop/capture.js';
import { startTestAgent } from './helpers.js';

const script = readFileSync(new URL('../src/desktop/capture.ps1', import.meta.url), 'utf8');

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
  assert.match(script, /catch \{\s*Fail 'capture_failed'/);
  // Success is only ever printed after the file is saved.
  assert.ok(script.indexOf('$bitmap.Save(') < script.indexOf('ok = $true\n    width'));
});

test('the drag overlay gets out of the way before the shutter', () => {
  // Otherwise its own 30% tint is in the picture — wrong, and the kind of
  // wrong nobody notices until they wonder why a screenshot looks washed out.
  const region = script.slice(script.indexOf('function Get-Region'), script.indexOf('\ntry {'));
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
  assert.match(script, /DwmGetWindowAttribute\(\$handle, 9,/, 'DWMWA_EXTENDED_FRAME_BOUNDS');
  // With a fallback, because the call fails on a window that is not composited.
  assert.match(script, /GetWindowRect\(\$handle, \[ref\]\$rect\)/);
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

test('a missing PowerShell is a clear answer, not a crash', async () => {
  const capture = createDesktopCapture({ powershell: null });
  await assert.rejects(capture.shot({ mode: 'desktop' }), (err) => {
    assert.equal(err.code, 'no_powershell');
    return true;
  });
});

test('an unknown mode is refused before anything is spawned', async () => {
  const capture = createDesktopCapture({ powershell: { bin: 'pwsh' } });
  await assert.rejects(capture.shot({ mode: 'everything' }), (err) => {
    assert.equal(err.code, 'invalid_request');
    assert.match(err.message, /desktop, monitor, window, region/);
    return true;
  });
  assert.deepEqual(MODES, ['desktop', 'monitor', 'window', 'region']);
});

test('one display comes back as a list, not as an object', async (t) => {
  // PowerShell collapses a one-element array into the element, which is the
  // classic way this breaks on exactly the machines most people have.
  const capture = createDesktopCapture({ powershell: { bin: 'pwsh' } });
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
  assert.match(script, /OpenInputDesktop\(0, \$false, 0x0001\)/);
  assert.match(script, /Fail 'screen_locked'/);
  // Checked before the capture, not after it fails.
  assert.ok(script.indexOf("Fail 'screen_locked'") < script.indexOf('$graphics.CopyFromScreen'));
  // Listing displays reads no pixels, so it still works on a locked machine.
  assert.match(script, /\$Mode -ne 'monitors' -and -not \(Test-ScreenAvailable\)/);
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
