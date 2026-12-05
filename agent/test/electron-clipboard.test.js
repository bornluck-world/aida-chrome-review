import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';

import { startTestAgent } from './helpers.js';
import { CLIPBOARD_MAX_BYTES, readClipboard, sharedClipboard, writeClipboard } from '../src/electron/clipboard.js';

/**
 * The viewer's remote clipboard (D555): this PC's clipboard as text, read and
 * set through the agent, for the bar at the bottom of the viewer. Nothing
 * here touches the real clipboard: the programs are fakes.
 */

const PASSWORD = 'correct horse battery';
const json = { 'content-type': 'application/json' };
const REMOTE = { 'x-test-peer': '100.101.102.103' };
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');

/** A fake program runner: answers from `answers[cmd]`, records every call. */
function runner(answers) {
  const calls = [];
  const run = async (cmd, args, opts = {}) => {
    calls.push({ cmd, args, input: opts.input ?? null });
    const answer = answers[cmd];
    if (answer === undefined) return { error: 'ENOENT' };
    return typeof answer === 'function' ? answer(args, opts) : answer;
  };
  return { run, calls };
}

/* ---------- reading and setting, per platform ---------- */

test('Windows: the text crosses as base64 both ways, never inside the script; none, failures and odd answers are said', async () => {
  const words = '你好 สวัสดี é ✓\r\nsecond line';
  const read = runner({ 'powershell.exe': { code: 0, stdout: `text:${b64(words)}`, stderr: '' } });
  assert.deepEqual(await readClipboard({ platform: 'win32', run: read.run }), { ok: true, text: words });
  assert.equal(read.calls[0].cmd, 'powershell.exe');
  assert.ok(read.calls[0].args.includes('-STA'), 'the clipboard wants a single-threaded apartment');
  assert.match(read.calls[0].args.at(-1), /Get-Clipboard -Raw/);

  const none = runner({ 'powershell.exe': { code: 0, stdout: 'none', stderr: '' } });
  assert.deepEqual(await readClipboard({ platform: 'win32', run: none.run }), { ok: true, text: null }, 'a picture, files or nothing: no text');
  const odd = runner({ 'powershell.exe': { code: 0, stdout: 'hello', stderr: '' } });
  assert.equal((await readClipboard({ platform: 'win32', run: odd.run })).error, 'clipboard_failed');
  const broke = runner({ 'powershell.exe': { code: 1, stdout: '', stderr: 'Get-Clipboard : boom\nat line 2' } });
  assert.deepEqual(await readClipboard({ platform: 'win32', run: broke.run }),
    { ok: false, error: 'clipboard_failed', detail: 'Get-Clipboard failed: Get-Clipboard : boom' });
  const gone = runner({});
  assert.deepEqual(await readClipboard({ platform: 'win32', run: gone.run }),
    { ok: false, error: 'clipboard_failed', detail: 'Get-Clipboard could not run (ENOENT).' });

  const write = runner({ 'powershell.exe': { code: 0, stdout: 'set', stderr: '' } });
  assert.deepEqual(await writeClipboard(words, { platform: 'win32', run: write.run }), { ok: true });
  assert.equal(write.calls[0].input, b64(words), 'on stdin, as base64');
  assert.ok(!write.calls[0].args.join(' ').includes('你好'), 'never in the arguments');
  assert.match(write.calls[0].args.at(-1), /Set-Clipboard -Value \$t/);
  const refused = runner({ 'powershell.exe': { code: 0, stdout: '', stderr: '' } });
  assert.equal((await writeClipboard('x', { platform: 'win32', run: refused.run })).ok, false, 'only "set" counts as set');
});

test('macOS: pbpaste and pbcopy in UTF-8; Linux: wl-paste, else xclip, else not supported', async () => {
  const mac = runner({ pbpaste: { code: 0, stdout: 'héllo', stderr: '' }, pbcopy: { code: 0, stdout: '', stderr: '' } });
  assert.deepEqual(await readClipboard({ platform: 'darwin', run: mac.run }), { ok: true, text: 'héllo' });
  assert.deepEqual(await writeClipboard('日本', { platform: 'darwin', run: mac.run }), { ok: true });
  assert.equal(mac.calls[1].input, '日本');
  const empty = runner({ pbpaste: { code: 0, stdout: '', stderr: '' } });
  assert.deepEqual(await readClipboard({ platform: 'darwin', run: empty.run }), { ok: true, text: null });

  const x11 = runner({ xclip: (args) => ({ code: 0, stdout: args.includes('-o') ? 'from xclip' : '', stderr: '' }) });
  assert.deepEqual(await readClipboard({ platform: 'linux', run: x11.run }), { ok: true, text: 'from xclip' });
  assert.deepEqual(x11.calls.map((c) => c.cmd), ['wl-paste', 'xclip'], 'Wayland first, then X');
  assert.deepEqual(await writeClipboard('y', { platform: 'linux', run: x11.run }), { ok: true });
  const picture = runner({ 'wl-paste': { code: 1, stdout: '', stderr: 'No suitable type of content copied' } });
  assert.deepEqual(await readClipboard({ platform: 'linux', run: picture.run }), { ok: true, text: null });
  const nothing = runner({});
  assert.equal((await readClipboard({ platform: 'linux', run: nothing.run })).error, 'not_supported');
  assert.equal((await writeClipboard('z', { platform: 'freebsd', run: nothing.run })).error, 'not_supported');
});

test('one reading is shared for a moment by every viewer, one at a time; fresh asks again; a write is what the next read says', async () => {
  let reads = 0;
  let clock = 0;
  let text = 'a';
  const shared = sharedClipboard({
    read: async () => { reads += 1; await new Promise((r) => setTimeout(r, 5)); return { ok: true, text }; },
    write: async (t) => { text = t; return { ok: true }; },
    freshMs: 1_500,
    now: () => clock,
  });
  const [one, two] = await Promise.all([shared.read(), shared.read()]);
  assert.deepEqual([one, two, reads], [{ ok: true, text: 'a' }, { ok: true, text: 'a' }, 1], 'two viewers at once: one program run');
  clock = 1_000;
  await shared.read();
  assert.equal(reads, 1, 'still fresh');
  await shared.read({ fresh: true });
  assert.equal(reads, 2, 'fresh: after a Ctrl+C in the app');
  clock = 2_000;
  assert.deepEqual(await shared.write('b'), { ok: true });
  assert.deepEqual(await shared.read(), { ok: true, text: 'b' });
  assert.equal(reads, 2, 'the write is the reading');
  clock = 4_000;
  await shared.read();
  assert.equal(reads, 3);
});

/* ---------- the routes ---------- */

async function fakeApp(t) {
  const server = createServer((req, res) => {
    const { port } = server.address();
    res.writeHead(req.url.startsWith('/json/') ? 200 : 404, { 'content-type': 'application/json' });
    if (req.url === '/json/version') return res.end(JSON.stringify({ Browser: 'Chrome/155.0.0.0', 'User-Agent': 'x', webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/b` }));
    if (req.url === '/json/list') return res.end(JSON.stringify([{ id: 'PAGE1', type: 'page', title: 'Main', url: 'app://main', devtoolsFrontendUrl: `https://x/serve_rev/@a/inspector.html?ws=127.0.0.1:${port}/devtools/page/PAGE1`, webSocketDebuggerUrl: 'ws://x' }]));
    return res.end('{}');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => server.close(r)));
  return { port: server.address().port };
}

test('GET and PUT /electron/<port>/clipboard: the session and its token on both, an added port, text only and at most 1 MB', async (t) => {
  const app = await fakeApp(t);
  const agent = await startTestAgent({}, { peerAddress: (req) => req.headers['x-test-peer'] ?? req.socket.remoteAddress });
  t.after(() => agent.close());
  const bearer = { ...json, authorization: `Bearer ${agent.token}` };
  await agent.fetch('/debug-ports', { method: 'POST', headers: bearer, body: JSON.stringify({ args: String(app.port) }) });
  await agent.fetch('/web/password', { method: 'POST', headers: bearer, body: JSON.stringify({ password: PASSWORD }) });
  const login = await agent.fetch('/web/login', { method: 'POST', headers: { ...json, ...REMOTE }, body: JSON.stringify({ password: PASSWORD }) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const html = await (await agent.fetch(`/electron/${app.port}/inspect/PAGE1`, { headers: { ...REMOTE, cookie } })).text();
  const { csrf } = JSON.parse(/<script type="application\/json" id="boot">([\s\S]*?)<\/script>/.exec(html)[1]);
  for (const id of ['clip', 'clipState', 'clipCopy']) assert.ok(html.includes(`id="${id}"`), id);
  assert.match(html, /<footer class="bar clipbar" id="clipbar" data-mode="clipboard">[\s\S]*Remote clipboard[\s\S]*Input Sender/, 'at the bottom of the viewer, with its Input Sender (D582)');

  let held = 'copied on the PC 你好';
  const asked = [];
  agent.ctx.clipboard = {
    read: async (opts) => { asked.push(['read', opts]); return { ok: true, text: held }; },
    write: async (text) => { asked.push(['write', text]); held = text; return { ok: true }; },
  };
  const url = `/electron/${app.port}/clipboard`;
  const signed = { ...REMOTE, cookie, 'x-aida-csrf': csrf };
  const get = (headers, query = '') => agent.fetch(`${url}${query}`, { headers });
  const put = (headers, body) => agent.fetch(url, { method: 'PUT', headers: { ...json, ...headers }, body: JSON.stringify(body) });

  assert.equal((await get(REMOTE)).status, 401, 'signed out');
  assert.equal((await get({ ...REMOTE, cookie })).status, 403, 'a read without the token too: it hands out what was copied');
  assert.equal((await get({ ...REMOTE, cookie, 'x-aida-csrf': 'nope' })).status, 403);
  assert.equal((await put({ ...REMOTE, cookie }, { text: 'x' })).status, 403);
  assert.equal((await get(signed, '').then(() => agent.fetch(`/electron/9/clipboard`, { headers: signed }))).status, 403, 'a port not added');
  asked.length = 0;

  const ok = await get(signed);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await ok.json(), { text: 'copied on the PC 你好' });
  await get(signed, '?fresh=1');
  assert.deepEqual(asked, [['read', { fresh: false }], ['read', { fresh: true }]]);

  const set = await put(signed, { text: 'typed on the other PC สวัสดี' });
  assert.equal(set.status, 200);
  assert.deepEqual(await set.json(), { set: true });
  assert.equal(held, 'typed on the other PC สวัสดี');
  for (const bad of [{}, { text: '' }, { text: 5 }]) assert.equal((await put(signed, bad)).status, 400, JSON.stringify(bad));
  assert.equal((await put(signed, { text: 'é'.repeat(CLIPBOARD_MAX_BYTES / 2 + 1) })).status, 413, 'counted in bytes');

  held = null;
  assert.deepEqual(await (await get(signed)).json(), { text: null }, 'no text on the clipboard');
  held = 'x'.repeat(CLIPBOARD_MAX_BYTES + 1);
  assert.deepEqual(await (await get(signed)).json(), { text: null, tooLarge: true });

  agent.ctx.clipboard = { read: async () => ({ ok: false, error: 'not_supported', detail: 'No clipboard program.' }), write: async () => ({ ok: false, error: 'clipboard_failed', detail: 'boom' }) };
  assert.equal((await get(signed)).status, 501);
  assert.equal((await put(signed, { text: 'x' })).status, 502);
});

/* ---------- the viewer's bar ---------- */

test('the viewer\'s bar: your edit wins over a reading, is sent on blur, and Ctrl+V waits for it; Ctrl+C reads again', () => {
  const src = readFileSync(new URL('../src/electron/viewer/viewer.js', import.meta.url), 'utf8');
  const part = src.slice(src.indexOf('/* ---------- the remote clipboard'), src.indexOf('/* ---------- start'));
  assert.match(part, /if \(bridge\.off \|\| document\.hidden \|\| bridge\.dirty\) return;\n\s+if \(!evenFocused && document\.activeElement === clipBox\) return;/,
    'no reading over text not yet sent, nor over the box while it has focus');
  assert.match(part, /\/\/ Typed into meanwhile: the edit wins\.\n\s+if \(bridge\.dirty\) return;/);
  assert.match(part, /clipBox\.addEventListener\('blur', sendClip\);/, 'clicking into the app sends it first');
  assert.match(part, /clipBox\.addEventListener\('input', \(\) => \{\n\s+bridge\.dirty = true;/);
  assert.match(part, /headers: \{ 'x-aida-csrf': BOOT\.csrf \?\? ''/);
  assert.match(part, /if \(key !== 'v' \|\| !event\.ctrlKey \|\| !\(bridge\.dirty \|\| bridge\.sending\)\) return;\n\s+event\.preventDefault\(\);\n\s+event\.stopImmediatePropagation\(\);\n\s+sendClip\(\)\.then/,
    'a Ctrl+V is held only while the text is on its way');
  assert.match(part, /'Input\.dispatchKeyEvent', \{ type, modifiers: 2, key: 'v', code: 'KeyV', windowsVirtualKeyCode: 86/);
  assert.match(part, /if \(key === 'c' \|\| key === 'x'\) \{\n\s+setTimeout\(\(\) => readClip\(\{ fresh: true \}\), 400\);/);
  assert.match(part, /frame\.contentWindow\.addEventListener\('keydown', onFrameKey, true\)/);
  assert.match(part, /window\.isSecureContext && navigator\.clipboard\?\.writeText/);
  assert.match(part, /document\.execCommand\('copy'\)/, 'over plain http, the older copy');
  assert.ok(!/innerHTML/.test(part));
  assert.match(src, /setInterval\(readClip, CLIP_POLL_MS\);/);
  assert.match(src, /const CLIP_POLL_MS = 3_000;/);
});

/* ---------- Remote clipboard / Input Sender (D582) ---------- */

test('the bar\'s label switches Remote clipboard and Input Sender; each mode shows its own box and buttons', () => {
  const route = readFileSync(new URL('../src/routes/electron.js', import.meta.url), 'utf8');
  const footer = route.slice(route.indexOf('<footer class="bar clipbar"'), route.indexOf('</footer>'));
  assert.match(footer, /<footer class="bar clipbar" id="clipbar" data-mode="clipboard">/, 'Remote clipboard until switched');
  assert.match(footer, /<button class="tool clip-mode" id="clipMode" type="button"[^>]*><span class="icon">⇄<\/span><span class="label">Remote clipboard<\/span><\/button>/);
  for (const id of ['clip', 'clipState', 'clipCopy', 'clipPaste']) assert.match(footer, new RegExp(`class="[^"]*clip-only[^"]*" id="${id}"`), `${id}: the clipboard's`);
  for (const id of ['sendBox', 'sendState', 'sendGo']) assert.match(footer, new RegExp(`class="[^"]*input-only[^"]*" id="${id}"`), `${id}: the sender's`);
  assert.match(footer, /<span class="label">Paste<\/span>/);
  assert.match(footer, /<span class="label">Send<\/span>/);
  assert.match(route, /\.clipbar\[data-mode="input"\] \.clip-only, \.clipbar\[data-mode="clipboard"\] \.input-only \{ display: none; \}/);
  // Narrow, the mode button keeps its icon, so the switch is always there.
  assert.match(route, /@media \(max-width: 560px\) \{[^}]*\.tool \.label \{ display: none; \}[\s\S]*?\.clip-state, \.send-state \{ display: none; \}/);
});

test('Input Sender: Send writes the text at the app\'s cursor with Input.insertText, never the clipboard; Ctrl+Enter sends; the mode is remembered', () => {
  const src = readFileSync(new URL('../src/electron/viewer/viewer.js', import.meta.url), 'utf8');
  const part = src.slice(src.indexOf('/* ---------- the Input Sender'), src.indexOf('/* ---------- start'));
  assert.match(part, /await link\.call\('Input\.insertText', \{ text \}\)/);
  assert.doesNotMatch(part, /clipCall|navigator\.clipboard|execCommand/, 'no clipboard, on either PC');
  assert.match(part, /if \(event\.key !== 'Enter' \|\| !\(event\.ctrlKey \|\| event\.metaKey\) \|\| event\.isComposing\) return;/, 'Enter alone is a new line; never mid-composition');
  assert.match(part, /if \(new TextEncoder\(\)\.encode\(text\)\.length > SEND_MAX_BYTES\) \{ sendSay\('Over 1 MB: not sent', 'bad'\); return; \}/);
  assert.match(part, /sendBox\.value = sendBox\.value === text \? '' : sendBox\.value;/, 'emptied once sent, unless typed into meanwhile');
  assert.match(part, /if \(!link\) \{ sendSay\('The window is not connected', 'bad'\); return; \}/);
  assert.match(part, /view\.bar = view\.bar === 'input' \? 'clipboard' : 'input';\n\s+remember\(\);/);
  assert.match(part, /if \(view\.bar === 'clipboard'\) sendClip\(\);/, 'an edit not yet sent goes before the switch');
  assert.match(src, /bar: kept\.bar === 'input' \? 'input' : 'clipboard',/);
  assert.match(src, /async function readClip\(\{ fresh = false, evenFocused = false \} = \{\}\) \{\n\s+\/\/ [^\n]+\n\s+if \(view\.bar !== 'clipboard'\) return;/, 'not read while hidden');
});

test('Paste: the box\'s text set on the remote clipboard first, then Ctrl+V (Cmd+V on a Mac) pressed in the app', () => {
  const src = readFileSync(new URL('../src/electron/viewer/viewer.js', import.meta.url), 'utf8');
  const part = src.slice(src.indexOf('async function pressPaste'), src.indexOf('/**\n   * Keys in the app\'s frame'));
  assert.match(part, /link\.mac = \/\^Mac\/i\.test/);
  assert.match(part, /const modifiers = link\.mac \? 4 : 2;/);
  assert.match(part, /await sendClip\(\);\n\s+if \(bridge\.dirty\) return;[^\n]*\n\s+const failed = await pressPaste\(link\);/, 'pressed only once the text is there');
  assert.match(part, /clipSay\(failed \? `Not pasted: \$\{failed\}` : '✓ Pasted in the app'/);
});
