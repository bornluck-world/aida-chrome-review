import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * Up and Down in an empty message box bring back what was sent (D627). Lifted
 * and run (D139) against a stand-in box.
 */

const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
const source = (name) => {
  const at = panelJs.indexOf(`function ${name}(`);
  assert.ok(at >= 0, `${name} is in panel.js`);
  return panelJs.slice(at, panelJs.indexOf('\n}\n', at) + 2);
};
const line = (name) => panelJs.match(new RegExp(`^const ${name} = .*;$`, 'm'))[0];

function lift({ messages = [], queueView = null } = {}) {
  const input = {
    value: '', selectionStart: 0, selectionEnd: 0, readOnly: false, scrollTop: 0, scrollHeight: 40, events: 0,
    dispatchEvent() { this.events += 1; },
    setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; },
  };
  const api = new Function('input', 'messages', 'queueView', `
    let session = { id: 's1' };
    let recalled = null;
    ${line('PICTURE_INLINE')}
    ${line('PICTURE_QUEUED')}
    ${source('queueEntries')}
    ${source('sentPrompts')}
    ${source('recallPrompt')}
    return { recallPrompt, sentPrompts, open: (id) => { session = { id }; } };
  `)(input, messages, queueView);
  const press = (key, extra = {}) => api.recallPrompt({ key, ...extra });
  return { ...api, input, up: (x) => press('ArrowUp', x), down: (x) => press('ArrowDown', x) };
}

const you = (content, extra = {}) => ({ role: 'user', content, ...extra });
const aida = (content, extra = {}) => ({ role: 'assistant', content, ...extra });
const three = () => lift({ messages: [you('one'), aida('a'), you('two\nlines'), aida('b'), you('three'), aida('c')] });

test('Up steps back through what was sent, and Down forward to an empty box', () => {
  const { up, down, input } = three();
  const seen = [];
  for (const key of [up, up, up, up, down, down, down]) {
    assert.equal(key(), true);
    seen.push(input.value);
  }
  assert.deepEqual(seen, ['three', 'two\nlines', 'one', 'one', 'two\nlines', 'three', '']);
  assert.equal(down(), false, 'nothing newer than an empty box');
  assert.equal(input.value, '');
  assert.ok(input.events > 0, 'the box grows with it');
});

test('the caret goes to the end', () => {
  const { up, input } = three();
  up();
  up();
  assert.equal(input.selectionStart, 'two\nlines'.length);
  assert.equal(input.selectionEnd, 'two\nlines'.length);
});

test('a box with words in it keeps its arrows', () => {
  const { up, down, input } = three();
  input.value = 'a draft';
  assert.equal(up(), false);
  assert.equal(down(), false);
  assert.equal(input.value, 'a draft');
});

test('once the message is changed, or the caret moved into it, the arrows are the box\'s', () => {
  const { up, input } = three();
  up();
  input.value = 'three, changed';
  input.setSelectionRange(14, 14);
  assert.equal(up(), false);
  assert.equal(input.value, 'three, changed');

  const other = three();
  other.up();
  other.input.setSelectionRange(2, 2);
  assert.equal(other.up(), false);
  assert.equal(other.input.value, 'three');
});

test('emptied, it starts from the newest again', () => {
  const { up, input } = three();
  up();
  up();
  input.value = '';
  up();
  assert.equal(input.value, 'three');
});

test('in another conversation, the arrows do not step through the last one\'s', () => {
  const { up, open, input } = three();
  up();
  open('s2');
  assert.equal(up(), false);
  assert.equal(input.value, 'three');
});

test('a key held with another, an input method, and a locked box are left alone', () => {
  const { up, input } = three();
  for (const extra of [{ shiftKey: true }, { ctrlKey: true }, { altKey: true }, { metaKey: true }, { isComposing: true }]) {
    assert.equal(up(extra), false);
  }
  input.readOnly = true;
  assert.equal(up(), false);
  assert.equal(input.value, '');
});

test('with nothing sent, Up does nothing', () => {
  assert.equal(lift().up(), false);
});

test('only what the person wrote: not agents, continues, scheduled fires or reruns', () => {
  const { sentPrompts } = lift({
    messages: [
      you('mine'),
      aida('a', { arrived: [{ kind: 'steer', text: 'a steer' }, { kind: 'answer', text: 'an answer' }, { kind: 'note', text: 'a note' }] }),
      you('a task', { from: { sessionId: 'x' } }),
      you('an answer', { answer: { sessionId: 'x' } }),
      you('Continue', { continued: true }),
      you('a fire', { scheduled: 't1' }),
      you('', { rerun: true, tools: [] }),
      you('a ping', { aside: 'ping' }),
      you('last'),
      you('last'),
    ],
    queueView: {
      sending: { kind: 'prompt', text: 'going' },
      line: [{ kind: 'answer', text: 'no' }, { kind: 'prompt', text: 'waiting' }, { kind: 'scheduled', text: 'no' }],
      tasks: [{ state: 'waiting', text: 'no' }],
    },
  });
  assert.deepEqual(sentPrompts(), ['mine', 'a steer', 'last', 'going', 'waiting']);
});

test('a message sent with a picture comes back as its words, the picture not attached', () => {
  const { sentPrompts } = lift({ messages: [you([
    { type: 'image', mediaType: 'image/png', data: 'x' },
    { type: 'text', text: 'Image on this machine: C:/a.png — the same picture is attached to this message when the model can see.\n\nlook' },
  ])] });
  assert.deepEqual(sentPrompts(), ['Image on this machine: C:/a.png — saved here, not attached to this message: open it with show_files to look at it.\n\nlook']);
});
