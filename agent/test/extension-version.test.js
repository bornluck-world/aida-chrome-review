import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { extensionVersion, codexUserAgent, claudeUserAgent } from '../src/subs/extension-version.js';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'aida-ext-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const install = (id, version, publisher = id.split('.')[0]) => {
    const name = `${id}-${version}-win32-x64`;
    const path = join(root, name);
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, 'package.json'), JSON.stringify({ publisher, name: id.split('.')[1], version }));
    return { name, path };
  };
  return { root, install, opts: { roots: [root], platform: 'win32', arch: 'x64' } };
}

test('Claude follows numeric newest installed version, mixed-case publisher, and updates', t => {
  const { install, opts } = fixture(t);
  install('anthropic.claude-code', '2.1.9', 'Anthropic');
  install('anthropic.claude-code', '2.1.10', 'Anthropic');
  assert.equal(extensionVersion('claude', opts), '2.1.10');
  install('anthropic.claude-code', '2.1.263', 'Anthropic');
  assert.equal(extensionVersion('claude', opts), '2.1.263');
});

test('obsolete, malformed and foreign platform installs are ignored', t => {
  const { root, install, opts } = fixture(t);
  install('anthropic.claude-code', '2.1.8');
  const old = install('anthropic.claude-code', '2.1.99');
  writeFileSync(join(root, '.obsolete'), JSON.stringify({ [old.name]: true }));
  const bad = install('anthropic.claude-code', '2.1.100');
  writeFileSync(join(bad.path, 'package.json'), '{');
  const foreign = install('anthropic.claude-code', '2.1.101');
  writeFileSync(join(foreign.path, 'package.json'), JSON.stringify({ publisher: 'Anthropic', name: 'claude-code', version: '2.1.101', __metadata: { targetPlatform: 'linux-arm64' } }));
  assert.equal(extensionVersion('claude', opts), '2.1.8');
});

test('Codex uses bundled client, never marketplace package version', t => {
  const { install, opts } = fixture(t);
  const { path } = install('openai.chatgpt', '26.901.22334');
  mkdirSync(join(path, 'bin', 'windows-x86_64'), { recursive: true });
  const binary = join(path, 'bin', 'windows-x86_64', 'codex.exe');
  writeFileSync(binary, 'test fixture, not executable');
  const run = (file, args, options) => {
    assert.equal(file, binary);
    assert.deepEqual(args, ['--version']);
    assert.equal(options.timeout, 3000);
    return 'codex-cli 0.154.0\n';
  };
  assert.equal(extensionVersion('codex', { ...opts, run }), '0.154.0');
  assert.match(codexUserAgent('0.154.0'), /^codex\/0\.154\.0 /);
  assert.equal(extensionVersion('codex', { ...opts, run: () => { throw new Error('timeout'); } }), '0.153.0');
  assert.equal(extensionVersion('codex', { ...opts, run: () => 'invalid\r\nheader' }), '0.153.0');
});

test('missing extensions retain safe fallback versions', t => {
  const { opts } = fixture(t);
  assert.equal(extensionVersion('codex', opts), '0.153.0');
  assert.equal(extensionVersion('claude', opts), '2.1.261');
  assert.throws(() => extensionVersion('unknown', opts));
});

test('Claude API and profile headers share the resolved version', () => {
  const version = extensionVersion('claude');
  assert.equal(claudeUserAgent(), `claude-cli/${version} (external, sdk-cli)`);
  assert.equal(claudeUserAgent({ auth: true }), `claude-code/${version}`);
});
