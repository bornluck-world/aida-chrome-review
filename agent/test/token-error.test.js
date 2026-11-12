import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { tokenErrorDetail } from '../src/subs/token-error.js';
import { saveSub } from '../src/subs/store.js';
import * as codex from '../src/subs/codex/auth.js';
import * as claude from '../src/subs/claude/auth.js';
import * as antigravity from '../src/subs/antigravity/auth.js';

/**
 * A token endpoint's refusal, in words (D395). OpenAI answers with `error` as
 * an object; the message used to read "Codex token request failed: [object
 * Object]". Both shapes, and what is left when neither is there.
 */

test('OpenAI\'s shape: the message and its code', () => {
  assert.equal(
    tokenErrorDetail({ error: { message: 'Your refresh token has already been used.', type: 'invalid_request_error', code: 'refresh_token_reused', param: null } }, 401),
    'HTTP 401: Your refresh token has already been used. (refresh_token_reused)',
  );
  assert.equal(tokenErrorDetail({ error: { code: 'refresh_token_expired' } }, 401), 'HTTP 401: refresh_token_expired');
  assert.equal(tokenErrorDetail({ error: { message: 'No good.', type: 'invalid_request_error' } }, 400), 'HTTP 400: No good. (invalid_request_error)');
  assert.equal(tokenErrorDetail({ error: { message: 'refresh_token_reused: spent' , code: 'refresh_token_reused' } }, 401),
    'HTTP 401: refresh_token_reused: spent', 'the code is not said twice');
  assert.equal(tokenErrorDetail({ error: {} }, 401), 'HTTP 401');
});

test('the OAuth shape, a stray message or code, and nothing at all', () => {
  assert.equal(tokenErrorDetail({ error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }, 400),
    'HTTP 400: Token has been expired or revoked. (invalid_grant)');
  assert.equal(tokenErrorDetail({ error: 'invalid_grant' }, 400), 'HTTP 400: invalid_grant');
  assert.equal(tokenErrorDetail({ message: 'Too many requests', code: 'rate_limited' }, 429), 'HTTP 429: Too many requests (rate_limited)');
  assert.equal(tokenErrorDetail({}, 502), 'HTTP 502');
  assert.equal(tokenErrorDetail(null, 500), 'HTTP 500', 'a body that was not JSON');
  assert.equal(tokenErrorDetail(['x'], 500), 'HTTP 500');
  assert.equal(tokenErrorDetail({ token_type: 'Bearer' }, 200), 'no token in the reply', 'a 200 with no token in it');
  assert.equal(tokenErrorDetail({ error: '   ', error_description: '' }, 400), 'HTTP 400');
});

test('never the object, never the whole body, and never long', () => {
  const said = tokenErrorDetail({ error: { message: 'x'.repeat(1_000), code: 'c' } }, 400);
  assert.equal(said.length, 300);
  assert.ok(said.endsWith('…'));
  for (const body of [{ error: { nested: { deeper: 1 } } }, { error: 42 }, { error: ['a'] }, { error: { code: 7, message: {} } }]) {
    const out = tokenErrorDetail(body, 400);
    assert.doesNotMatch(out, /\[object Object\]|nested|deeper/);
    assert.equal(out, 'HTTP 400');
  }
});

/** A throwaway home, with one stored sign-in for `id`. */
function withSignIn(id, record, fn) {
  const home = mkdtempSync(join(tmpdir(), `aida-token-error-${id}-`));
  // And a throwaway user home, so no CLI's own file on this machine is read.
  const userHome = mkdtempSync(join(tmpdir(), `aida-token-error-user-${id}-`));
  const prior = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
  process.env.USERPROFILE = userHome;
  process.env.HOME = userHome;
  return Promise.resolve()
    .then(() => { saveSub(id, record, { home }); return fn(home); })
    .finally(() => {
      for (const [key, value] of Object.entries(prior)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      rmSync(home, { recursive: true, force: true });
      rmSync(userHome, { recursive: true, force: true });
    });
}

const refusing = (status, body) => async () => new Response(JSON.stringify(body), { status });

for (const [name, mod, label] of [['codex', codex, 'Codex'], ['claude', claude, 'Claude'], ['antigravity', antigravity, 'Antigravity']]) {
  test(`${label}: a refused refresh says why, in words`, async () => {
    mod.forgetAccess();
    await withSignIn(name, { refreshToken: 'r-spent', accessToken: 'old', expiresAt: Date.now() - 60_000 }, async (home) => {
      const fetchImpl = refusing(401, { error: { message: 'Your refresh token has already been used.', type: 'invalid_request_error', code: 'refresh_token_reused' } });
      await assert.rejects(
        mod.accessToken({ home, deps: { fetchImpl }, forceRefresh: true }),
        (err) => {
          assert.equal(err.code, 'oauth_failed');
          assert.equal(err.message, `${label} token request failed: HTTP 401: Your refresh token has already been used. (refresh_token_reused)`);
          return true;
        },
      );
    });
    mod.forgetAccess();
  });
}
