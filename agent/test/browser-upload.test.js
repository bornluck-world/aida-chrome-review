import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { uploadFiles, resolveUploads, attachToPage, dismissDialogs, evaluateIn, parseUploadArgs } from '../../cdp/cdp.mjs';

/** The visibility check every attach starts with (bringToFront): a page in front says so. */
const shown = (method, params) => method === 'Runtime.evaluate' && params?.expression === 'document.visibilityState';
const SHOWN = { result: { value: 'visible', type: 'string' } };

const HERE = dirname(fileURLToPath(import.meta.url));
const ME = fileURLToPath(import.meta.url);
const dismissPs1 = readFileSync(join(HERE, '../../cdp/dismiss-dialog.ps1'), 'utf8');

/**
 * The script with its header block removed.
 *
 * A "this file must not contain X" test and a header explaining *why* X is
 * absent cannot both read the whole file — D205 hit this once with DllImport
 * and narrowing the pattern only moved the problem, because the next
 * explanation quoted the narrowed form too. Banning a thing in the code and
 * discussing it in the prose are different questions, so they get different
 * text.
 */
const dismissCode = dismissPs1.replace(/^<#[\s\S]*?#>/, '');

/**
 * A page that behaves the way Chrome 152 really did, measured against a page
 * carrying a plain input, a hidden one behind a styled button, and one built
 * only when the button is clicked:
 *
 *   - `Page.setInterceptFileChooserDialog` makes the dialog never appear, and
 *     `Page.fileChooserOpened` arrives in its place carrying `backendNodeId`;
 *   - without it, a click that carries user activation opens a real Windows
 *     dialog that no protocol command can close.
 */
function fakeSession({
  targets = [{ targetId: 'T1', type: 'page', url: 'https://example.com/upload', title: 'upload' }],
  node = 7,
  backendNodeId = 42,
  chooserOnClick = true,
  clickFinds = true,
} = {}) {
  const handlers = new Map();
  const sent = [];
  const session = {
    sent,
    closed: false,
    close() { this.closed = true; },
    on(method, fn) {
      if (!handlers.has(method)) handlers.set(method, []);
      handlers.get(method).push(fn);
    },
    off(method, fn) {
      const list = handlers.get(method) ?? [];
      const at = list.indexOf(fn);
      if (at !== -1) list.splice(at, 1);
    },
    listeners(method) { return (handlers.get(method) ?? []).length; },
    emit(method, params) { (handlers.get(method) ?? []).forEach((fn) => fn(params)); },
    async send(method, params = {}, sessionId) {
      if (shown(method, params)) return SHOWN;
      sent.push({ method, params, sessionId });
      if (method === 'Target.getTargets') return { targetInfos: targets };
      if (method === 'Target.attachToTarget') return { sessionId: `s-${params.targetId}` };
      if (method === 'DOM.getDocument') return { root: { nodeId: 1 } };
      if (method === 'DOM.querySelector') return { nodeId: node };
      if (method === 'Runtime.evaluate') {
        // The chooser event beats the click's own reply back, which is why the
        // listener has to be installed before the click is sent.
        if (chooserOnClick && clickFinds) {
          queueMicrotask(() => session.emit('Page.fileChooserOpened', { backendNodeId }));
        }
        return { result: { value: clickFinds ? 'clicked' : 'missing' } };
      }
      return {};
    },
  };
  return session;
}

const connectTo = (session) => async () => session;

test('a relative path becomes absolute, and a path with nothing behind it is named', () => {
  // Chrome takes these paths as given and does not check them: a typo attaches
  // a file the page believes in and cannot read, and the failure surfaces as
  // the site's own upload error a step later, looking like the site is broken.
  const [resolved] = resolveUploads(['agent/test/browser-upload.test.js'].map(() => ME));
  assert.equal(resolved, ME);

  const relative = resolveUploads(['package.json']);
  assert.ok(relative[0].includes('package.json'));
  assert.notEqual(relative[0], 'package.json', 'resolved against the working directory');

  assert.throws(() => resolveUploads([join(tmpdir(), 'definitely-not-here-9f2.txt')]), /no file at/);
  assert.throws(() => resolveUploads([]), /at least one file path/);

  const dir = mkdtempSync(join(tmpdir(), 'aida-upload-'));
  try {
    assert.throws(() => resolveUploads([dir]), /is a folder/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a named input gets its files with no dialog and no click', async () => {
  // The cheapest route, and it works on a hidden input — which most of them
  // are, sitting behind a styled button.
  const session = fakeSession();
  const done = await uploadFiles('upload', [ME], { selector: '#plain', connect: connectTo(session) });

  const set = session.sent.find((c) => c.method === 'DOM.setFileInputFiles');
  assert.ok(set, 'the files are set through DOM, not through an expression');
  assert.deepEqual(set.params.files, [ME]);
  assert.equal(set.params.nodeId, 7);
  assert.equal(set.params.backendNodeId, undefined);
  assert.equal(done.via, 'selector');

  // `input.value = path` is forbidden by the HTML spec, so nothing here may
  // try to do this by evaluating an expression in the page.
  assert.equal(session.sent.some((c) => c.method === 'Runtime.evaluate'), false);
  assert.equal(session.closed, true, 'the socket is released');
});

test('a click that opens a chooser has the files put into it, dialog never shown', async () => {
  // The only route for an input built on demand by the click, one inside a
  // closed shadow root, or a site calling showOpenFilePicker() — none of which
  // a selector can reach.
  const session = fakeSession({ backendNodeId: 6 });
  const done = await uploadFiles('upload', [ME], { selector: null, click: '#attach', connect: connectTo(session) });

  const intercept = session.sent.find((c) => c.method === 'Page.setInterceptFileChooserDialog');
  assert.ok(intercept?.params.enabled, 'the dialog is prevented, not closed afterwards');

  const set = session.sent.find((c) => c.method === 'DOM.setFileInputFiles');
  assert.equal(set.params.backendNodeId, 6, 'the node the chooser named, not one we looked up');
  assert.equal(set.params.nodeId, undefined);
  assert.equal(done.via, 'click');

  assert.equal(session.listeners('Page.fileChooserOpened'), 0, 'the subscription is dropped afterwards');
});

test('a click that opens no chooser says so instead of hanging', async () => {
  // A selector that matched the wrong element. Waiting for a socket timeout
  // would report this as the browser being unreachable, which sends whoever
  // reads it to entirely the wrong place.
  const session = fakeSession({ chooserOnClick: false });
  await assert.rejects(
    uploadFiles('upload', [ME], { click: '#wrong', connect: connectTo(session), chooserWaitMs: 50 }),
    /no file chooser opened/,
  );
});

test('a selector matching nothing names the selector and the page', async () => {
  const missing = fakeSession({ node: 0 });
  await assert.rejects(
    uploadFiles('upload', [ME], { selector: '#gone', connect: connectTo(missing) }),
    /no element matching "#gone"/,
  );

  const noButton = fakeSession({ clickFinds: false });
  await assert.rejects(
    uploadFiles('upload', [ME], { click: '#gone', connect: connectTo(noButton) }),
    /no element matching "#gone"/,
  );
});

test('two ways in is a refusal, and no way in is a refusal', async () => {
  // Naming both would make which one ran depend on the order of the branches.
  const session = fakeSession();
  await assert.rejects(
    uploadFiles('upload', [ME], { selector: '#a', click: '#b', connect: connectTo(session) }),
    /two ways in/,
  );
  await assert.rejects(
    uploadFiles('upload', [ME], { connect: connectTo(session) }),
    /--selector <css> or --click <css>/,
  );
});

test('every attach switches the native dialog off, not just upload', async () => {
  // The command that hits this is usually the one that did not know it would:
  // `cdp.mjs eval "...#attach').click()"` was enough to leave a modal dialog
  // on somebody's screen with the script that opened it already gone.
  const session = fakeSession();
  const sessionId = await attachToPage(session, 'T1');
  assert.equal(sessionId, 's-T1');
  const intercept = session.sent.find((c) => c.method === 'Page.setInterceptFileChooserDialog');
  assert.deepEqual(intercept.params, { enabled: true });
  assert.equal(intercept.sessionId, 's-T1', 'on the page\'s own session');
});

test('a target with no Page domain still attaches', async () => {
  // `watchNetwork` attaches to service workers. One cannot open a file dialog
  // either, so refusing to attach over a dialog it cannot open would break
  // network watching to fix nothing.
  const session = fakeSession();
  session.send = async (method, params) => {
    if (shown(method, params)) return SHOWN;
    if (method === 'Target.attachToTarget') return { sessionId: 's-W1' };
    if (method === 'Page.setInterceptFileChooserDialog') throw new Error("'Page.setInterceptFileChooserDialog' wasn't found");
    return {};
  };
  assert.equal(await attachToPage(session, 'W1'), 's-W1');
});

test('eval attaches with the dialog already switched off', async () => {
  // The regression this exists for, asserted where it happens rather than by
  // reading the source: a click evaluated in a page must not be able to open a
  // dialog that outlives the command.
  const session = fakeSession();
  session.send = async function (method, params, sessionId) {
    if (shown(method, params)) return SHOWN;
    this.sent.push({ method, params, sessionId });
    if (method === 'Target.getTargets') {
      return { targetInfos: [{ targetId: 'T1', type: 'page', url: 'https://example.com/x', title: 'x' }] };
    }
    if (method === 'Target.attachToTarget') return { sessionId: 's-T1' };
    if (method === 'Runtime.evaluate') return { result: { value: 'clicked', type: 'string' } };
    return {};
  };
  const value = await evaluateIn('example.com', "document.querySelector('#f').click()", { connect: connectTo(session) });
  assert.equal(value, 'clicked');
  const order = session.sent.map((c) => c.method);
  assert.ok(
    order.indexOf('Page.setInterceptFileChooserDialog') < order.indexOf('Runtime.evaluate'),
    'switched off before anything is evaluated, not after',
  );
});

test('dismissing is a Windows thing, and says so elsewhere', async () => {
  await assert.rejects(
    dismissDialogs({ platform: 'linux' }),
    (err) => err.code === 'dismiss_unsupported',
  );

  const answer = await dismissDialogs({
    platform: 'win32',
    run: async () => '{"ok":true,"closed":1,"titles":["Open"],"dialogs":1}',
  });
  assert.equal(answer.closed, 1);

  await assert.rejects(
    dismissDialogs({ platform: 'win32', run: async () => 'ParserError: something' }),
    (err) => err.code === 'dismiss_unreadable',
  );
  await assert.rejects(
    dismissDialogs({ platform: 'win32', run: async () => '{"ok":false,"error":"no_ui_automation","detail":"missing"}' }),
    (err) => err.code === 'no_ui_automation',
  );
});

test('the dismisser looks where a dialog actually is, and only at this browser', () => {
  // Both of these were wrong first time round and were found live, not read:
  // a file dialog is *owned* by the window that opened it, so it is a
  // descendant and never a child of the desktop; and it has no Cancel button
  // to press — Help, Organize, New folder and a view slider, but no IDCANCEL.
  assert.match(dismissCode, /FindAll\(\$scope::Descendants, \$windowCond\)/);
  assert.match(dismissCode, /WindowPattern\]::Pattern\)\.Close\(\)/);
  // Asserted against the code with the header stripped, so the header stays
  // free to name the things the code may not contain.
  assert.doesNotMatch(dismissCode, /SendKeys/, 'no keystrokes into whatever happens to be focused');
  assert.doesNotMatch(dismissCode, /AppActivate/, 'and nothing drags a window to the foreground to send them');

  // Another application's "New version available" is a #32770 too.
  assert.match(dismissCode, /\$owners -notcontains \$top\.Current\.ProcessId/);

  // D135: Defender blocks a PowerShell file with DllImport in it at parse
  // time, so the panel cannot even report why nothing happened.
  assert.doesNotMatch(dismissCode, /DllImport/);
  assert.doesNotMatch(dismissCode, /-MemberDefinition/);
});

test('upload takes --frame anywhere, and refuses a flag with no value (D611)', () => {
  const want = { match: 'portal.test', paths: ['a.txt', 'b.txt'], selector: 'input[type=file]', click: null, frame: '2' };
  for (const argv of [
    ['portal.test', '--frame', '2', '--selector', 'input[type=file]', 'a.txt', 'b.txt'],
    ['portal.test', '--selector', 'input[type=file]', '--frame', '2', 'a.txt', 'b.txt'],
    ['portal.test', 'a.txt', 'b.txt', '--selector', 'input[type=file]', '--frame', '2'],
    ['portal.test', 'a.txt', '--frame', '2', 'b.txt', '--selector', 'input[type=file]'],
  ]) {
    assert.deepEqual(parseUploadArgs(argv), want, argv.join(' '));
  }
  assert.deepEqual(parseUploadArgs(['x', '--click', '#add', 'a.txt']), { match: 'x', paths: ['a.txt'], selector: null, click: '#add', frame: null });

  assert.throws(() => parseUploadArgs(['x', '--selector', 'input', 'a.txt', '--frame']), /--frame needs an index or a url fragment/);
  // Not allowed to swallow the next flag as its value.
  assert.throws(() => parseUploadArgs(['x', '--frame', '--click', '#add', 'a.txt']), /--frame needs an index or a url fragment/);
  assert.throws(() => parseUploadArgs(['x', 'a.txt', '--selector']), /--selector needs a css selector/);
  assert.throws(() => parseUploadArgs(['--frame', '2']), /upload needs a url or title substring/);
});
