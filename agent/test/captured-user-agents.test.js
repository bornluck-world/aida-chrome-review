import { test } from 'node:test';
import assert from 'node:assert/strict';
import { codexUserAgent, vscodeVersion } from '../src/subs/extension-version.js';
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
