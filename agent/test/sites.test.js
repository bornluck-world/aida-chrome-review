import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createRelay } from '../src/relay/relay.js';
import { SITES, conversationIdFrom } from '../../extension/lib/sites/index.js';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');

/**
 * The site adapters can't be tested against live markup — that's the whole
 * known risk (PLAN.md §13.5). What *can* be enforced is the structural
 * contract every adapter has to satisfy, and that the extension's declared
 * permissions stay in step with them.
 */
const sitesSource = readFileSync(join(root, 'extension', 'lib', 'sites', 'index.js'), 'utf8');
const manifest = JSON.parse(readFileSync(join(root, 'extension', 'manifest.json'), 'utf8'));
const optionsSource = readFileSync(join(root, 'extension', 'options', 'options.js'), 'utf8');

const EXPECTED = ['chatgpt', 'claude', 'gemini', 'deepseek', 'kimi', 'grok', 'perplexity'];

test('every expected site has an adapter', () => {
  for (const id of EXPECTED) {
    assert.match(sitesSource, new RegExp(`\\b${id}:\\s*\\{`), `missing adapter for ${id}`);
  }
});

test('every adapter declares the four selectors the page functions use', () => {
  // pageProbe/pageSubmit/pagePoll/pageStop read exactly these keys. A missing
  // one is a silent undefined selector, which matches nothing and stalls.
  const blocks = sitesSource.split(/\n  (?=\w+: \{)/).filter((b) => /selectors:/.test(b));
  assert.equal(blocks.length, EXPECTED.length);

  for (const block of blocks) {
    for (const key of ['composer', 'send', 'stop', 'message']) {
      assert.match(block, new RegExp(`${key}:`), `an adapter is missing the "${key}" selector`);
    }
  }
});

test('Kimi requires login and exposes the signed-out state separately from layout failure', () => {
  assert.equal(SITES.kimi.login, 'required');
  assert.match(SITES.kimi.selectors.loggedOut, /login/i);
});

test('ChatGPT supports the current mobile-web composer and transcript layout', () => {
  assert.match(SITES.chatgpt.selectors.composer, /mobile-composer-prompt/);
  assert.match(SITES.chatgpt.selectors.message, /data-message-role/);
  assert.match(SITES.chatgpt.selectors.text, /data-assistant-markdown/);
});

test('ChatGPT current app: a reply is the unit beside its heading, read from its answer body', () => {
  // Measured 2026-10-05: neither older message selector matched anything on a
  // live conversation, so Flow saw no replies at all. The older shapes stay.
  const sel = SITES.chatgpt.selectors;
  assert.match(sel.message, /div:has\(> \[data-conversation-role="assistant"\]\)/);
  assert.match(sel.message, /data-message-author-role="assistant"/);
  assert.match(sel.text, /\[data-markdown-text-style="assistant-message"\]/);
  // The user's own lines are where ChatGPT writes a refusal, in both places
  // pageSubmit looks for one.
  assert.equal(sitesSource.split('[data-user-message-bubble]').length - 1, 2);
});

test('composer, send and stop are always the ones on screen', () => {
  // ChatGPT keeps a hidden composer ahead of the visible one. A bare
  // querySelector takes it, and every Flow prompt went somewhere nobody saw.
  assert.doesNotMatch(sitesSource, /document\.querySelector\(sel\.(composer|send|stop)\)/);
  assert.doesNotMatch(sitesSource, /sel\.generating \?\? sel\.stop/);
  const shown = 'const shown = (query) => [...document.querySelectorAll(query)].find((el) => el.getClientRects().length > 0) ?? null;';
  for (const name of ['pageProbe', 'pageAttach', 'pageSubmit', 'pagePoll', 'pageStop']) {
    const start = sitesSource.indexOf(`function ${name}(`);
    const next = sitesSource.indexOf('\nexport ', start + 1);
    assert.ok(sitesSource.slice(start, next).includes(shown), `${name} declares its own shown()`);
  }
});

test('a ChatGPT conversation is found inside a project or custom GPT too', () => {
  // Real URL shape: the project sits in front of the conversation, which is
  // otherwise identical. A pattern anchored on /c/ right after the host finds
  // nothing here, so Flow refuses a tab that visibly shows a conversation.
  assert.equal(
    conversationIdFrom(
      'chatgpt',
      'https://chatgpt.com/g/g-p-6a4215e40a488191886b1a7dc276a523-zte-pr-auditor/c/6a6c57df-2c28-83ec-97d1-b3b7b205b5dd',
    ),
    '6a6c57df-2c28-83ec-97d1-b3b7b205b5dd',
  );

  // The plain form still works, and the container is not part of the id.
  assert.equal(
    conversationIdFrom('chatgpt', 'https://chatgpt.com/c/6a6c57df-2c28-83ec-97d1-b3b7b205b5dd'),
    '6a6c57df-2c28-83ec-97d1-b3b7b205b5dd',
  );

  // Signed out there is no id to have, and that must stay distinguishable
  // from a failure to parse one.
  assert.equal(conversationIdFrom('chatgpt', 'https://chatgpt.com/'), null);
  assert.equal(conversationIdFrom('chatgpt', 'https://chatgpt.com/g/g-p-abc-project'), null);
});

test('a page function carries everything it needs, because only its source is injected', async () => {
  // Both transports inject these the same way - `(${fn.toString()})(...)` over
  // CDP, `executeScript({ func })` in the extension - and a function converted
  // to a string leaves its module behind. A module-scope helper therefore
  // parses, ships, and throws ReferenceError on the first real turn.
  //
  // Written after doing it three commits in a row. `signatureOf`, `holds`,
  // `refusalTurn` and `pasteAsFile` all sat beside pageSubmit rather than
  // inside it, and every ChatGPT, Claude and Gemini submit was broken on both
  // transports. Nothing caught it: the file says the rule in prose at the top,
  // the unit tests read the source as text, and the live check that was meant
  // to prove it had inlined the helpers by hand - so it exercised code that
  // does not ship.
  const pageFns = Object.entries(await import('../../extension/lib/sites/index.js'))
    .filter(([name, value]) => name.startsWith('page') && typeof value === 'function');
  assert.ok(pageFns.length >= 5, 'found the page functions');

  // Anything declared at the top level of the module is out of reach.
  const moduleScope = [...sitesSource.matchAll(/^(?:export )?(?:async )?(?:function|const|let|var) ([A-Za-z_$][\w$]*)/gm)]
    .map((m) => m[1]);
  assert.ok(moduleScope.includes('SITES'), 'the scan finds module-scope names');

  for (const [name, fn] of pageFns) {
    // Comments name other functions freely; only code counts.
    const code = fn.toString().replace(/\/\*[^]*?\*\//g, ' ').replace(/^\s*\/\/.*$/gm, ' ');
    for (const outside of moduleScope) {
      if (outside === name) continue;
      // Doubled: in a template literal a single \\b is a backspace, not a boundary.
      const used = new RegExp(`\\b${outside}\\b`).test(code);
      const owned = new RegExp(`(?:const|let|var|function)\\s+${outside}\\b`).test(code);
      assert.ok(!used || owned, `${name} reaches ${outside}, which is not injected with it`);
    }
  }
});

test('pageSubmit verifies the send instead of trusting the click', () => {
  // Clicking send is not the message being accepted. A site refuses an
  // over-long message by leaving it in the composer, which used to report as
  // success — and Flow has no turn timeout, so that is a silent hang forever.
  const submit = sitesSource.slice(sitesSource.indexOf('export async function pageSubmit'));
  const body = submit.slice(0, submit.indexOf('\nexport '));

  assert.match(body, /send_rejected/, 'a refused send needs its own code');

  // Two independent success signals. Requiring both to be absent is what stops
  // a site that someday stops clearing its composer from turning every good
  // turn into a false failure.
  assert.ok(body.includes('holds(composerText, head)'), 'composer-cleared signal');
  assert.match(body, /now\.length !== before\.count/, 'transcript-changed signal');

  // The refused text must not be left behind, or it is prepended to whatever
  // is typed next — including AIDA's own retry.
  assert.match(body, /replaceChildren\(\)|call\(composer, ''\)/, 'the composer is cleared on refusal');

  // The window has to be wide enough for the slowest site, because the failure
  // is not symmetric: too long merely delays a rare error path, while too short
  // reports a message that already landed as refused — and `send_rejected`
  // makes Flow re-split and resend, so the conversation gets it twice.
  //
  // Sized from two live Gemini measurements: the transcript took 6,780ms to
  // change on a short message, and Chrome clamps setTimeout in a backgrounded
  // tab to about one tick a second, so the wall-clock budget buys far fewer
  // samples than the 100ms interval suggests.
  //
  // And it scales with the message, because the site holds the text in the
  // composer until the server accepts it - so the wait is an upload, and one
  // number is right for one size. Measured: a 204,800-character result kept
  // every character for 25.9 seconds after the press.
  // Read without a regex: the numbers are separated by punctuation this file
  // has to escape twice over, and the escaping is where these break.
  const deadline = body.slice(body.indexOf('sendDeadline = Date.now()'));
  const [cap, base] = deadline.slice(deadline.indexOf('Math.min(') + 9, deadline.indexOf(');'))
    .split(',').map((part) => Number(part.replace(/[^0-9]/g, '')));
  assert.ok(base >= 10_000, `the send-confirmation window must outlast a slow site, got ${base}ms`);
  // 200 KB has to clear the 25.9 seconds that was measured, and nothing may
  // hold a turn for more than two minutes.
  const per = Number(deadline.slice(deadline.indexOf('prompt.length /') + 15, deadline.indexOf(');')).trim());
  assert.ok(base + (200 * 1024) / per > 25_900, `a 200 KB upload gets ${base + (200 * 1024) / per}ms`);
  assert.ok(cap > 0 && cap <= 120_000, `capped at ${cap}ms`);
});

test('pageAttach confirms the upload landed before reporting success', () => {
  // Measured on the live ChatGPT composer at 28,491 characters: the file tile
  // appears after 195ms while the upload is still in flight, and the send
  // control stays disabled until 4,504ms. So the tile alone is not readiness —
  // keying on it would fire the send at 200ms into a disabled button, and the
  // message would arrive with no file while the caller reported success. That
  // is the same class of bug as a click that sends nothing (D51).
  const attach = sitesSource.slice(sitesSource.indexOf('export async function pageAttach'));
  const body = attach.slice(0, attach.indexOf('\nexport '));

  assert.match(body, /new DataTransfer\(\)/, 'a FileList can only be built this way');
  assert.match(body, /dispatchEvent\(new Event\('change'/, 'React never sees a bare .files assignment');

  // Both signals, not either: the tile naming *this* file, and send enabled.
  assert.match(body, /textContent[^\n]*includes\(file\.name\)/, 'the tile must name this file');
  assert.match(body, /aria-disabled/, 'and the send control must be enabled again');

  assert.match(body, /attach_timeout/, 'a failure is named so the caller can fall back');
  // A half-uploaded file rides along on whatever is sent next, and the caller
  // is about to send the same output as text.
  assert.ok(
    (body.match(/attach\.remove/g) ?? []).length >= 2,
    'anything staged is cleared both before attaching and on failure',
  );
});

test('only ChatGPT declares it can take a file', () => {
  // DeepSeek and Gemini keep the part chain. The adapter is the only honest
  // source for this — a second list in the agent would be a second thing to
  // forget to update, which is exactly how the options page drifted before.
  // Inside `selectors`, because that object is what every page function is
  // handed. Declared as a sibling of it instead, `pageAttach` never sees it and
  // returns attach_unsupported for a site that can perfectly well attach —
  // which is exactly what the first live run did.
  assert.ok(SITES.chatgpt.selectors.attach, 'ChatGPT can attach');
  assert.equal(SITES.chatgpt.selectors.attach.input, 'input#upload-files');
  assert.equal(SITES.chatgpt.attach, undefined, 'and not on the site object, where nothing reads it');
  for (const id of EXPECTED.filter((s) => s !== 'chatgpt')) {
    assert.equal(SITES[id].selectors.attach, undefined, `${id} must not claim it can attach`);
  }
});

test('each adapter has a matching host permission', () => {
  // Without the permission the adapter cannot run, and the failure surfaces
  // as permission_not_granted at relay time rather than at load.
  const hosts = manifest.host_permissions ?? [];
  const expectedHosts = {
    chatgpt: 'https://chatgpt.com/*',
    claude: 'https://claude.ai/*',
    gemini: 'https://gemini.google.com/*',
    deepseek: 'https://chat.deepseek.com/*',
  };
  for (const [id, host] of Object.entries(expectedHosts)) {
    assert.ok(hosts.includes(host), `manifest is missing the host permission for ${id}`);
  }
  // The agent's own origin, plus one per adapter, and nothing else.
  assert.equal(hosts.length, EXPECTED.length + 1, 'no stray host permissions beyond the adapters');
  assert.ok(hosts.includes('http://127.0.0.1/*'));
});

test('the options page reports access state for every adapter', () => {
  for (const id of EXPECTED) {
    assert.match(optionsSource, new RegExp(`id: '${id}'`), `options page does not list ${id}`);
  }
});

test('site permissions are granted at install, and nothing asks for them', () => {
  // Reversed deliberately (D49). Installing AIDA now carries consent to drive
  // all seven logged-in sessions; the alternative was a Grant click per site
  // per profile, blocked by a native bubble CDP cannot reach (D31).
  assert.equal(manifest.optional_host_permissions, undefined,
    'nothing may be optional now — a half-optional set is the one state no UI explains');

  // `permissions.request` does not work on required hosts, so any surviving
  // *call* is a button that silently does nothing. Matched with the receiver
  // and the paren so that prose about the API does not count as one.
  const panelSource = readFileSync(join(root, 'extension', 'sidepanel', 'panel.js'), 'utf8');
  for (const source of [panelSource, optionsSource]) {
    assert.doesNotMatch(source, /chrome\.permissions\.request\(/);
    assert.doesNotMatch(source, /chrome\.permissions\.remove\(/);
  }

  // The check itself must stay: Chrome's Site access control can still
  // withhold a required host, and that has to fail loudly rather than as a
  // mystery timeout.
  const webchatSource = readFileSync(join(root, 'extension', 'lib', 'webchat.js'), 'utf8');
  assert.match(webchatSource, /permissions\.contains/);
  assert.match(webchatSource, /permission_not_granted/);
});

test('any two distinct adapters can be relay peers', async () => {
  // Adding a site should not require touching the relay — it only passes
  // site ids through to the bridge.
  const seen = [];
  const bridge = {
    call(method, params) {
      if (method === 'webchat.submit') {
        seen.push(params.site);
        return Promise.resolve({ before: 0 });
      }
      return Promise.resolve({ generating: false, started: true, text: `reply from ${params.site}` });
    },
  };

  const relay = createRelay({ bridge, config: {} });
  const run = relay.start({
    peers: ['gemini', 'deepseek'],
    goal: 'compare',
    limits: { pollIntervalMs: 5, quietMs: 5, turnGapMs: 5, maxTurns: 2, turnTimeoutMs: 3000 },
  });

  await new Promise((resolve, reject) => {
    const deadline = Date.now() + 5000;
    const tick = () => {
      if (relay.get(run.id)?.endedAt) return resolve();
      if (Date.now() > deadline) return reject(new Error('relay did not finish'));
      setTimeout(tick, 10);
    };
    tick();
  });

  assert.deepEqual(seen, ['gemini', 'deepseek']);
});

test('ChatGPT says how it refuses a message, and no other site claims to', () => {
  // The limit is server-side and contextual - measured, 300,000 characters went
  // through in a fresh conversation and 360,000 was refused in a long one - and
  // nothing on the page hints at it beforehand. It cannot be predicted by
  // counting; it can only be reacted to.
  assert.equal(SITES.chatgpt.selectors.refusal.retryAsPaste, true);
  assert.match(SITES.chatgpt.selectors.refusal.phrase, /too long/);
  for (const [id, site] of Object.entries(SITES)) {
    if (id === 'chatgpt') continue;
    assert.equal(site.selectors.refusal, undefined, `${id} has not been measured for this`);
  }
});

test('landing is not the same as being accepted', () => {
  // ChatGPT clears the composer on a refusal and writes the refusal into the
  // transcript as a turn attributed to the *user*. Both signals that say "it
  // went" therefore fire, and the run waits for a reply that is never coming.
  const src = readFileSync(new URL('../../extension/lib/sites/index.js', import.meta.url), 'utf8');
  const submit = src.slice(src.indexOf('export async function pageSubmit'));
  const landed = submit.indexOf('if (!landed) {');
  const refusal = submit.indexOf('const refused = await refusalTurn(sel, before);');
  assert.ok(landed > 0 && refusal > landed, 'the refusal is checked after landing, not before');
  // Only among turns that appeared after this submit: an older message quoting
  // the sentence is somebody talking about the limit, not hitting it.
  assert.ok(src.includes('said: document.querySelectorAll('), 'the user turns are counted first');
  assert.ok(src.includes('turns.length > before.said'), 'and only newer ones are searched');
});

test('a message past the ceiling a site declares never touches the composer', () => {
  // Everything downstream can recover from a refusal, and does - but it costs
  // a full round trip to find out: type a quarter of a megabyte, wait five
  // seconds for a send control that is never going to enable, and only then
  // paste. A size known to be refused is known before any of that.
  //
  // The behaviour of each path is covered in page-submit.test.js, against a
  // fake page. What is asserted here is the shape a site declares.
  const chatgpt = SITES.chatgpt.selectors.refusal;
  assert.equal(chatgpt.pasteOverBytes, 256 * 1024);
  for (const [id, site] of Object.entries(SITES)) {
    if (id === 'chatgpt') continue;
    assert.equal(site.selectors.refusal, undefined, `${id} declares no ceiling it cannot enforce`);
  }

  const src = readFileSync(new URL('../../extension/lib/sites/index.js', import.meta.url), 'utf8');
  const submit = src.slice(src.indexOf('export async function pageSubmit'));
  const body = submit.slice(0, submit.indexOf(String.fromCharCode(10) + 'export '));

  // Bytes, not characters: it is what the site receives, and a result is not
  // always ASCII.
  assert.match(body, /new TextEncoder\(\)\.encode\(prompt\)\.length > ceiling/);
  // Checked before anything is typed, which is the whole point of it.
  assert.ok(body.indexOf('pasteOverBytes') < body.indexOf("execCommand('insertText'"));

  // All three ways of deciding a message must go as a file give one answer.
  const calls = body.match(/sendAsFile\(\)/g) ?? [];
  assert.ok(calls.length >= 4, `over the ceiling, disabled send, and a refusal turn: ${calls.length}`);
});

test('a refused message is offered again as a paste, which the site turns into a file', () => {
  // ChatGPT's own way around its own limit. execCommand cannot do this: the
  // conversion is bound to the paste event, not to how much text the editor
  // ends up holding.
  const src = readFileSync(new URL('../../extension/lib/sites/index.js', import.meta.url), 'utf8');
  const fn = src.slice(src.indexOf('async function pasteAsFile'));
  // Nested in pageSubmit now, so the closing brace is indented.
  const body = fn.slice(0, fn.search(new RegExp('\\n  }')));
  assert.ok(body.includes("new ClipboardEvent('paste'"));
  // AIDA's content script cancels plain-text pastes to stop them becoming
  // files. This one wants exactly that, so it says so.
  assert.ok(body.includes("setAttribute('data-aida-paste', '1')"));
  assert.ok(body.includes("removeAttribute('data-aida-paste')"), 'and always takes it back off');
  // The upload is server-side, so the card takes a moment; sending before it
  // lands sends an empty composer.
  assert.ok(body.indexOf('paste_not_converted') < body.indexOf('pressSend(send)'));
  // And pressed the way a mouse presses it. `.click()` was measured doing
  // nothing here: the file card stayed staged beside an enabled send button.
  assert.ok(!body.includes('send.click()'), 'a bare .click() does not send on ChatGPT');
});

test('the content script stands aside for AIDA own paste', () => {
  const script = readFileSync(new URL('../../extension/content/chatgpt-paste.js', import.meta.url), 'utf8');
  assert.ok(script.includes("const DELIBERATE = 'data-aida-paste'"));
  assert.ok(script.includes('if (document.documentElement.hasAttribute(DELIBERATE)) return;'));
  // First thing in the handler, before any other decision.
  const handler = script.slice(script.indexOf("'paste',"));
  assert.ok(handler.indexOf('DELIBERATE') < handler.indexOf('clipboardData'));
});

test('the editor is asked what it holds with the whitespace taken out', () => {
  // What a rich-text editor reports is not the string that was put into it.
  // Lexical wraps every line in a paragraph and innerText puts a blank line
  // between blocks, so CRLF-separated digits come back LF-LF separated: two
  // differences at once, the line endings and the doubling. Comparing raw text
  // therefore failed for every multi-line prompt, which is nearly every result.
  const src = readFileSync(new URL('../../extension/lib/sites/index.js', import.meta.url), 'utf8');
  const grab = (name) => {
    // Indented now: these live inside pageSubmit, because only its source ships.
    const line = src.split(/\r?\n/).find((l) => l.trim().startsWith(`const ${name} =`));
    assert.ok(line, `${name} is defined`);
    return line;
  };
  // The real definitions, evaluated, not a copy of them.
  const { signatureOf, holds } = new Function(
    [grab('SIGNATURE_CHARS'), grab('squash'), grab('signatureOf'), grab('holds'),
      'return { squash, signatureOf, holds };'].join(';'),
  )();

  const CRLF = String.fromCharCode(13, 10);
  const LF = String.fromCharCode(10);
  const digits = ['1', '2', '3', '4', '5'];
  const tail = 'AIDA_RESULT - treat this as the result';
  // What AIDA types, and what the composer says it holds.
  const prompt = digits.join(CRLF) + CRLF + tail;
  const reported = digits.join(LF + LF) + LF + LF + tail;

  assert.equal(reported.includes(prompt.slice(0, 20)), false, 'this is what used to be compared');
  assert.equal(holds(reported, signatureOf(prompt)), true, 'and this is what is compared now');
  // An empty composer must still read as empty, or a refusal is never noticed.
  assert.equal(holds('', signatureOf(prompt)), false);
  assert.equal(holds('something else entirely', signatureOf(prompt)), false);
  // A single-line prompt keeps working exactly as it did.
  assert.equal(holds('hello world', signatureOf('hello world')), true);
});

test('every check of what the composer holds goes through it', () => {
  // Four places compared raw text: the two deciding whether execCommand worked,
  // the wait for the editor, and the wait for the message to leave. One left
  // behind is one multi-line prompt still broken.
  const src = readFileSync(new URL('../../extension/lib/sites/index.js', import.meta.url), 'utf8');
  const submit = src.slice(src.indexOf('export async function pageSubmit'));
  assert.equal((submit.match(/holds\(/g) || []).length, 4, 'all four comparisons');
  assert.ok(!/includes\(prompt\.slice\(/.test(submit), 'and none of them raw');
});

test('a refusal too small to become a file is handed back for a real attachment', () => {
  // A 2,333-character result was refused in a conversation with two turns in
  // it: what is full is the conversation, not the message. ChatGPT only
  // converts a paste above roughly ten thousand characters, so there is no file
  // card to be had that way - the caller attaches a real one, as it already does.
  const src = readFileSync(new URL('../../extension/lib/sites/index.js', import.meta.url), 'utf8');
  assert.ok(src.includes("error: 'send_rejected', before, refused: true, detail: asFile.error"));
  // And a paste that did not convert is cleared, so it is not left sitting in
  // front of whatever the caller tries next.
  const fn = src.slice(src.indexOf('async function pasteAsFile'));
  const upTo = fn.indexOf('paste_not_converted');
  assert.ok(fn.lastIndexOf("document.execCommand('delete')", upTo) > 0, 'the composer is cleared first');
});
