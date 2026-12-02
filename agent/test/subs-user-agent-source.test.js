import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { saveSub } from '../src/subs/store.js';
import { subUserAgent, subUserAgentSource } from '../src/subs/user-agent.js';
import { createSubs } from '../src/subs/index.js';

/**
 * D535: a Codex or Claude card says which User-Agent goes out and where it
 * came from, and when the account's record outranks a value in config.json.
 */

/** A throwaway `.aida` and user home, so no installed client or CLI file is read. */
async function withHome(fn) {
  const home = mkdtempSync(join(tmpdir(), 'aida-ua-'));
  const userHome = mkdtempSync(join(tmpdir(), 'aida-ua-user-'));
  const prior = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
  process.env.USERPROFILE = userHome;
  process.env.HOME = userHome;
  try {
    return await fn(home);
  } finally {
    for (const [key, value] of Object.entries(prior)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(home, { recursive: true, force: true });
    rmSync(userHome, { recursive: true, force: true });
  }
}

const TOKEN = ['t', 'ok'].join('');

test('the source is the record, then config, then the client, then the floor; a config value the record outranks is named', () => withHome((home) => {
  const config = { home, subs: { codex: { userAgent: 'codex_cli_rs/9.9.9 (Stated)' } } };
  saveSub('codex', { refreshToken: TOKEN, userAgent: 'codex_cli_rs/1.0.0 (Record)' }, { home });
  assert.deepEqual(subUserAgentSource('codex', { config, home }), {
    value: 'codex_cli_rs/1.0.0 (Record)', from: 'record', field: 'userAgent', shadowed: 'codex_cli_rs/9.9.9 (Stated)',
  });
  assert.equal(subUserAgent('codex', { config, home }), 'codex_cli_rs/1.0.0 (Record)', 'what goes out is unchanged');

  // The same value in both is not shadowed: nothing differs to say.
  saveSub('codex', { refreshToken: TOKEN, userAgent: 'codex_cli_rs/9.9.9 (Stated)' }, { home });
  assert.equal(subUserAgentSource('codex', { config, home }).shadowed, undefined);

  // No line in the record: config's. (A save keeps the fields it had, so the record goes first.)
  rmSync(join(home, 'subs', 'codex.json'));
  saveSub('codex', { refreshToken: TOKEN }, { home });
  assert.deepEqual(subUserAgentSource('codex', { config, home }), { value: 'codex_cli_rs/9.9.9 (Stated)', from: 'config', field: 'userAgent' });

  // Neither, and no Codex installed in this home: the compiled floor.
  const floor = subUserAgentSource('codex', { config: { home }, home });
  assert.equal(floor.from, 'floor');
  assert.match(floor.value, /^codex_/);

  // An account past the first reads its own record.
  saveSub('codex-2', { refreshToken: TOKEN, userAgent: 'codex_cli_rs/2.0.0 (Second)' }, { home });
  assert.equal(subUserAgentSource('codex', { config, home, account: 'codex-2' }).value, 'codex_cli_rs/2.0.0 (Second)');
}));

test('Claude\'s sign-in leg is its own field, with its own source', () => withHome((home) => {
  const config = { home, subs: { claude: { authUserAgent: 'claude-cli/1 (auth, stated)' } } };
  saveSub('claude', { refreshToken: TOKEN, userAgent: 'claude-cli/2 (api)', authUserAgent: 'claude-cli/2 (auth)' }, { home });
  const auth = subUserAgentSource('claude', { config, home, kind: 'auth' });
  assert.deepEqual(auth, { value: 'claude-cli/2 (auth)', from: 'record', field: 'authUserAgent', shadowed: 'claude-cli/1 (auth, stated)' });
  assert.deepEqual(subUserAgentSource('claude', { config, home }), { value: 'claude-cli/2 (api)', from: 'record', field: 'userAgent' });
}));

test('the list puts it on a signed-in Codex or Claude account only', () => withHome((home) => {
  const config = { home, subs: { codex: { userAgent: 'codex_cli_rs/9.9.9 (Stated)' } } };
  saveSub('codex', { refreshToken: TOKEN, userAgent: 'codex_cli_rs/1.0.0 (Record)' }, { home });
  saveSub('codex-2', { refreshToken: TOKEN }, { home });
  saveSub('claude', { refreshToken: TOKEN, userAgent: 'claude-cli/2 (api)', authUserAgent: 'claude-cli/2 (auth)' }, { home });
  saveSub('antigravity', { refreshToken: TOKEN, userAgent: 'antigravity/1 (record)' }, { home });
  const list = createSubs(config).list();
  const of = (id) => list.find((s) => s.id === id);
  assert.deepEqual(of('codex').userAgent, {
    api: { value: 'codex_cli_rs/1.0.0 (Record)', from: 'record', field: 'userAgent', shadowed: 'codex_cli_rs/9.9.9 (Stated)' },
  });
  assert.deepEqual(of('codex-2').userAgent, { api: { value: 'codex_cli_rs/9.9.9 (Stated)', from: 'config', field: 'userAgent' } });
  assert.deepEqual(Object.keys(of('claude').userAgent), ['api', 'auth']);
  assert.equal(of('claude').userAgent.auth.value, 'claude-cli/2 (auth)');
  assert.equal(of('antigravity').userAgent, undefined, 'asked for Codex and Claude only');
  assert.equal(of('agy').userAgent, undefined);
  // Signed out: nothing goes out, so nothing is said.
  rmSync(join(home, 'subs', 'claude.json'));
  assert.equal(createSubs(config).list().find((s) => s.id === 'claude').userAgent, undefined);
}));

/* ---------- the card ---------- */

const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
const lift = (name) => {
  const at = panelJs.indexOf(`function ${name}(`);
  assert.ok(at > 0, `${name} is in panel.js`);
  return panelJs.slice(at, panelJs.indexOf('\n}\n', at) + 2);
};
const subUserAgentLines = new Function(`${lift('subUserAgentLines')}\nreturn subUserAgentLines;`)();

test('the card says the header, where it came from, and why a config value is not sent', () => {
  const lines = subUserAgentLines({
    id: 'codex-2', type: 'codex',
    userAgent: { api: { value: 'codex_cli_rs/1.0.0 (Record)', from: 'record', field: 'userAgent', shadowed: 'codex_cli_rs/9.9.9' } },
  });
  assert.deepEqual(lines, [
    { text: 'User-Agent: codex_cli_rs/1.0.0 (Record)', from: 'from .aida/subs/codex-2.json, written at sign-in and Refresh' },
    {
      text: 'config.json’s subs.codex.userAgent (codex_cli_rs/9.9.9) is not sent: this account’s record has its own, which Refresh writes. Remove userAgent from .aida/subs/codex-2.json to send config’s.',
      tone: 'warn',
    },
  ]);
  const claude = subUserAgentLines({
    id: 'claude', type: 'claude',
    userAgent: {
      api: { value: 'claude-cli/2', from: 'config', field: 'userAgent' },
      auth: { value: 'claude-cli/2 (auth)', from: 'client', field: 'authUserAgent' },
    },
  });
  assert.deepEqual(claude, [
    { text: 'User-Agent: claude-cli/2', from: 'from config.json (subs.claude.userAgent)' },
    { text: 'Sign-in User-Agent: claude-cli/2 (auth)', from: 'worked out from the client installed on this PC' },
  ]);
  assert.deepEqual(subUserAgentLines({ id: 'codex', userAgent: { api: { value: 'x', from: 'floor', field: 'userAgent' } } }),
    [{ text: 'User-Agent: x', from: 'AIDA’s built-in default' }]);
  assert.deepEqual(subUserAgentLines({ id: 'agy' }), []);
  // Drawn under the state line, on the card's body.
  assert.match(panelJs, /bodyWrap\.append\(status, note\);\n\s+\/\/ Which User-Agent goes out, and from where \(D535\)\.\n\s+const uaRow = subUserAgentRow\(sub\);\n\s+if \(uaRow\) bodyWrap\.append\(uaRow\);/);
});
