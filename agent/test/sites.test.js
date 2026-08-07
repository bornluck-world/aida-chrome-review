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
  assert.match(body, /composerText\.includes\(head\)/, 'composer-cleared signal');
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
  const window = Number(body.match(/const sendDeadline = Date\.now\(\) \+ ([\d_]+)/)?.[1].replace(/_/g, ''));
  assert.ok(window >= 10_000, `the send-confirmation window must outlast a slow site, got ${window}ms`);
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
