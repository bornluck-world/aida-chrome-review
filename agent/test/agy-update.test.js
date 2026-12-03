import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { startTestAgent } from './helpers.js';
import { installCommand, openInstallWindow, updateAgy } from '../src/agy/update.js';
import { auth as agyAuth } from '../src/agy/index.js';
import { takeSlot } from '../src/agy/run.js';

/**
 * D519: agy on macOS, Update, and the installer line where there is no agy.
 * The macOS sign-in window is in agy-subs.test.js beside the Windows one.
 */
const FAKE = fileURLToPath(new URL('./fixtures/fake-agy.mjs', import.meta.url));
const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
const userHome = mkdtempSync(join(tmpdir(), 'aida-agy-update-user-'));
const stateFile = join(userHome, 'state.json');
const logFile = join(userHome, 'runs.jsonl');
const prior = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME, FAKE_AGY_STATE: process.env.FAKE_AGY_STATE, PATH: process.env.PATH, LOCALAPPDATA: process.env.LOCALAPPDATA };
process.env.USERPROFILE = userHome;
process.env.HOME = userHome;
process.env.FAKE_AGY_STATE = stateFile;
after(() => {
  for (const [key, value] of Object.entries(prior)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(userHome, { recursive: true, force: true });
});
const setState = (s = {}) => { writeFileSync(stateFile, JSON.stringify({ log: logFile, ...s })); writeFileSync(logFile, ''); };
const runs = () => readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));

function tempDir(t, prefix = 'aida-agy-update-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A fake `agy` in a folder of its own, with a version file beside it. */
function fakeAgy(t, version = '1.5.21') {
  const bin = tempDir(t, 'aida-agy-bin-');
  const path = join(bin, 'agy.mjs');
  copyFileSync(FAKE, path);
  writeFileSync(join(bin, 'agy.version.json'), JSON.stringify({ schemaVersion: 1, version }));
  return path;
}

function fromPanel(name) {
  const start = panelJs.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} is in panel.js`);
  const end = panelJs.indexOf('\n}\n', start) + 2;
  return panelJs.slice(start, end);
}

test("the installer line is Google's own for each system", () => {
  assert.deepEqual(installCommand('win32'), { shell: 'PowerShell', command: 'irm https://antigravity.google/cli/install.ps1 | iex' });
  assert.deepEqual(installCommand('darwin'), { shell: 'Terminal', command: 'curl -fsSL https://antigravity.google/cli/install.sh | bash' });
  assert.deepEqual(installCommand('linux'), installCommand('darwin'));
});

test('updateAgy reads the version before and after, and refuses while a turn runs', async (t) => {
  const path = fakeAgy(t);
  const config = { agy: { path } };

  setState({ update: { version: '1.5.30' } });
  assert.deepEqual(await updateAgy({ config }), { before: '1.5.21', after: '1.5.30', updated: true, said: 'Updated agy to 1.5.30.' });
  assert.deepEqual(runs().map((r) => r.args), [['update']], 'agy update, nothing else');

  setState({});
  const same = await updateAgy({ config });
  assert.equal(same.updated, false);
  assert.equal(same.after, '1.5.30');

  setState({ update: { fail: 'network unreachable' } });
  await assert.rejects(updateAgy({ config }), (err) => err.code === 'agy_update_failed' && /network unreachable/.test(err.message));

  setState({});
  const release = await takeSlot(3);
  try {
    await assert.rejects(updateAgy({ config }), (err) => err.code === 'agy_busy');
    assert.deepEqual(runs(), [], 'nothing run while busy');
  } finally {
    release();
  }

  await assert.rejects(updateAgy({ config, find: () => null }), (err) => err.code === 'agy_not_found');
});

test('the agy card offers Update where agy is, and the installer line where it is not', async (t) => {
  const path = fakeAgy(t);
  const home = tempDir(t);
  setState({ update: { version: '1.6.0' } });
  const agent = await startTestAgent({ home, agy: { path } });
  t.after(() => agent.close());
  const auth = { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' };
  const card = async () => (await (await agent.fetch('/subs', { headers: auth })).json()).subs.find((s) => s.id === 'agy');

  const there = await card();
  assert.equal(there.updatable, true);
  assert.ok(!('install' in there));

  const res = await agent.fetch('/subs/agy/update', { method: 'POST', headers: auth });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { before: '1.5.21', after: '1.6.0', updated: true, said: 'Updated agy to 1.6.0.' });
  assert.equal((await card()).version, 'agy 1.6.0', 'the card reads the new version');

  setState({ update: { fail: 'disk full' } });
  const failed = await agent.fetch('/subs/agy/update', { method: 'POST', headers: auth });
  assert.equal(failed.status, 502);
  assert.match((await failed.json()).detail, /disk full/);

  const release = await takeSlot(3);
  try {
    const busy = await agent.fetch('/subs/agy/update', { method: 'POST', headers: auth });
    assert.equal(busy.status, 409);
    assert.equal((await busy.json()).error, 'agy_busy');
  } finally {
    release();
  }

  const codex = await agent.fetch('/subs/codex/update', { method: 'POST', headers: auth });
  assert.equal(codex.status, 404);
  assert.equal((await codex.json()).error, 'not_updatable');

  // Run (D552) where agy is: refused, Update is the way; a subscription
  // with no program has no Run.
  const installed = await agent.fetch('/subs/agy/install', { method: 'POST', headers: auth });
  assert.equal(installed.status, 409);
  assert.equal((await installed.json()).error, 'agy_installed');
  assert.equal((await (await agent.fetch('/subs/codex/install', { method: 'POST', headers: auth })).json()).error, 'not_installable');

  // No agy anywhere: the config path gone, nothing on PATH or in the homes.
  agent.ctx.config.agy = { path: join(home, 'no-such-agy') };
  process.env.PATH = home;
  process.env.LOCALAPPDATA = home;
  try {
    const none = await card();
    assert.equal(none.note, 'agy is not installed on this PC');
    assert.deepEqual(none.install, installCommand());
    assert.ok(!('updatable' in none));
    const gone = await agent.fetch('/subs/agy/update', { method: 'POST', headers: auth });
    assert.equal(gone.status, 404);
  } finally {
    process.env.PATH = prior.PATH;
    if (prior.LOCALAPPDATA === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = prior.LOCALAPPDATA;
  }
});

test('the card says what Update did, and the installer line has Copy', () => {
  const subUpdateNote = new Function(`${fromPanel('subUpdateNote')}\nreturn subUpdateNote;`)();
  assert.equal(subUpdateNote({ before: '1.5.21', after: '1.6.0', updated: true }), 'Updated: 1.5.21 → 1.6.0');
  assert.equal(subUpdateNote({ before: '1.6.0', after: '1.6.0', updated: false }), 'Already up to date (1.6.0)');

  const made = [];
  const node = (tag) => {
    const n = { tag, children: [], dataset: {}, listeners: {}, append(...kids) { this.children.push(...kids); }, addEventListener(type, fn) { this.listeners[type] = fn; } };
    made.push(n);
    return n;
  };
  const copied = [];
  const document = { createElement: node };
  const navigator = { clipboard: { writeText: async (text) => { copied.push(text); } } };
  const subInstallHint = new Function('document', 'navigator', 'setTimeout', `${fromPanel('subInstallHint')}\nreturn subInstallHint;`)(document, navigator, () => {});
  const row = subInstallHint({ install: { shell: 'Terminal', command: 'curl -fsSL https://antigravity.google/cli/install.sh | bash' } });
  assert.equal(row.className, 'sub-install');
  const [label, code, copy] = row.children;
  assert.equal(label.textContent, 'Install in Terminal:');
  assert.equal(code.tag, 'code');
  assert.equal(code.textContent, 'curl -fsSL https://antigravity.google/cli/install.sh | bash');
  return copy.listeners.click().then(() => {
    assert.deepEqual(copied, ['curl -fsSL https://antigravity.google/cli/install.sh | bash']);
    assert.equal(copy.textContent, 'Copied');
  });
});

test('Run opens the installer line in a window of its own, in normal mode, never as administrator (D552)', () => {
  const launched = (platform) => {
    const calls = [];
    const opened = openInstallWindow({ platform, launch: (file, args, opts) => { calls.push({ file, args, opts }); return { on() {}, unref() {} }; } });
    return { opened, calls };
  };
  const win = launched('win32');
  assert.equal(win.opened, true);
  assert.equal(win.calls[0].file, 'cmd.exe');
  assert.deepEqual(win.calls[0].args, ['/c', 'start', '"Install agy"', 'powershell.exe', '-NoExit', '-NoProfile', '-Command', `"${installCommand('win32').command}"`]);
  assert.equal(win.calls[0].opts.detached, true);
  assert.ok(!win.calls[0].args.some((a) => /runas|-Verb|Bypass/i.test(a)), 'normal mode, the line exactly as Copy gives it');
  const mac = launched('darwin');
  assert.equal(mac.calls[0].file, 'osascript');
  assert.ok(mac.calls[0].args[1].includes(`do script "${installCommand('darwin').command}"`));
  assert.ok(!mac.calls[0].args.join(' ').includes('sudo'));
  assert.deepEqual(launched('linux'), { opened: false, calls: [] });

  // agy's install: refused where agy is; elsewhere the window, or why not.
  assert.throws(() => agyAuth.install({ find: () => ({ path: 'x' }), open: () => true }), { code: 'agy_installed' });
  assert.deepEqual(agyAuth.install({ find: () => null, open: () => true }), { opened: true });
  assert.throws(() => agyAuth.install({ find: () => null, open: () => false }), { code: 'install_not_here' });
});

test('the installer line has Run beside Copy, which asks the agent and says what to do next (D552)', async () => {
  const node = (tag) => ({ tag, children: [], dataset: {}, listeners: {}, append(...kids) { this.children.push(...kids); }, addEventListener(type, fn) { this.listeners[type] = fn; } });
  const sent = [];
  const notices = [];
  const send = async (type, payload) => { sent.push([type, payload]); return { ok: true, data: { opened: true } }; };
  const subInstallHint = new Function('document', 'navigator', 'setTimeout', 'send', 'MSG', 'notice', 'explainReply', `${fromPanel('subInstallHint')}
return subInstallHint;`)(
    { createElement: node }, {}, () => {}, send, { SUB_INSTALL: 'aida/subInstall' }, (m) => notices.push(m), () => 'x');
  const row = subInstallHint({ id: 'agy', install: { shell: 'PowerShell', command: 'irm https://antigravity.google/cli/install.ps1 | iex' } });
  const [, , copy, run] = row.children;
  assert.equal(copy.textContent, 'Copy');
  assert.equal(run.textContent, 'Run');
  assert.match(run.title, /normal mode/);
  await run.listeners.click();
  assert.deepEqual(sent, [['aida/subInstall', { id: 'agy' }]]);
  assert.equal(run.textContent, 'Opened');
  assert.match(notices[0], /running in PowerShell on this PC\. When it has finished, press Connect\./);

  const messages = readFileSync(new URL('../../extension/lib/messages.js', import.meta.url), 'utf8');
  const handlers = readFileSync(new URL('../../extension/lib/worker-handlers.js', import.meta.url), 'utf8');
  const client = readFileSync(new URL('../../extension/lib/agent-client.js', import.meta.url), 'utf8');
  assert.match(messages, /SUB_INSTALL: 'aida\/subInstall'/);
  assert.match(handlers, /\[MSG\.SUB_INSTALL\]: \(\{ id \}\) => agent\.subInstall\(id\)/);
  assert.match(client, /request\(`\/subs\/\$\{encodeURIComponent\(id\)\}\/install`, \{ method: 'POST' \}\)/);
});

test('subCard draws Update only when the agent says the program can be updated', () => {
  const card = fromPanel('subCard');
  assert.match(card, /if \(sub\.updatable\) \{/);
  assert.match(card, /send\(MSG\.SUB_UPDATE, \{ id: sub\.id \}\)/);
  assert.match(card, /if \(sub\.install\?\.command\) bodyWrap\.append\(subInstallHint\(sub\)\);/);
});

test('D559: the card puts Update before Refresh, and the first button takes the push to the edge', () => {
  const card = fromPanel('subCard');
  assert.match(card, /status\.insertBefore\(update, refresh\);\n\s*lead = update;/);
  assert.match(card, /status\.insertBefore\(refetch, lead\);/);
  assert.match(card, /status\.insertBefore\(swap, lead\);/);
  assert.doesNotMatch(card, /status\.append\(update\)/);
  const css = readFileSync(new URL('../../extension/sidepanel/panel.css', import.meta.url), 'utf8');
  assert.match(css, /\.sub-status > button:first-of-type \{ margin-left: auto; \}/);
  assert.doesNotMatch(css, /\.sub-refresh \{ margin-left: auto; \}/);
});
