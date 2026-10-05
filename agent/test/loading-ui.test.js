/**
 * The waits between pressing something and its result arriving: signing in to
 * the web panel, the panel's first view, and switching conversation.
 *
 * Each is run from the shipped source rather than restated, with only the
 * page around it stubbed.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const loginHtml = readFileSync(new URL('../src/web/public/login.html', import.meta.url), 'utf8');
const panelHtml = readFileSync(new URL('../../extension/sidepanel/index.html', import.meta.url), 'utf8');
const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');

const source = (name) => {
  const at = panelJs.indexOf(`function ${name}(`);
  assert.ok(at >= 0, `${name} is in panel.js`);
  return panelJs.slice(at, panelJs.indexOf('\n}\n', at) + 2);
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The login page's script, against a form, a button and a fetch it is handed. */
function loginPage(reply) {
  const script = loginHtml.slice(loginHtml.indexOf('<script>') + 8, loginHtml.indexOf('</script>'));
  const nodes = {
    form: { handlers: {}, addEventListener(type, fn) { this.handlers[type] = fn; } },
    password: { value: 'pw', disabled: false, select() {} },
    go: { disabled: false, textContent: 'Sign in' },
    msg: { textContent: '', className: '' },
  };
  const location = { reloaded: 0, reload() { this.reloaded += 1; } };
  const document = { getElementById: (id) => nodes[id] };
  new Function('document', 'fetch', 'location', script)(document, async () => reply, location);
  const submit = () => nodes.form.handlers.submit({ preventDefault() {} });
  return { nodes, location, submit };
}

test('a successful sign-in keeps the button busy through the reload', async () => {
  const page = loginPage({ ok: true, status: 200, json: async () => ({}) });
  await page.submit();
  assert.equal(page.location.reloaded, 1);
  assert.equal(page.nodes.go.disabled, true, 'not handed back while the panel loads');
  assert.equal(page.nodes.go.textContent, 'Opening AIDA…');
});

test('a wrong password hands the button back, saying Sign in again', async () => {
  const page = loginPage({ ok: false, status: 401, json: async () => ({ error: 'invalid_password', remaining: 3 }) });
  await page.submit();
  assert.equal(page.location.reloaded, 0);
  assert.equal(page.nodes.go.disabled, false);
  assert.equal(page.nodes.go.textContent, 'Sign in');
  assert.match(page.nodes.msg.textContent, /3 tries left/);
});

test('the panel opens covered, and the cover goes once the first view has drawn', () => {
  // Shown from the first paint: no `hidden` on the boot cover, and it is the
  // first thing in the body so nothing draws above it.
  assert.match(panelHtml, /<body class="panel">\s*<!--[\s\S]*?-->\s*<div class="boot-cover" id="bootLoading" role="status"[^>]*>/);
  assert.doesNotMatch(panelHtml, /id="bootLoading"[^>]*hidden/);
  // Removed whether the first view drew or failed, and by a timer as a last resort.
  assert.match(panelJs, /setView\(activeView\)\.finally\(endBoot\);\n\}\)\.catch\(endBoot\);/);
  assert.match(panelJs, /setTimeout\(endBoot, 20_000\);/);

  const cover = { hidden: false };
  const endBoot = new Function('el', `${source('endBoot')}\nreturn endBoot;`)(() => cover);
  endBoot();
  assert.equal(cover.hidden, true);
});

/** `openSession` from panel.js, around a loader that takes as long as it is told. */
function opener(delays = {}) {
  const cover = { hidden: true };
  const decl = panelJs.slice(panelJs.indexOf('let opening = 0;'), panelJs.indexOf('let opening = 0;') + 16);
  const make = new Function('el', 'openSessionNow', `${decl}\nasync ${source('openSession')}\nreturn openSession;`);
  const openSession = make(
    (id) => (id === 'chatLoading' ? cover : null),
    async (id) => { await sleep(delays[id] ?? 0); return id; },
  );
  return { cover, openSession };
}

test('switching conversation covers the transcript until the new one is drawn', async () => {
  const { cover, openSession } = opener({ 'c-slow': 250 });
  const pending = openSession('c-slow');
  await sleep(60);
  assert.equal(cover.hidden, true, 'not flashed for a conversation that arrives at once');
  await sleep(120);
  assert.equal(cover.hidden, false, 'shown once the read has taken a moment');
  await pending;
  assert.equal(cover.hidden, true, 'gone once it has drawn');
});

test('a sync re-reads in place without covering anything', async () => {
  const { cover, openSession } = opener();
  await openSession('c-a', { inPlace: true });
  assert.equal(cover.hidden, true);
  assert.match(source('openSession'), /if \(inPlace\) return openSessionNow\(id, \{ inPlace \}\);/);
});

test('an older open finishing first does not uncover a newer one still reading', async () => {
  const { cover, openSession } = opener({ 'c-a': 200, 'c-b': 500 });
  const first = openSession('c-a');
  const second = openSession('c-b');
  await first;
  assert.equal(cover.hidden, false, 'still covered: c-b is the one being opened, and it is not here yet');
  await second;
  assert.equal(cover.hidden, true, 'gone when the latest has drawn');
});
