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

test('Flow UI calls the agent and the extension exposes the bind method', () => {
  assert.match(panelJs, /MSG\.FLOW/);
  assert.match(panelJs, /\/decision/);
  assert.match(panelJs, /visiblePowerShell:\s*el\('flowVisiblePowerShell'\)\.checked/);
  assert.match(bridgeJs, /'webchat\.bind'/);
  assert.match(webchatJs, /requireConversation/);
  assert.match(webchatJs, /chrome\.windows\.update\(tab\.windowId, \{ focused: true \}/);
});
