import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { parseMarkdown, parseInline, safeHref } from '../../extension/sidepanel/markdown.js';

const source = readFileSync(new URL('../../extension/sidepanel/markdown.js', import.meta.url), 'utf8');

/** The blocks of a message, by type, for asserting on shape. */
const shape = (src) => parseMarkdown(src).map((b) => b.type);

/** The flat text of a span tree, so an assertion can ignore the nesting. */
function words(spans) {
  return spans.map((s) => (s.type === 'text' || s.type === 'code' ? s.text : words(s.spans ?? []))).join('');
}

test('the renderer builds nodes, and there is no way for it to build html', () => {
  // The whole safety argument of rendering a model's words rests on this: the
  // text is written with `textContent` and text nodes, so markup in an answer
  // is text in the transcript. A test on the source because the property is
  // "this file never learns to do otherwise", not "this input is handled".
  assert.doesNotMatch(source, /\.(?:inner|outer)HTML\s*=|insertAdjacentHTML|createContextualFragment|document\.write/);
  // And the only attribute a message reaches is `href`, which `safeHref` holds.
  assert.doesNotMatch(source, /setAttribute\(/);
});

test('html in an answer is shown, not run', () => {
  const spans = parseInline('before <script>alert(1)</script> after');
  assert.equal(words(spans), 'before <script>alert(1)</script> after');
  assert.ok(spans.every((s) => s.type === 'text'));
});

test('<br> is a line break, in any spelling, and the only tag that is drawn', () => {
  const src = '• Model gemini-3.8-flash-low<br>• thinkingConfig: { includeThoughts: true }<br/>• userAgent<BR />end';
  const spans = parseInline(src);
  assert.deepEqual(spans.map((s) => s.type), ['text', 'br', 'text', 'br', 'text', 'br', 'text']);
  assert.equal(words(spans), '• Model gemini-3.8-flash-low• thinkingConfig: { includeThoughts: true }• userAgentend');
  const wrapped = parseInline('a<br>\nb');
  assert.deepEqual(wrapped.map((s) => s.type), ['text', 'br', 'text']);
  assert.equal(wrapped[2].text, 'b', 'a newline after it is not a second break');
  assert.deepEqual(parseInline('a<br class="x">b').map((s) => s.type), ['text'], 'a br with anything in it is text');
  assert.deepEqual(parseInline('`a<br>b`').map((s) => s.type), ['code'], 'literal in code');
  // Where models write it most: inside a table cell, which is parsed inline.
  const [table] = parseMarkdown('| a | b |\n|---|---|\n| one<br>two | x |');
  assert.deepEqual([table.type, table.rows[0][0]], ['table', 'one<br>two']);
  assert.deepEqual(parseInline(table.rows[0][0]).map((s) => s.type), ['text', 'br', 'text']);
});

test('a link keeps its label and its address', () => {
  const [link] = parseInline('see [the docs](https://example.com/a) now').filter((s) => s.type === 'link');
  assert.equal(link.href, 'https://example.com/a');
  assert.equal(words(link.spans), 'the docs');
});

test('a link whose scheme is refused becomes its own label', () => {
  // Not dropped and not repaired: the reader sees the words the model wrote,
  // and there is nothing to click.
  const spans = parseInline('[click me](javascript:alert)');
  assert.ok(!spans.some((s) => s.type === 'link'));
  assert.equal(words(spans), 'click me');
});

test('safeHref allows the three schemes a transcript has a use for', () => {
  assert.equal(safeHref('https://a.example/b'), 'https://a.example/b');
  assert.equal(safeHref('http://a.example'), 'http://a.example');
  assert.equal(safeHref('mailto:a@b.example'), 'mailto:a@b.example');
  assert.equal(safeHref('//a.example/b'), 'https://a.example/b');
  for (const bad of ['javascript:alert(1)', 'JaVaScript:alert(1)', 'data:text/html,x', 'vbscript:x', 'chrome://settings', '/relative', '#anchor']) {
    assert.equal(safeHref(bad), null, bad);
  }
  // A scheme split by whitespace or a control character is the same scheme.
  assert.equal(safeHref('java\tscript:alert(1)'), null);
  assert.equal(safeHref('java\nscript:alert(1)'), null);
});

test('a url written on its own is a link, and the full stop after it is not', () => {
  const spans = parseInline('see https://example.com/a/b. next');
  const link = spans.find((s) => s.type === 'link');
  assert.equal(link.href, 'https://example.com/a/b');
  assert.equal(words(spans), 'see https://example.com/a/b. next');
});

test('an image is a link, never a fetch', () => {
  const spans = parseInline('![a chart](https://tracker.example/p.png)');
  const link = spans.find((s) => s.type === 'link');
  assert.equal(link.href, 'https://tracker.example/p.png');
  assert.equal(words(link.spans), 'a chart');
  assert.ok(!spans.some((s) => s.type === 'image'));
});

test('code spans are literal, so the punctuation inside them survives', () => {
  const spans = parseInline('run `a*b*c` and `--flag`');
  const codes = spans.filter((s) => s.type === 'code').map((s) => s.text);
  assert.deepEqual(codes, ['a*b*c', '--flag']);
  assert.ok(!spans.some((s) => s.type === 'em'));
});

test('emphasis reads as written, and an identifier is not emphasis', () => {
  assert.equal(parseInline('**bold**')[0].type, 'strong');
  assert.equal(parseInline('*soft*')[0].type, 'em');
  assert.equal(parseInline('~~gone~~')[0].type, 'strike');
  const both = parseInline('***both***')[0];
  assert.equal(both.type, 'strong');
  assert.equal(both.spans[0].type, 'em');
  // The case this rule exists for: a variable name is not three italics.
  const snake = parseInline('call snake_case_name now');
  assert.ok(snake.every((s) => s.type === 'text'));
  // And multiplication is not emphasis either.
  assert.ok(parseInline('a * b * c').every((s) => s.type === 'text'));
});

test('a message is read as its blocks', () => {
  const src = [
    '# Title',
    '',
    'A paragraph.',
    '',
    '> quoted',
    '',
    '---',
    '',
    '- one',
    '- two',
  ].join('\n');
  assert.deepEqual(shape(src), ['heading', 'paragraph', 'quote', 'rule', 'list']);
  assert.equal(parseMarkdown(src)[0].level, 1);
});

test('a soft break inside a paragraph is kept', () => {
  // The model meant those to be two lines; `pre-wrap` in the panel shows them
  // as two lines, and joining them with a space would run an address together.
  const [para] = parseMarkdown('line one\nline two');
  assert.equal(words(para.spans), 'line one\nline two');
});

test('a fence is code, named by its language', () => {
  const [block] = parseMarkdown('```powershell\nGet-Date\n```');
  assert.equal(block.type, 'code');
  assert.equal(block.lang, 'powershell');
  assert.equal(block.text, 'Get-Date');
  assert.equal(block.closed, true);
});

test('a fence still open is code to the end of what has arrived', () => {
  // The ordinary state of a reply mid-stream. Reading it as a paragraph would
  // make code flicker into prose and back on the token that closes it.
  const [block] = parseMarkdown('```js\nconst x = 1;');
  assert.equal(block.type, 'code');
  assert.equal(block.closed, false);
  assert.equal(block.text, 'const x = 1;');
});

test('a list nests, and carries a fence inside an item', () => {
  const src = [
    '1. First',
    '2. Second',
    '   - nested a',
    '   - nested b',
    '3. Third:',
    '',
    '   ```powershell',
    '   Get-Date',
    '   ```',
  ].join('\n');
  const [list] = parseMarkdown(src);
  assert.equal(list.type, 'list');
  assert.equal(list.ordered, true);
  assert.equal(list.items.length, 3);
  assert.deepEqual(list.items[1].map((b) => b.type), ['paragraph', 'list']);
  assert.equal(list.items[1][1].items.length, 2);
  const [, fence] = list.items[2];
  assert.equal(fence.type, 'code');
  assert.equal(fence.text, 'Get-Date');
});

test('an ordered list starts where it says it does', () => {
  const [list] = parseMarkdown('3. three\n4. four');
  assert.equal(list.start, 3);
});

test('a blank line between items makes the list loose', () => {
  assert.equal(parseMarkdown('- a\n- b')[0].loose, false);
  assert.equal(parseMarkdown('- a\n\n- b')[0].loose, true);
});

test('a table keeps its alignment and squares off its rows', () => {
  const src = [
    '| Name | Size |',
    '| :--- | ---: |',
    '| a | 1 |',
    '| b |',
  ].join('\n');
  const [table] = parseMarkdown(src);
  assert.equal(table.type, 'table');
  assert.deepEqual(table.head, ['Name', 'Size']);
  assert.deepEqual(table.align, ['left', 'right']);
  assert.equal(table.rows.length, 2);
  // A short row is not a shorter table: the renderer walks the header, so the
  // missing cell is drawn empty rather than pulling the row out of line.
  assert.equal(table.rows[1].length, 1);
});

test('a line of pipes with no rule under it is a paragraph', () => {
  assert.deepEqual(shape('a | b | c'), ['paragraph']);
});

test('an escaped delimiter is the character, not the markup', () => {
  const spans = parseInline('a \\* b \\_c\\_');
  assert.ok(spans.every((s) => s.type === 'text'));
  assert.equal(words(spans), 'a * b _c_');
});

test('an empty message parses to nothing', () => {
  assert.deepEqual(parseMarkdown(''), []);
  assert.deepEqual(parseMarkdown(null), []);
});

test('a code block carries a copy button that adds no words to it', () => {
  const code = source.slice(source.indexOf("case 'code': {"));
  assert.match(code.slice(0, code.indexOf('return pre;')), /pre\.append\(code, copyButton\(block\.text\)\)/,
    'the block copies its own text, not what is on screen');
  const button = source.slice(source.indexOf('function copyButton('));
  const body = button.slice(0, button.indexOf('\n}\n'));
  // The label is CSS from a data attribute, so the rails and a quoted reply,
  // which read a bubble's text, do not pick up "Copy".
  assert.match(body, /dataset\.label = 'Copy'/);
  assert.doesNotMatch(body, /textContent\s*=/);
});

test('copying falls back where the clipboard API is not allowed', async () => {
  // The web panel from another device is plain http, which is not a secure
  // context: there `navigator.clipboard` is missing or refused.
  const { copyText } = await import('../../extension/sidepanel/markdown.js');
  const selected = [];
  const saved = { document: globalThis.document, isSecureContext: globalThis.isSecureContext };
  globalThis.isSecureContext = false;
  globalThis.document = {
    createElement: () => ({ style: {}, value: '', select() { selected.push(this.value); }, remove() {} }),
    body: { append() {} },
    execCommand: (cmd) => cmd === 'copy',
  };
  try {
    assert.equal(await copyText('Get-Date'), true);
    assert.deepEqual(selected, ['Get-Date'], 'the text went through the selection copy');
    globalThis.document.execCommand = () => false;
    assert.equal(await copyText('x'), false, 'and a refusal is reported, not claimed as a copy');
  } finally {
    globalThis.document = saved.document;
    globalThis.isSecureContext = saved.isSecureContext;
  }
});
