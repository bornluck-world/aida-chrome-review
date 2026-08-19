import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const script = readFileSync(new URL('../../extension/content/chatgpt-paste.js', import.meta.url), 'utf8');
const manifest = JSON.parse(readFileSync(new URL('../../extension/manifest.json', import.meta.url), 'utf8'));

test('the paste fix is registered for ChatGPT and nowhere else', () => {
  // Every other site here leaves a paste alone, so there is nothing to correct
  // on them, and a listener on a page it has no reason to touch is one more
  // thing that can break somebody's site.
  const entries = manifest.content_scripts ?? [];
  assert.equal(entries.length, 1, 'one content script, for one site');
  assert.deepEqual(entries[0].matches, ['https://chatgpt.com/*']);
  assert.deepEqual(entries[0].js, ['content/chatgpt-paste.js']);
  // The host permission it needs is already held, so this adds no new access.
  assert.ok(manifest.host_permissions.includes('https://chatgpt.com/*'));
});

test('the listener is on window, which is the load-bearing part', () => {
  // Measured: on `document` with capture, blocking the event still produced the
  // file card, because ChatGPT's own handler is on `document` too and was
  // registered first. `window` is the first stop in the capture phase and
  // nothing of ChatGPT's is there.
  assert.match(script, /window\.addEventListener\(\s*'paste',/);
  // Capture, and stopping propagation — either one alone leaves the site's
  // handler to run.
  assert.match(script, /event\.stopImmediatePropagation\(\)/);
  assert.match(script, /\n\s*true,\n\s*\);/, 'registered in the capture phase');
});

test('the text goes in by a route ChatGPT does not treat as a paste', () => {
  // The conversion is bound to the paste event, not to how much text the editor
  // ends up holding: the same content inserted with execCommand does not
  // trigger it, measured to 100,000 characters.
  assert.match(script, /document\.execCommand\('insertText', false, text\)/);
  // Never markup. The clipboard can hold anything, and this page is a
  // signed-in session.
  assert.ok(!script.includes('innerHTML'), 'clipboard text is never parsed as markup');
});

test('files and other inputs are left alone', () => {
  // An image or a real file is ChatGPT's business — the file card is the right
  // answer for those. And a paste into the search box or a rename field is an
  // ordinary paste that should behave ordinarily.
  assert.match(script, /if \(data\.files && data\.files\.length > 0\) return;/);
  assert.match(script, /if \(!text\) return;/);
  assert.match(script, /if \(!composerFor\(event\.target\)\) return;/);
  // The file check comes before the text one: copying a file from Explorer puts
  // both on the clipboard, and the wrong order pastes the file's name.
  assert.ok(script.indexOf('data.files') < script.indexOf("getData('text/plain')"));
  // The composer selector is narrow on purpose.
  assert.match(script, /const COMPOSER = '#prompt-textarea/);
  assert.ok(!/div\[contenteditable/.test(script), 'too broad: that matches other editors on the page');
});
