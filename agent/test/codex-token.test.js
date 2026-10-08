import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { saveSub, readSub } from '../src/subs/store.js';
import { accessToken, forgetAccess } from '../src/subs/codex/auth.js';

/**
 * Codex's tokens come from `.aida/subs/codex.json`, not `~/.codex/auth.json`.
 *
 * A throwaway `.aida` and a throwaway user home, both: `os.homedir()` reads
 * `USERPROFILE`/`HOME` per call, and without the second this would read the
 * developer's live `~/.codex` — and print it in a failing diff.
 */
async function withHome(fn) {
  const home = mkdtempSync(join(tmpdir(), 'aida-codex-token-'));
  const userHome = mkdtempSync(join(tmpdir(), 'aida-codex-user-'));
  const prior = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
  process.env.USERPROFILE = userHome;
  process.env.HOME = userHome;
  forgetAccess();
  try {
    return await fn(home, userHome);
  } finally {
    forgetAccess();
    for (const [key, value] of Object.entries(prior)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(home, { recursive: true, force: true });
    rmSync(userHome, { recursive: true, force: true });
  }
}

/** A JWT-shaped token whose `exp` is `inSeconds` from now. Unsigned: only the claim is read. */
function jwt(name, inSeconds) {
  const part = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${part({ alg: 'none' })}.${part({ exp: Math.floor(Date.now() / 1000) + inSeconds, name })}.sig`;
}

/** A token endpoint that records what it was sent and answers with `reply`. */
function tokenEndpoint(reply) {
  const sent = [];
  const fetchImpl = async (url, init) => {
    sent.push({ url: String(url), body: JSON.parse(init.body) });
    return new Response(JSON.stringify(reply(sent.length)), { status: 200 });
  };
  return { sent, fetchImpl };
}

test('the CLI file does not overwrite the tokens in codex.json', async () => {
  await withHome(async (home, userHome) => {
    const own = jwt('own', 3600);
    saveSub('codex', { refreshToken: 'r-own', accessToken: own, accountId: 'acct-own' }, { home });
    mkdirSync(join(userHome, '.codex'));
    writeFileSync(join(userHome, '.codex', 'auth.json'), JSON.stringify({
      tokens: { access_token: jwt('cli', 3600), refresh_token: 'r-cli', account_id: 'acct-cli' },
    }));

    const stored = readSub('codex', { home });
    assert.equal(stored.refreshToken, 'r-own');
    assert.equal(stored.accessToken, own);
    assert.equal(stored.accountId, 'acct-own');
    assert.equal(await accessToken({ home }), own);
  });
});

test('an access token still in date is used as stored, with no refresh', async () => {
  await withHome(async (home) => {
    const live = jwt('live', 3600);
    saveSub('codex', { refreshToken: 'r-1', accessToken: live }, { home });
    const { sent, fetchImpl } = tokenEndpoint(() => ({}));
    assert.equal(await accessToken({ home, deps: { fetchImpl } }), live);
    assert.equal(sent.length, 0);
  });
});

test('an expired access token is refreshed from codex.json, and both tokens are saved back', async () => {
  await withHome(async (home) => {
    saveSub('codex', { refreshToken: 'r-1', accessToken: jwt('old', -60), accountId: 'acct' }, { home });
    const fresh = jwt('fresh', 3600);
    const { sent, fetchImpl } = tokenEndpoint(() => ({ access_token: fresh, refresh_token: 'r-2', expires_in: 3600 }));

    assert.equal(await accessToken({ home, deps: { fetchImpl } }), fresh);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].body.grant_type, 'refresh_token');
    assert.equal(sent[0].body.refresh_token, 'r-1', 'the refresh token from codex.json');

    const stored = readSub('codex', { home });
    assert.equal(stored.accessToken, fresh);
    assert.equal(stored.refreshToken, 'r-2', 'the rotated refresh token replaces the spent one');
    assert.equal(stored.accountId, 'acct', 'and nothing else is lost');

    // Cached now: a second ask spends nothing.
    assert.equal(await accessToken({ home, deps: { fetchImpl } }), fresh);
    assert.equal(sent.length, 1);
  });
});

test('a 401 retry (forceRefresh) refreshes even an in-date token', async () => {
  await withHome(async (home) => {
    saveSub('codex', { refreshToken: 'r-1', accessToken: jwt('live', 3600) }, { home });
    const fresh = jwt('fresh', 3600);
    const { sent, fetchImpl } = tokenEndpoint(() => ({ access_token: fresh, refresh_token: 'r-2' }));
    assert.equal(await accessToken({ home, deps: { fetchImpl }, forceRefresh: true }), fresh);
    assert.equal(sent.length, 1);
    assert.equal(readSub('codex', { home }).refreshToken, 'r-2');
  });
});

test('two asks at once spend the refresh token once', async () => {
  await withHome(async (home) => {
    saveSub('codex', { refreshToken: 'r-1', accessToken: jwt('old', -60) }, { home });
    const fresh = jwt('fresh', 3600);
    const { sent, fetchImpl } = tokenEndpoint(() => ({ access_token: fresh, refresh_token: 'r-2' }));
    const [a, b] = await Promise.all([
      accessToken({ home, deps: { fetchImpl } }),
      accessToken({ home, deps: { fetchImpl } }),
    ]);
    assert.equal(a, fresh);
    assert.equal(b, fresh);
    assert.equal(sent.length, 1, 'a rotated refresh token cannot be spent twice');
  });
});
