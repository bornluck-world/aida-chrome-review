import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { codexUserAgent, vscodeVersion, claudeUserAgent } from '../src/subs/extension-version.js';
import { fetchModels as fetchCodexModels } from '../src/subs/codex/api.js';
import { userAgent, resetUserAgentCache } from '../src/subs/antigravity/constants.js';
test('Codex matches captured Windows response identity and model base identity', () => {
 const opts={platform:'win32',arch:'x64',osRelease:'10.0.19045',editorVersion:'1.136.2',extensionPackageVersion:'26.903.71938'};
 assert.equal(codexUserAgent('0.153.4',opts),'codex_vscode/0.153.4 (Windows 10.0.19045; x86_64) vscode/1.136.2 (VS Code; 26.903.71938)');
 assert.equal(codexUserAgent('0.153.4',{...opts,includeExtension:false}),'codex_vscode/0.153.4 (Windows 10.0.19045; x86_64) vscode/1.136.2');
 assert.equal(vscodeVersion({paths:[]}),null);
});
test('Antigravity matches captured IDE client identity', () => {
 resetUserAgentCache();
 assert.equal(userAgent({platform:'win32',arch:'x64',ideVersion:'2.5.5'}),'antigravity/ide/2.5.5 (aidev_client; os_type=windows; arch=amd64)');
 resetUserAgentCache();
});

/* ---------- D275: the 2026-10-06 captures ---------- */

const CODEX_0160 = 'codex_vscode/0.160.0 (Windows 10.0.19045; x86_64) unknown (VS Code; 26.930.51102)';

test('Codex since 0.155 says `unknown` where 0.153 named the editor', () => {
  const opts = { platform: 'win32', arch: 'x64', osRelease: '10.0.19045', extensionPackageVersion: '26.930.51102' };
  assert.equal(codexUserAgent('0.160.0', opts), CODEX_0160);
  assert.equal(codexUserAgent('0.160.0', { ...opts, includeExtension: false }),
    'codex_vscode/0.160.0 (Windows 10.0.19045; x86_64) unknown');
});

/** A Claude extension folder whose bundle sets axios's header the way 2.1.289's does. */
function claudeInstall(t, bundle) {
  const root = mkdtempSync(join(tmpdir(), 'aida-ext-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, 'anthropic.claude-code-2.1.289-win32-x64');
  mkdirSync(dir);
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ publisher: 'anthropic', name: 'claude-code', version: '2.1.289' }));
  writeFileSync(join(dir, 'extension.js'), bundle);
  return root;
}

test("Claude's profile call is axios's, at the version the bundle carries", (t) => {
  const bundle = 'var gY="1.15.2";function h(){P.set("User-Agent","axios/"+gY,!1)}';
  assert.equal(claudeUserAgent({ auth: true, roots: [claudeInstall(t, bundle)] }), 'axios/1.15.2');
  // The minified name changes with each build; it is followed, not assumed.
  const renamed = 'let a$9="1.16.0",gY="9.9.9";P.set("User-Agent","axios/"+a$9,!1)';
  assert.equal(claudeUserAgent({ auth: true, roots: [claudeInstall(t, renamed)] }), 'axios/1.16.0');
  // A bundle that no longer says leaves the captured one.
  assert.equal(claudeUserAgent({ auth: true, roots: [claudeInstall(t, 'nothing here')] }), 'axios/1.15.2');
});

test("Codex's models request carries the whole identity, extension suffix included", async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'aida-codex-models-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  let seen = null;
  const fetchImpl = async (url, init) => {
    seen = { url: String(url), ua: init.headers['User-Agent'] };
    return new Response(JSON.stringify({ models: [] }), { status: 200 });
  };
  await fetchCodexModels('tok', { home, config: { subs: { codex: { userAgent: CODEX_0160 } } }, deps: { fetchImpl } });
  assert.equal(seen.ua, CODEX_0160);
  assert.match(seen.url, /client_version=0\.160\.0$/);
});
