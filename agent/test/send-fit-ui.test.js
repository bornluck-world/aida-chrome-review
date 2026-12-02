import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * Send when the conversation no longer fits (D490): text alone goes to the
 * agent's queue, which compacts and sends it; with attachments the panel
 * compacts with the box locked, and a message whose conversation was left
 * meanwhile is not sent into the other one but kept for its own.
 */

const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');

function slice(name) {
  const at = panelJs.indexOf(`function ${name}(`);
  assert.ok(at > 0, `${name} is in panel.js`);
  const from = panelJs.startsWith('async ', at - 6) ? at - 6 : at;
  return panelJs.slice(from, panelJs.indexOf('\n}\n', at) + 2);
}

function constant(name) {
  const m = panelJs.match(new RegExp(`^const ${name} = .*;$`, 'm'));
  assert.ok(m, `${name} is in panel.js`);
  return m[0];
}

function submitHandler() {
  const from = panelJs.indexOf("el('composer').addEventListener('submit'");
  return panelJs.slice(from, panelJs.indexOf('\n});\n', from));
}

test('Send that needs fitting: to the queue, said, attachments by path (D528); one that cannot be queued compacted here, locked; never into another conversation', () => {
  const body = submitHandler();
  const fitAt = body.indexOf('const fit = needsFit();');
  assert.ok(fitAt > 0);
  const fit = body.slice(fitAt);
  assert.match(fit, /if \(await queueMessage\(text, \{ quiet: true \}\)\) \{\n\s+notice\(`Compacting first to fit \$\{fit\.model \?\? 'this model'\}'s \$\{fit\.size\.toLocaleString\(\)\}-token window; your message is in the queue and goes when that is done\.`\);\n\s+return;\n\s+\}/);
  assert.match(fit, /const from = session\?\.id;\n\s+const title = session\?\.title \|\| 'New session';\n\s+const fitted = await compactUnderLock\(\{ fit \}\);/);
  assert.match(fit, /if \(session\?\.id !== from\) \{\n\s+holdMessage\(from, text\);\n[\s\S]*?if \(input\.value\.trim\(\) === text\) input\.value = '';\n\s+notice\(`Not sent: you moved to another conversation while “\$\{title\}” was compacted\. Your message is back in its box when you open it again; closing the panel before then loses it\.`\);\n\s+return;\n\s+\}/);
  assert.ok(fit.indexOf('session?.id !== from') < fit.indexOf('if (!fitted)'), 'the conversation is asked first, whatever the compaction did');
  assert.ok(fit.indexOf('if (!fitted)') < fit.indexOf("input.value = '';\n  // Back to one line"), 'cleared only once it goes');
  // Back in its box when it is opened again.
  const open = slice('openSessionNow');
  assert.match(open, /restoreHeldMessage\(id\);\n[\s\S]*?resumeLiveRuns\(\);/);
});

test('the box and Attach are locked while Send compacts, and let go however it ends (D490)', async () => {
  for (const outcome of ['done', 'failed', 'threw']) {
    const states = [];
    const scope = {
      input: { readOnly: false },
      attach: { disabled: false },
      el: (id) => (id === 'attachMore' ? scope.attach : null),
      compactChat: async (options) => {
        states.push([scope.input.readOnly, scope.attach.disabled, options.fit.model]);
        if (outcome === 'threw') throw new Error('gone');
        return outcome === 'done';
      },
    };
    const lock = new Function('scope', `with (scope) { ${slice('compactUnderLock')}\nreturn compactUnderLock; }`)(scope);
    const result = await lock({ fit: { model: 'small' } }).catch((err) => err.message);
    assert.deepEqual(states, [[true, true, 'small']], 'locked while it runs');
    assert.deepEqual([scope.input.readOnly, scope.attach.disabled], [false, false], `let go when it ${outcome}`);
    assert.equal(result, { done: true, failed: false, threw: 'gone' }[outcome]);
  }
  // No Attach button on screen: the box is still locked.
  const scope = { input: { readOnly: false }, el: () => null, compactChat: async () => scope.input.readOnly };
  const lock = new Function('scope', `with (scope) { ${slice('compactUnderLock')}\nreturn compactUnderLock; }`)(scope);
  assert.equal(await lock({ fit: {} }), true);
  assert.equal(scope.input.readOnly, false);
});

test('a message kept for the conversation it was typed in comes back in its box, once, and never over other text (D490)', () => {
  const notices = [];
  const scope = { input: { value: '' }, notice: (t) => notices.push(t) };
  const lifted = new Function('scope', `with (scope) { ${panelJs.match(/^const heldMessages = .*$/m)[0]}\n${slice('holdMessage')}\n${slice('restoreHeldMessage')}\nreturn { holdMessage, restoreHeldMessage, heldMessages }; }`)(scope);
  lifted.holdMessage('s-a', 'my question');
  lifted.holdMessage(null, 'nowhere');
  lifted.holdMessage('s-b', '');
  assert.deepEqual([...lifted.heldMessages.keys()], ['s-a']);
  lifted.restoreHeldMessage('s-b');
  assert.equal(scope.input.value, '', 'not another conversation\'s');
  lifted.restoreHeldMessage('s-a');
  assert.equal(scope.input.value, 'my question');
  scope.input.value = '';
  lifted.restoreHeldMessage('s-a');
  assert.equal(scope.input.value, '', 'once');

  lifted.holdMessage('s-a', 'x'.repeat(100));
  scope.input.value = 'typed since';
  lifted.restoreHeldMessage('s-a');
  assert.equal(scope.input.value, 'typed since', 'what is in the box stays');
  assert.deepEqual(notices, [`A message you did not send here: “${'x'.repeat(79)}…”. It was not put in the box, which already has text.`]);
  lifted.holdMessage('s-a', 'short one');
  lifted.restoreHeldMessage('s-a');
  assert.equal(notices.at(-1), 'A message you did not send here: “short one”. It was not put in the box, which already has text.');
  assert.equal(lifted.heldMessages.size, 0);
});

test('queueMessage says whether it queued; the row of one being sent says it is compacted first (D490)', async () => {
  const sent = [];
  const notices = [];
  let reply = { ok: true, data: { queue: { prompts: [] } } };
  const scope = {
    session: { id: 's-a' },
    attachedTabsContext: [],
    input: { value: 'hi' },
    MSG: { QUEUE_ADD: 'add' },
    send: async (type, body) => { sent.push([type, body]); return reply; },
    notice: (t) => notices.push(t),
    explainReply: (r) => r.detail,
    renderQueueCard: () => {},
    updateAttachmentUI: () => {},
    uploadBlob: async () => ({ ok: false }),
    nameWithExtension: (n) => n,
    formatBytes: (n) => `${n} B`,
  };
  const queueMessage = new Function('scope', `with (scope) {
    ${constant('PICTURE_INLINE')}
    ${constant('PICTURE_QUEUED')}
    ${slice('imageReference')}
    ${slice('queuedText')}
    ${slice('queueMessage')}
    return queueMessage; }`)(scope);
  assert.equal(await queueMessage('hi'), true);
  assert.equal(scope.input.value, '');
  reply = { ok: false, detail: 'too long' };
  assert.equal(await queueMessage('again'), false);
  assert.equal(scope.input.value, 'again', 'back in the box');
  reply = { ok: true, data: { queue: { prompts: [] } } };
  // A picture that could not be saved cannot be queued: said, unless the caller has another way.
  scope.attachedTabsContext = [{ image: true, name: 'shot.png', blob: { type: 'image/png' } }];
  assert.equal(await queueMessage('with a picture'), false);
  assert.match(notices.at(-1), /Could not save shot\.png to Files, so it can't be queued/);
  const said = notices.length;
  assert.equal(await queueMessage('with a picture', { quiet: true }), false);
  assert.equal(notices.length, said, 'quiet');
  scope.session = null;
  assert.equal(await queueMessage('no conversation'), false);
  assert.equal(sent.length, 2);

  const state = { locked: false };
  const stateOf = new Function('scope', `with (scope) { ${slice('queueEntryState')}\nreturn queueEntryState; }`)({
    queueView: null,
    conversationLocked: () => state.locked,
    queueTaskState: () => 'task',
  });
  assert.equal(stateOf({ kind: 'prompt', now: true }, true), 'sending now');
  state.locked = true;
  assert.equal(stateOf({ kind: 'prompt', now: true }, true), 'compacting to fit, then sent');
  assert.equal(stateOf({ kind: 'answer', now: true }, true), 'sending now', 'only the person\'s message is said so');
  // Queued while it is compacted (D528): it goes once that is done.
  assert.equal(stateOf({ kind: 'prompt' }, true), 'after compacting · sent next');
  assert.equal(stateOf({ kind: 'prompt' }, false), 'after compacting · waiting');
  assert.equal(stateOf({ kind: 'prompt', steer: true }, true), 'steer · next round', 'a steer waits for a turn');
  assert.equal(stateOf({ kind: 'answer' }, true), 'answered · sent next', 'an answer is not the person\'s');
  state.locked = false;
  assert.equal(stateOf({ kind: 'prompt' }, true), 'sent next');
});
