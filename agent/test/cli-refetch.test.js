import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { saveSub, readSub, importCliCredentials } from '../src/subs/store.js';
import { accessToken as claudeAccessToken, forgetAccess as forgetClaude } from '../src/subs/claude/auth.js';
import { accessToken as codexAccessToken, forgetAccess as forgetCodex } from '../src/subs/codex/auth.js';
import { startTestAgent } from './helpers.js';

/**
 * Tokens come from `.aida/subs/<id>.json`; the CLI's file is copied in only by
 * Refetch. A throwaway user home as well as a throwaway `.aida`, because
 * `os.homedir()` would otherwise find the developer's live CLI files.
 */
async function withHomes(fn) {
  const home = mkdtempSync(join(tmpdir(), 'aida-refetch-'));
  const userHome = mkdtempSync(join(tmpdir(), 'aida-refetch-user-'));
  const prior = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
  process.env.USERPROFILE = userHome;
  process.env.HOME = userHome;
  forgetClaude();
  forgetCodex();
  try {
    return await fn(home, userHome);
  } finally {
    forgetClaude();
    forgetCodex();
    for (const [key, value] of Object.entries(prior)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(home, { recursive: true, force: true });
    rmSync(userHome, { recursive: true, force: true });
  }
}

function writeClaudeCli(userHome, oauth) {
  mkdirSync(join(userHome, '.claude'), { recursive: true });
  writeFileSync(join(userHome, '.claude', '.credentials.json'), JSON.stringify({ claudeAiOauth: oauth }));
}

function writeCodexCli(userHome, tokens) {
  mkdirSync(join(userHome, '.codex'), { recursive: true });
  writeFileSync(join(userHome, '.codex', 'auth.json'), JSON.stringify({ tokens }));
}

test('Claude reads claude.json as it stands; the CLI file is not copied on read', async () => {
  await withHomes(async (home, userHome) => {
    const later = Date.now() + 3_600_000;
    saveSub('claude', { refreshToken: 'r-own', accessToken: 'a-own', expiresAt: later }, { home });
    writeClaudeCli(userHome, { accessToken: 'a-cli', refreshToken: 'r-cli', expiresAt: later + 1000 });

    const stored = readSub('claude', { home });
    assert.equal(stored.accessToken, 'a-own');
    assert.equal(stored.refreshToken, 'r-own');
    assert.equal(await claudeAccessToken({ home }), 'a-own');
  });
});

test('Refetch copies the CLI tokens into the saved file, and says which fields changed', async () => {
  await withHomes(async (home, userHome) => {
    saveSub('claude', { refreshToken: 'r-own', accessToken: 'a-own', expiresAt: 1, models: ['m'] }, { home });
    writeClaudeCli(userHome, { accessToken: 'a-cli', refreshToken: 'r-own', expiresAt: 2 });

    const result = importCliCredentials('claude', { home });
    assert.deepEqual(result, { from: '~/.claude/.credentials.json', created: false, changed: ['accessToken', 'expiresAt'] });
    const stored = readSub('claude', { home });
    assert.equal(stored.accessToken, 'a-cli');
    assert.equal(stored.expiresAt, 2);
    assert.deepEqual(stored.models, ['m'], 'nothing but the tokens is touched');

    // Pressed again with nothing new: no change, and it says so.
    assert.deepEqual(importCliCredentials('claude', { home }).changed, []);

    saveSub('codex', { refreshToken: 'r-own', accessToken: 'a-own', accountId: 'acct' }, { home });
    writeCodexCli(userHome, { access_token: 'a-cli', refresh_token: 'r-cli', account_id: 'acct' });
    assert.deepEqual(importCliCredentials('codex', { home }).changed, ['accessToken', 'refreshToken']);
    assert.equal(readSub('codex', { home }).refreshToken, 'r-cli');
  });
});

test('Refetch with no CLI file, or for a subscription without one, is refused', async () => {
  await withHomes(async (home) => {
    saveSub('codex', { refreshToken: 'r-own', accessToken: 'a-own' }, { home });
    assert.throws(() => importCliCredentials('codex', { home }), { code: 'no_cli_credentials' });
    assert.throws(() => importCliCredentials('antigravity', { home }), { code: 'not_supported' });
    assert.equal(readSub('codex', { home }).refreshToken, 'r-own', 'and the saved file is left alone');
  });
});

test('Claude spends its refresh token once when two requests ask together', async () => {
  await withHomes(async (home) => {
    saveSub('claude', { refreshToken: 'r-1', accessToken: 'a-old', expiresAt: Date.now() - 1000, email: 'me@x.y', emailFrom: 'x' }, { home });
    const sent = [];
    const fetchImpl = async (url, init) => {
      if (String(url).includes('token')) {
        sent.push(JSON.parse(init.body));
        return new Response(JSON.stringify({ access_token: 'a-new', refresh_token: 'r-2', expires_in: 3600 }), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    };
    const [a, b] = await Promise.all([
      claudeAccessToken({ home, deps: { fetchImpl } }),
      claudeAccessToken({ home, deps: { fetchImpl } }),
    ]);
    assert.equal(a, 'a-new');
    assert.equal(b, 'a-new');
    assert.equal(sent.length, 1);
    assert.equal(readSub('claude', { home }).refreshToken, 'r-2');
  });
});

test('the refetch and reload routes', async (t) => {
  const userHome = mkdtempSync(join(tmpdir(), 'aida-refetch-route-user-'));
  const prior = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
  process.env.USERPROFILE = userHome;
  process.env.HOME = userHome;
  const agent = await startTestAgent();
  t.after(() => {
    agent.close();
    forgetCodex();
    for (const [key, value] of Object.entries(prior)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(userHome, { recursive: true, force: true });
  });
  const home = agent.ctx.config.home;
  const auth = { authorization: `Bearer ${agent.token}` };
  const post = (path) => agent.fetch(path, { method: 'POST', headers: auth });

  saveSub('codex', { refreshToken: 'r-own', accessToken: 'a-own' }, { home });
  assert.equal((await post('/subs/codex/refetch')).status, 404, 'no CLI file to copy from');
  assert.equal((await post('/subs/antigravity/refetch')).status, 400, 'Antigravity has none');
  assert.equal((await post('/subs/nope/refetch')).status, 404);

  // The panel is told which cards get the button, and from where.
  const listed = await (await agent.fetch('/subs', { headers: auth })).json();
  const by = Object.fromEntries(listed.subs.map((s) => [s.id, s.cliFile]));
  assert.deepEqual(by, { antigravity: null, 'antigravity-cli': null, codex: '~/.codex/auth.json', claude: '~/.claude/.credentials.json' });

  // The agent holds the saved token in memory...
  assert.equal(await codexAccessToken({ home }), 'a-own');
  writeCodexCli(userHome, { access_token: 'a-cli', refresh_token: 'r-cli' });
  const res = await post('/subs/codex/refetch');
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body.changed, ['accessToken', 'refreshToken']);
  assert.ok(!JSON.stringify(body).includes('a-cli'), 'names, never values');
  // ...and a Refetch drops it, so the next request uses what was copied.
  assert.equal(await codexAccessToken({ home }), 'a-cli');

  // A hand edit to the saved file, picked up by Reload.
  saveSub('codex', { refreshToken: 'r-hand', accessToken: 'a-hand' }, { home });
  assert.equal(await codexAccessToken({ home }), 'a-cli', 'still the one in memory');
  assert.equal((await post('/subs/codex/reload')).status, 200);
  assert.equal(await codexAccessToken({ home }), 'a-hand');
});
