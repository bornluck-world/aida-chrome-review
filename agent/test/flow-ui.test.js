import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const panelHtml = readFileSync(new URL('../../extension/sidepanel/index.html', import.meta.url), 'utf8');
const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
const bridgeJs = readFileSync(new URL('../../extension/lib/bridge.js', import.meta.url), 'utf8');
const webchatJs = readFileSync(new URL('../../extension/lib/webchat.js', import.meta.url), 'utf8');

test('the side-panel Chat tab is replaced by Flow controls', () => {
  assert.match(panelHtml, /id="flowBtn"[^>]*>Flow</);
  assert.doesNotMatch(panelHtml, /id="chatBtn"/);
  for (const id of [
    'flowStart',
    'flowPause',
    'flowResume',
    'flowStop',
    'flowMode',
    'flowVisiblePowerShell',
    'flowScriptDirectory',
    'flowCurrentScript',
    'flowResultScript',
    'flowOutput',
  ]) {
    assert.match(panelHtml, new RegExp(`id="${id}"`));
  }
});

test('the Flow cards fold instead of vanishing, and the poll leaves them folded', () => {
  // Each card is a <details>, so an empty one keeps its place in the layout
  // rather than removing itself and shifting the controls above it.
  for (const id of ['flowCurrent', 'flowOutputCard', 'flowHistoryCard']) {
    assert.match(panelHtml, new RegExp(`<details[^>]*id="${id}"[^>]*open>`));
    assert.match(panelJs, new RegExp(`el\\('${id}'\\)\\.classList\\.toggle\\('active'`));
  }

  // Visibility is no longer the signal, so the old hiding must be gone.
  assert.doesNotMatch(panelJs, /(current|outputCard)\.hidden =/);

  // Reasserting `open` on the 1s status poll would spring a card the user just
  // collapsed. Nothing may write it.
  assert.doesNotMatch(panelJs, /\.open = /);
});

test('no polled list scrolls itself on every render', () => {
  // Both histories are rebuilt by a status poll — Flow's every second, the
  // relay's every two. An unconditional scroll-to-bottom there is not a style
  // choice, it makes the list unreadable: you scroll up and are returned to the
  // end before you can finish a line. Every auto-scroll must be behind a guard.
  const scrolls = [...panelJs.matchAll(/^.*scrollTop = .*$/gm)].map((m) => m[0].trim());
  assert.ok(scrolls.length >= 3, 'expected the chat log and both histories');
  for (const line of scrolls) {
    assert.match(line, /^if \((grew|nearBottom)\)/,
      `an unguarded auto-scroll would fight the poll: ${line}`);
  }
});

test('Flow UI calls the agent and the extension exposes the bind method', () => {
  assert.match(panelJs, /MSG\.FLOW/);
  assert.match(panelJs, /\/decision/);
  assert.match(panelJs, /visiblePowerShell:\s*el\('flowVisiblePowerShell'\)\.checked/);
  assert.match(bridgeJs, /'webchat\.bind'/);
  assert.match(webchatJs, /requireConversation/);
  assert.match(webchatJs, /chrome\.windows\.update\(tab\.windowId, \{ focused: true \}/);
});
