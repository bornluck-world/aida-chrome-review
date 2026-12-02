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
  assert.deepEqual(by, { antigravity: null, 'antigravity-cli': null, codex: '~/.codex/auth.json', claude: '~/.claude/.credentials.json', agy: null });

  // And whether the file is there, so the card can grey Refetch out.
  const found = (subs) => Object.fromEntries(subs.map((s) => [s.id, s.cliFileFound]));
  assert.deepEqual(found(listed.subs), { antigravity: false, 'antigravity-cli': false, codex: false, claude: false, agy: false });

  // The agent holds the saved token in memory...
  assert.equal(await codexAccessToken({ home }), 'a-own');
  writeCodexCli(userHome, { access_token: 'a-cli', refresh_token: 'r-cli' });
  const relisted = await (await agent.fetch('/subs', { headers: auth })).json();
  assert.equal(found(relisted.subs).codex, true, 'read again on every listing, so a `codex login` since is seen');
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

/* ---------- only onto the same account ---------- */

function jwt(payload) {
  const part = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
  return `${part({ alg: 'none' })}.${part(payload)}.sig`;
}

const codexAs = (email, tag = 'cli') => ({ access_token: `a-${tag}`, refresh_token: `r-${tag}`, id_token: jwt({ email }) });

test('Refetch copies only a CLI signed in as the card\'s own account', async () => {
  await withHomes(async (home, userHome) => {
    saveSub('codex', { refreshToken: 'r-own', accessToken: 'a-own', email: 'me@example.com', models: ['m'] }, { home });

    writeCodexCli(userHome, codexAs('other@example.com'));
    assert.throws(() => importCliCredentials('codex', { home }), (err) => err.code === 'account_mismatch'
      && /signed in as other@example\.com, not me@example\.com/.test(err.message)
      && /sign out here first/.test(err.message));
    assert.equal(readSub('codex', { home }).refreshToken, 'r-own', 'nothing copied');

    // A file whose address cannot be read is not copied over a known one.
    writeCodexCli(userHome, { access_token: 'a-cli', refresh_token: 'r-cli' });
    assert.throws(() => importCliCredentials('codex', { home }), { code: 'account_unknown' });
    assert.equal(readSub('codex', { home }).refreshToken, 'r-own');

    // The same account, however it is capitalised, is copied.
    writeCodexCli(userHome, codexAs('Me@Example.com'));
    assert.deepEqual(importCliCredentials('codex', { home }).changed, ['accessToken', 'refreshToken']);
    const stored = readSub('codex', { home });
    assert.equal(stored.refreshToken, 'r-cli');
    assert.equal(stored.email, 'me@example.com', 'the card keeps its address');
    assert.deepEqual(stored.models, ['m']);
  });
});

test('a card that names no account takes the CLI\'s, address and all', async () => {
  await withHomes(async (home, userHome) => {
    saveSub('codex', { refreshToken: 'r-own', accessToken: 'a-own' }, { home });
    writeCodexCli(userHome, codexAs('me@example.com'));
    assert.deepEqual(importCliCredentials('codex', { home }).changed, ['accessToken', 'refreshToken', 'email']);
    assert.equal(readSub('codex', { home }).email, 'me@example.com');
  });
});

test('the refetch route asks Anthropic whose Claude file it is, and refuses another account', async (t) => {
  const userHome = mkdtempSync(join(tmpdir(), 'aida-refetch-match-user-'));
  const prior = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
  process.env.USERPROFILE = userHome;
  process.env.HOME = userHome;
  const agent = await startTestAgent();
  t.after(() => {
    agent.close();
    forgetClaude();
    forgetCodex();
    for (const [key, value] of Object.entries(prior)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(userHome, { recursive: true, force: true });
  });
  const home = agent.ctx.config.home;
  const auth = { authorization: `Bearer ${agent.token}` };
  const post = async (path) => {
    const res = await agent.fetch(path, { method: 'POST', headers: auth });
    return { status: res.status, body: await res.json() };
  };

  // Anthropic's profile endpoint, answering for whichever token asks.
  const real = globalThis.fetch;
  const profile = { email: 'other@example.com', asked: [] };
  t.mock.method(globalThis, 'fetch', async (target, init) => {
    const url = String(target);
    if (url.startsWith('http://127.0.0.1')) return real(target, init);
    if (url.includes('/oauth/profile')) {
      profile.asked.push(init?.headers?.authorization);
      return new Response(JSON.stringify({ account: { email: profile.email } }), { status: 200 });
    }
    return new Response('{}', { status: 500 });
  });

  saveSub('claude', { refreshToken: 'r-own', accessToken: 'a-own', email: 'me@example.com' }, { home });
  writeClaudeCli(userHome, { accessToken: 'a-cli', refreshToken: 'r-cli', expiresAt: Date.now() + 3_600_000 });

  const refused = await post('/subs/claude/refetch');
  assert.equal(refused.status, 409);
  assert.equal(refused.body.error, 'account_mismatch');
  assert.deepEqual(profile.asked, ['Bearer a-cli'], 'asked with the CLI file\'s own token');
  assert.equal(readSub('claude', { home }).refreshToken, 'r-own');

  profile.email = 'me@example.com';
  const copied = await post('/subs/claude/refetch');
  assert.equal(copied.status, 200);
  assert.equal(readSub('claude', { home }).refreshToken, 'r-cli');

  // A run-out CLI token is not sent anywhere, and its account is unknown.
  writeClaudeCli(userHome, { accessToken: 'a-old', refreshToken: 'r-other', expiresAt: Date.now() - 1000 });
  profile.asked.length = 0;
  const unknown = await post('/subs/claude/refetch');
  assert.equal(unknown.status, 409);
  assert.equal(unknown.body.error, 'account_unknown');
  assert.deepEqual(profile.asked, []);

  // An account that is already another slot here is refused, even onto a card
  // that names nobody.
  saveSub('codex', { refreshToken: 'r-own', accessToken: 'a-own' }, { home });
  saveSub('codex-2', { refreshToken: 'r-two', accessToken: 'a-two', email: 'two@example.com' }, { home });
  writeCodexCli(userHome, codexAs('two@example.com'));
  const twin = await post('/subs/codex/refetch');
  assert.equal(twin.status, 409);
  assert.equal(twin.body.error, 'account_duplicate');
  assert.match(twin.body.detail, /already OpenAI Codex #m2/);
  assert.equal(readSub('codex', { home }).refreshToken, 'r-own');
});

/* ---------- a login shared with the app (D539) ---------- */

import { createSubs } from '../src/subs/index.js';

test('Refetch marks the login as the app\'s, whether it made the record, changed it, or found it the same (D539)', async () => {
  await withHomes(async (home, userHome) => {
    // No record yet: made from the file, and marked.
    writeCodexCli(userHome, { access_token: 'a-cli', refresh_token: 'r-cli', account_id: 'acct' });
    importCliCredentials('codex', { home });
    assert.equal(readSub('codex', { home }).sharedWith, '~/.codex/auth.json');

    // A record of AIDA's own, then Refetch: changed and marked.
    saveSub('claude', { refreshToken: 'r-own', accessToken: 'a-own', expiresAt: 1 }, { home });
    assert.equal(readSub('claude', { home }).sharedWith, undefined);
    writeClaudeCli(userHome, { accessToken: 'a-cli', refreshToken: 'r-cli', expiresAt: 2 });
    importCliCredentials('claude', { home });
    assert.equal(readSub('claude', { home }).sharedWith, '~/.claude/.credentials.json');

    // Already the same tokens, never marked (a record from before D539): marked, nothing else changed.
    const stored = readSub('claude', { home });
    const { sharedWith: _s, ...unmarked } = stored;
    writeFileSync(join(home, 'subs', 'claude.json'), JSON.stringify(unmarked));
    assert.deepEqual(importCliCredentials('claude', { home }).changed, []);
    assert.equal(readSub('claude', { home }).sharedWith, '~/.claude/.credentials.json');
  });
});

test('AIDA\'s own sign-in ends the sharing; a token renewal does not (D539)', async () => {
  await withHomes(async (home) => {
    const claude = await import('../src/subs/claude/auth.js');
    saveSub('claude', { refreshToken: 'r-cli', accessToken: 'a-cli', sharedWith: '~/.claude/.credentials.json' }, { home });
    const redirectUri = 'http://127.0.0.1:8765/subs/claude/callback';
    const state = new URL(claude.authUrl({ redirectUri })).searchParams.get('state');
    await claude.exchangeCode({
      code: 'c', state, redirectUri, home,
      deps: {
        fetchImpl: async (target) => (String(target).includes('/oauth/profile')
          ? new Response(JSON.stringify({ account: { email: 'me@example.com' } }), { status: 200 })
          : new Response(JSON.stringify({ access_token: 'a-own', refresh_token: 'r-own', expires_in: 3600 }), { status: 200 })),
      },
    });
    assert.equal(readSub('claude', { home }).refreshToken, 'r-own');
    assert.equal(readSub('claude', { home }).sharedWith, undefined, 'its own now');

    const codex = await import('../src/subs/codex/auth.js');
    saveSub('codex', { refreshToken: 'r-cli', accessToken: 'a-cli', sharedWith: '~/.codex/auth.json' }, { home });
    const cState = new URL(codex.authUrl({ redirectUri: 'http://localhost:9/auth/callback' })).searchParams.get('state');
    await codex.exchangeCode({
      code: 'c', state: cState, redirectUri: 'http://localhost:9/auth/callback', home,
      deps: { fetchImpl: async () => new Response(JSON.stringify({ access_token: 'a-own', refresh_token: 'r-own', expires_in: 3600 }), { status: 200 }) },
    });
    assert.equal(readSub('codex', { home }).sharedWith, undefined);

    // A renewal keeps the mark: the login it renews is still the app's.
    saveSub('codex', { refreshToken: 'r-cli-2', sharedWith: '~/.codex/auth.json' }, { home });
    saveSub('codex', { refreshToken: 'r-cli-3', accessToken: 'a-cli-3' }, { home });
    assert.equal(readSub('codex', { home }).sharedWith, '~/.codex/auth.json');
  });
});

test('the list says a signed-in account\'s login is shared, and nothing for one that is not (D539)', async () => {
  await withHomes(async (home) => {
    saveSub('codex', { refreshToken: 'r', accessToken: 'a', sharedWith: '~/.codex/auth.json' }, { home });
    saveSub('claude', { refreshToken: 'r', accessToken: 'a' }, { home });
    const list = createSubs({ home }).list();
    assert.equal(list.find((s) => s.id === 'codex').sharedWith, '~/.codex/auth.json');
    assert.equal(list.find((s) => s.id === 'claude').sharedWith, undefined);
  });
});
