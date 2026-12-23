import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { codexUserAgent, vscodeVersion, claudeUserAgent, osVersion } from '../src/subs/extension-version.js';
import { fetchModels as fetchCodexModels } from '../src/subs/codex/api.js';
import { userAgent } from '../src/subs/antigravity/constants.js';
test('Codex matches captured Windows response identity and model base identity', () => {
 const opts={platform:'win32',arch:'x64',osRelease:'10.0.19045',editorVersion:'1.136.2',extensionPackageVersion:'26.903.71938'};
 assert.equal(codexUserAgent('0.153.4',opts),'codex_vscode/0.153.4 (Windows 10.0.19045; x86_64) vscode/1.136.2 (VS Code; 26.903.71938)');
 assert.equal(codexUserAgent('0.153.4',{...opts,includeExtension:false}),'codex_vscode/0.153.4 (Windows 10.0.19045; x86_64) vscode/1.136.2');
 assert.equal(vscodeVersion({paths:[]}),null);
});
test('Antigravity matches the captured IDE 2.8 client identity: hub, not ide (D406, D494)', () => {
 assert.equal(userAgent({platform:'win32',arch:'x64'}),'antigravity/hub/2.35.2 (aidev_client; os_type=windows; arch=amd64; cl=1030252320)');
});

/* ---------- D494: the 2026-11-26 captures, on macOS 15.7.9 (Intel) ---------- */

test('Antigravity IDE 2.8 on an Intel Mac says darwin/amd64', () => {
  assert.equal(userAgent({ platform: 'darwin', arch: 'x64' }),
    'antigravity/hub/2.35.2 (aidev_client; os_type=darwin; arch=amd64; cl=1030252320)');
});

test('Codex on a Mac names the macOS version, not the Darwin kernel', () => {
  const opts = { platform: 'darwin', arch: 'x64', osRelease: '15.7.9', extensionPackageVersion: '26.1120.50957' };
  assert.equal(codexUserAgent('0.171.0-alpha.13.2', opts),
    'codex_vscode/0.171.0-alpha.13.2 (Mac OS 15.7.9; x86_64) unknown (VS Code; 26.1120.50957)');
  const plist = '<dict>\n\t<key>ProductName</key>\n\t<string>macOS</string>\n\t<key>ProductVersion</key>\n\t<string>15.7.9</string>\n</dict>';
  assert.equal(osVersion({ platform: 'darwin', read: () => plist }), '15.7.9');
  // Without the plist it says what it has, rather than nothing.
  assert.match(osVersion({ platform: 'darwin', read: () => { throw new Error('ENOENT'); } }), /^\d/);
  // Windows never reads it: os.release() is what Windows was captured with.
  assert.equal(osVersion({ platform: 'win32', read: () => { throw new Error('read'); } }).length > 0, true);
});

test('Claude Code 2.1.357 with no extension installed falls back to the captured header', () => {
  assert.equal(claudeUserAgent({ roots: [] }), 'claude-cli/2.1.357 (external, claude-vscode, agent-sdk/0.3.357)');
});

test('Codex 0.177.3 / VS Code 26.1209.32027 matches the 2026-12-12 Windows capture', () => {
  const opts = { platform: 'win32', arch: 'x64', osRelease: '10.0.19045', extensionPackageVersion: '26.1209.32027' };
  assert.equal(codexUserAgent('0.177.3', opts),
    'codex_vscode/0.177.3 (Windows 10.0.19045; x86_64) unknown (VS Code; 26.1209.32027)');
});

test('Codex 0.180.0-alpha.5.1 / VS Code 26.1218.51550 matches the 2026-12-23 Windows capture', () => {
  const opts = { platform: 'win32', arch: 'x64', osRelease: '10.0.26300', extensionPackageVersion: '26.1218.51550' };
  assert.equal(codexUserAgent('0.180.0-alpha.5.1', opts),
    'codex_vscode/0.180.0-alpha.5.1 (Windows 10.0.26300; x86_64) unknown (VS Code; 26.1218.51550)');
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
  // Newer bundles inline the literal string.
  const inlined = 'var yge="axios/1.16.0";';
  assert.equal(claudeUserAgent({ auth: true, roots: [claudeInstall(t, inlined)] }), 'axios/1.16.0');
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
