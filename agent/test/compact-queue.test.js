import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { schedulerAgent, stubProvider, wait } from './scheduler-kit.js';

/**
 * D528: while a conversation is compacted, what you send is queued and goes
 * when the compaction is done, its attachments by path; a parent's waiting
 * `ask_agent` waits in the child's line (ask-agent.test.js).
 */

const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
const lift = (name) => {
  const at = panelJs.indexOf(`function ${name}(`);
  assert.ok(at > 0, `${name} is in panel.js`);
  const from = panelJs.startsWith('async ', at - 6) ? at - 6 : at;
  return panelJs.slice(from, panelJs.indexOf('\n}\n', at) + 2);
};
const constant = (name) => {
  const m = panelJs.match(new RegExp(`^const ${name} = .*;$`, 'm'));
  assert.ok(m, `${name} is in panel.js`);
  return m[0];
};

test('a message queued while the conversation is compacted waits for it, then goes', async (t) => {
  const provider = stubProvider();
  const kit = await schedulerAgent({ providers: [provider] });
  t.after(() => kit.close());
  const id = kit.sessionId;
  const key = kit.ctx.compactions.start('k-1', { sessionId: id });
  kit.ctx.agentQueue.queuePrompt(id, 'typed while compacting');
  kit.ctx.agentQueue.wake();
  await wait(80);
  assert.deepEqual(kit.asked(), [], 'not sent under the compaction');
  assert.equal(kit.ctx.agentQueue.view(id).line.length, 1, 'waiting in the line');
  kit.ctx.compactions.done(key);
  kit.ctx.agentQueue.wake();
  await kit.until(() => kit.asked().length === 1);
  assert.deepEqual(kit.asked().map((m) => m.content), ['typed while compacting']);
});

/** The panel's queue path, on a stand-in page. */
function queuePage({ attached = [], upload = async () => ({ ok: false }), reply = { ok: true, data: { queue: { prompts: [] } } } } = {}) {
  const scope = {
    sent: [],
    notices: [],
    uploads: [],
    session: { id: 's-a' },
    attachedTabsContext: attached,
    input: { value: '' },
    MSG: { QUEUE_ADD: 'add' },
    send: async (type, body) => { scope.sent.push([type, body]); return reply; },
    notice: (text) => scope.notices.push(text),
    explainReply: (r) => r.detail,
    renderQueueCard: () => {},
    updateAttachmentUI: () => {},
    uploadBlob: async (blob, name) => { scope.uploads.push(name); return upload(blob, name); },
    nameWithExtension: (n) => n,
    formatBytes: (n) => `${n} B`,
  };
  const queueMessage = new Function('scope', `with (scope) {
    ${constant('PICTURE_INLINE')}
    ${constant('PICTURE_QUEUED')}
    ${lift('imageReference')}
    ${lift('queuedText')}
    ${lift('queueMessage')}
    return queueMessage; }`)(scope);
  return { scope, queueMessage };
}

test('queued with its attachments by path: a picture\'s line says it is saved, not attached; pictures are spent, files and picks stay', async () => {
  const saved = { image: true, name: 'shot.png', path: '/h/.aida/uploads/20261202-1-ab.png', savedName: 'shot.png', savedBytes: 10, mediaType: 'image/png' };
  const file = { file: true, path: '/home/me/report.pdf' };
  const pick = { element: true, picked: { selector: '[data-aida="1"]' } };
  const { scope, queueMessage } = queuePage({ attached: [saved, file, pick] });
  const lineOf = (item) => new Function('formatBytes', `${lift('imageReference')}\nreturn imageReference;`)((n) => `${n} B`)(item);
  const box = [lineOf(saved), '', 'File on this machine: /home/me/report.pdf', '', 'Element [data-aida="1"] on tab 3', '', 'look at these'].join('\n');
  assert.equal(await queueMessage(box), true);
  const [type, body] = scope.sent[0];
  assert.equal(type, 'add');
  assert.match(body.text, /^Image on this machine: \/h\/\.aida\/uploads\/20261202-1-ab\.png \(shot\.png\) · 10 B — saved here, not attached to this message: open it with show_files to look at it\.$/m);
  assert.doesNotMatch(body.text, /the same picture is attached to this message/);
  assert.match(body.text, /File on this machine: \/home\/me\/report\.pdf/);
  assert.match(body.text, /Element \[data-aida="1"\] on tab 3/);
  assert.match(body.text, /look at these$/);
  assert.deepEqual(scope.attachedTabsContext, [file, pick], 'the picture is spent, as a sent one is');
  assert.equal(scope.uploads.length, 0, 'saved already, not again');
  // The words the line is written with and the one swapped are the same.
  assert.ok(lineOf(saved).endsWith(new Function(`${constant('PICTURE_INLINE')}; return PICTURE_INLINE;`)()));
});

test('a picture not saved when attached is saved now and its line added; one that cannot be is not queued', async () => {
  const unsaved = { image: true, name: 'pasted image', blob: { type: 'image/png' }, mediaType: 'image/png' };
  const ok = queuePage({
    attached: [unsaved],
    upload: async () => ({ ok: true, data: { path: '/h/.aida/uploads/x.png', name: 'pasted image.png', bytes: 42 } }),
  });
  assert.equal(await ok.queueMessage('what is this'), true);
  assert.deepEqual(ok.scope.uploads, ['pasted image']);
  assert.match(ok.scope.sent[0][1].text, /^Image on this machine: \/h\/\.aida\/uploads\/x\.png \(pasted image\.png\) · 42 B — saved here, not attached to this message: open it with show_files to look at it\.\n\nwhat is this$/);
  assert.deepEqual(ok.scope.attachedTabsContext, []);

  const bad = queuePage({ attached: [unsaved] });
  bad.scope.input.value = 'what is this';
  assert.equal(await bad.queueMessage('what is this'), false);
  assert.equal(bad.scope.sent.length, 0);
  assert.equal(bad.scope.input.value, 'what is this', 'left in the box');
  assert.match(bad.scope.notices[0], /^Could not save pasted image to Files, so it can't be queued: send it once this ends, or remove it\.$/);
  assert.equal(bad.scope.attachedTabsContext.length, 1, 'still attached');
});

test('the panel: Send queues while compacted, says so under the row; the agent card says why it waits', () => {
  const submit = panelJs.slice(panelJs.indexOf("el('composer').addEventListener('submit'"));
  const queueAt = submit.indexOf('if (ownCompaction() || conversationLocked()) {');
  assert.ok(queueAt > 0 && queueAt < submit.indexOf('const refusal = whyCannotSend();'), 'before the refusals');
  assert.match(submit, /if \(ownCompaction\(\) \|\| conversationLocked\(\)\) \{\n\s+if \(input\.readOnly\) return;\n\s+queueMessage\(text\);/, 'not the message this panel is fitting');
  assert.match(panelJs, /pinModelPrompt\(el\('chatModelRow'\), refusal\?\.queues \? null : refusal\);/);
  assert.match(panelJs, /sendBtn\.title = refusal\?\.queues \? refusal\.detail : \(whyCannotSend\(\) \?\? ''\);/);
  assert.match(panelJs, /if \(refusal && !refusal\.loading && !refusal\.queues\) el\('chatModel'\)\?\.focus\(\);/);
  // Steer is for a running turn only, and is not shown while compacting.
  assert.match(panelJs, /if \(el\('steerSend'\)\) el\('steerSend'\)\.hidden = !busy;/);

  // The card, in the child's line.
  const lines = [];
  const card = panelJs.slice(panelJs.indexOf("} else if (event.phase === 'in_queue') {"), panelJs.indexOf("} else if (event.phase === 'queued') {"));
  const draw = new Function('event', 'name', 'setAgentLine', 'working', 'placeLabel', `const asked = null;\nif (false) {\n${card}}`);
  const placeLabel = new Function(`${lift('placeLabel')}\nreturn placeLabel;`)();
  const working = { set: () => {} };
  draw({ phase: 'in_queue', position: 2, reason: 'compacting', agent: { title: 'Price Scout' } }, '#a1', (_, text) => lines.push(text), working, placeLabel);
  draw({ phase: 'in_queue', position: 1, reason: 'task', for: 'Planning', agent: { title: 'Price Scout' } }, '#a1', (_, text) => lines.push(text), working, placeLabel);
  draw({ phase: 'in_queue', position: 3, agent: { title: 'Price Scout' } }, '#a1', (_, text) => lines.push(text), working, placeLabel);
  assert.deepEqual(lines, [
    'In #a1\'s queue · 2nd · waiting for “Price Scout” to finish compacting',
    'In #a1\'s queue · 1st · waiting for “Price Scout” to finish “Planning”\'s task',
    'In #a1\'s queue · 3rd',
  ]);
});
