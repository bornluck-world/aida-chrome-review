import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { extensionVersion, codexUserAgent, claudeUserAgent } from '../src/subs/extension-version.js';
import { configUserAgent, clientOf, shapeOf, withVersion } from './config-user-agents.js';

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
  assert.ok(
    codexUserAgent('0.154.0').startsWith(`${clientOf(configUserAgent('codex'))}/0.154.0 `),
    'the resolved version, under the client name the captured header uses',
  );
  assert.equal(extensionVersion('codex', { ...opts, run: () => { throw new Error('timeout'); } }), '0.171.0-alpha.13.2');
  assert.equal(extensionVersion('codex', { ...opts, run: () => 'invalid\r\nheader' }), '0.171.0-alpha.13.2');
});

test('missing extensions retain safe fallback versions', t => {
  const { opts } = fixture(t);
  assert.equal(extensionVersion('codex', opts), '0.171.0-alpha.13.2');
  assert.equal(extensionVersion('claude', opts), '2.1.330');
  assert.throws(() => extensionVersion('unknown', opts));
});

test('Claude API and profile headers share the resolved version', () => {
  const version = extensionVersion('claude');
  const captured = configUserAgent('claude');
  const api = claudeUserAgent();
  assert.ok(api.startsWith(`${clientOf(captured)}/${version} `), `${api} carries the resolved version`);
  // Shaped like the capture, with the agent-sdk part optional: it is read from
  // the installed extension, and the code leaves it out rather than invent one.
  const sdk = captured.match(/, agent-sdk\/\d+\.\d+\.\d+/)?.[0];
  assert.match(api, shapeOf(captured, { optional: sdk ? [sdk] : [] }));
  assert.ok([`claude-code/${version}`, configUserAgent('claude', 'authUserAgent')].includes(claudeUserAgent({ auth: true })));
});

/* ---------- the OAuth client, read off the same installs ---------- */

/**
 * The Claude sign-in signs in *as* the installed extension's client, so the
 * client id, both endpoints and the scopes are read from its bundle rather than
 * copied into this repo. Copies of these had all four gone stale at once
 * ([D187](../../SUMMARIZE.md#d187)).
 */

/** The shape the real bundle states, minified the way the real one is. */
function bundle({ clientId = '9d1c250a-e61b-44d9-88ed-5944d1962f5e', authorize = 'https://claude.com/cai/oauth/authorize' } = {}) {
  return 'var a$=1;'
    // The local config comes first in the real file, and its CLIENT_ID is a
    // plain string too — so anything keyed on `CLIENT_ID:"` alone reads this.
    + 'function local(){return{BASE_API_URL:"http://localhost:8000",'
    + 'CLAUDE_AI_AUTHORIZE_URL:`${Q}/oauth/authorize`,TOKEN_URL:`${$}/v1/oauth/token`,'
    + 'CLIENT_ID:"22422756-60c9-4084-8eb7-27705fd5cf9a",DESIGN_CLIENT_ID:"00000000-0000-4000-8000-000000000000"}}'
    + 'var s1="user:inference",s2="user:profile",s3="org:create_api_key",'
    + 'all=[s2,s1,"user:sessions:claude_code","user:mcp_servers","user:file_upload"],'
    + `prod={BASE_API_URL:"https://api.anthropic.com",CONSOLE_AUTHORIZE_URL:"https://platform.claude.com/oauth/authorize",`
    + `CLAUDE_AI_AUTHORIZE_URL:"${authorize}",CLAUDE_AI_ORIGIN:"https://claude.ai",`
    + 'TOKEN_URL:"https://platform.claude.com/v1/oauth/token",'
    + `CLIENT_ID:"${clientId}",DESIGN_CLIENT_ID:"59637612-477b-4836-a601-b0589eda7704",OAUTH_FILE_SUFFIX:""};`;
}

test('the OAuth client is read from the bundle, not from the local config beside it', async () => {
  const { parseBundle } = await import('../src/subs/claude/oauth-source.js');
  const got = parseBundle(bundle());

  // The production object, told from the local one by its own `BASE_API_URL`
  // rather than by a minified variable name.
  assert.equal(got.clientId, '9d1c250a-e61b-44d9-88ed-5944d1962f5e');
  assert.equal(got.authUrl, 'https://claude.com/cai/oauth/authorize');
  assert.equal(got.tokenUrl, 'https://platform.claude.com/v1/oauth/token');

  // The claude.ai set, which is every `user:` scope the bundle names.
  // `org:create_api_key` is the console flow's business — creating an API key —
  // and a subscription signing in to answer turns has no use for it.
  assert.deepEqual([...got.scopes].sort(), [
    'user:file_upload', 'user:inference', 'user:mcp_servers', 'user:profile', 'user:sessions:claude_code',
  ]);
});

test('a bundle that cannot be read falls back whole, never half', async () => {
  const { parseBundle, RECORDED } = await import('../src/subs/claude/oauth-source.js');

  assert.equal(parseBundle('function nothing(){}'), null, 'no production config at all');
  // A partial scrape is the dangerous one: a consent page opened without
  // `user:inference` authorises a token that cannot answer a turn, and that
  // failure surfaces a long way from here.
  assert.equal(parseBundle(bundle().replace(/"user:inference"/g, '"user:nothing"')), null);
  assert.equal(parseBundle(bundle({ clientId: 'not-a-uuid' })), null);
  assert.equal(parseBundle(bundle({ clientId: '00000000-0000-4000-8000-000000000000' })), null, 'the design placeholder is not a client');
  assert.equal(parseBundle(bundle({ authorize: 'ftp://claude.com/x' })), null);

  // And what is fallen back to is a coherent client, not the shape of one.
  assert.match(RECORDED.clientId, /^[0-9a-f-]{36}$/);
  assert.ok(RECORDED.scopes.includes('user:inference') && RECORDED.scopes.includes('user:profile'));
});

test('the newest install supplies the client, and an unreadable one is stepped over', t => {
  const { install, opts } = fixture(t);
  const older = install('anthropic.claude-code', '2.1.9', 'Anthropic');
  const newer = install('anthropic.claude-code', '2.1.10', 'Anthropic');
  writeFileSync(join(older.path, 'extension.js'), bundle({ clientId: '11111111-1111-4111-8111-111111111111' }));
  writeFileSync(join(newer.path, 'extension.js'), bundle({ clientId: '22222222-2222-4222-8222-222222222222' }));

  return import('../src/subs/claude/oauth-source.js').then(({ oauthFromExtension }) => {
    assert.equal(oauthFromExtension(opts).clientId, '22222222-2222-4222-8222-222222222222');
    assert.equal(oauthFromExtension(opts).version, '2.1.10');

    // Mid-update, the newest install's bundle is not yet a bundle. The sign-in
    // should cost nothing for that — the one below it is still a working client.
    writeFileSync(join(newer.path, 'extension.js'), 'half a fi');
    assert.equal(oauthFromExtension(opts).clientId, '11111111-1111-4111-8111-111111111111');

    // Nothing installed at all is `null`, which is what lets the recorded
    // values stand rather than a half-answer overriding them.
    assert.equal(oauthFromExtension({ ...opts, roots: [join(opts.roots[0], 'nope')] }), null);
  });
});

test('a stated setting outranks the extension, which outranks the recorded values', async t => {
  const { install, opts } = fixture(t);
  const { path } = install('anthropic.claude-code', '2.2.0', 'Anthropic');
  writeFileSync(join(path, 'extension.js'), bundle({ clientId: '33333333-3333-4333-8333-333333333333' }));

  const { claudeConfig } = await import('../src/subs/claude/constants.js');
  const { RECORDED } = await import('../src/subs/claude/oauth-source.js');

  // The extension on this machine is the client that works today, so it wins
  // over what was recorded when this was written.
  assert.notEqual(RECORDED.clientId, '33333333-3333-4333-8333-333333333333');
  // `claudeConfig` reads the real installs, so this asserts the ordering rule
  // rather than the fixture: a stated setting is a decision and wins outright.
  const stated = claudeConfig({ subs: { claude: { clientId: 'stated', tokenUrl: 'https://elsewhere/token' } } });
  assert.equal(stated.clientId, 'stated');
  assert.equal(stated.tokenUrl, 'https://elsewhere/token');
  // And the parts nobody stated still come from the resolved client.
  assert.match(stated.authUrl, /^https:\/\//);
  assert.ok(stated.scopes.includes('user:inference'));
  // `apiBase` is AIDA's own, not part of the OAuth client.
  assert.equal(stated.apiBase, 'https://api.anthropic.com/v1');
});

test('Claude without an extension uses full configured fallbacks', () => {
  const config = { subs: { claude: { userAgent: 'claude-cli/9.0.0 (configured)', authUserAgent: 'axios/9.0.0' } } };
  assert.equal(claudeUserAgent({ roots: [], config }), config.subs.claude.userAgent);
  assert.equal(claudeUserAgent({ roots: [], config, auth: true }), config.subs.claude.authUserAgent);
  assert.equal(claudeUserAgent({ roots: [] }), configUserAgent('claude'));
  assert.equal(claudeUserAgent({ roots: [], auth: true }), configUserAgent('claude', 'authUserAgent'));
  config.subs.claude.userAgent = 'bad\r\nX-Injected: yes';
  assert.equal(claudeUserAgent({ roots: [], config }), configUserAgent('claude'));
});
