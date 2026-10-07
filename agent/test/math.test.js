import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { parseTex, texText } from '../../extension/sidepanel/math.js';
import { parseMarkdown, parseInline, mathNode } from '../../extension/sidepanel/markdown.js';

/** TeX in an answer (math.js), and where markdown.js finds it. */

const tex = (src) => texText(parseTex(src));
const maths = (spans) => spans.filter((s) => s.type === 'math').map((s) => [s.tex, s.display]);

test('symbols, words and spacing: the arrows from the Antigravity findings read as arrows', () => {
  assert.equal(tex(String.raw`\text{85} \longrightarrow \text{87} \longrightarrow \text{89}`), '85 ⟶ 87 ⟶ 89');
  assert.equal(tex(String.raw`a \times b \leq \infty`), 'a × b ≤ ∞');
  assert.equal(tex(String.raw`\alpha + \beta = \gamma`), 'α + β = γ');
  assert.equal(tex(String.raw`\text{a  b}`), 'a  b', 'a text argument keeps its spaces');
  assert.equal(tex(String.raw`\mathbb{R}`), 'ℝ');
  assert.equal(tex(String.raw`\hat{x}`), 'x̂');
  assert.equal(tex(String.raw`\left( x \right)`), '(x)', 'sizing is dropped');
});

test('minus is a sign at the start and after an operator, subtraction between terms', () => {
  assert.equal(tex('-x'), '−x');
  assert.equal(tex('a - b'), 'a − b');
  assert.equal(tex('a = -b'), 'a = −b');
  assert.equal(tex('e^{-x}'), 'e^(−x)');
});

test('superscripts, subscripts, fractions and roots are structure, not text', () => {
  assert.deepEqual(parseTex('n^2'), [{ t: 'text', text: 'n' }, { t: 'sup', nodes: [{ t: 'text', text: '2' }] }]);
  assert.deepEqual(parseTex('x_{ij}'), [{ t: 'text', text: 'x' }, { t: 'sub', nodes: [{ t: 'text', text: 'ij' }] }]);
  assert.deepEqual(parseTex('x_i^2'), [{ t: 'text', text: 'x' }, { t: 'subsup', sub: [{ t: 'text', text: 'i' }], sup: [{ t: 'text', text: '2' }] }],
    'both scripts on one base are one node, drawn stacked');
  assert.equal(tex(String.raw`\sum^{n}_{i=1}`), '∑_(i = 1)^(n)', 'in either order');
  assert.equal(tex(String.raw`\frac{a+b}{2}`), '(a + b)/(2)');
  const [root] = parseTex(String.raw`\sqrt[3]{x}`);
  assert.deepEqual([root.t, texText(root.index), texText(root.nodes)], ['sqrt', '3', 'x']);
  assert.equal(tex(String.raw`\log_2 n`), 'log_(2)n', 'no space between a function and its subscript');
  assert.equal(tex(String.raw`\sin x`), 'sin\u2009x');
});

test('what it does not know is left as written, braces and all, and nothing throws', () => {
  assert.equal(tex(String.raw`\unknown{x}{y}`), String.raw`\unknown{x}{y}`);
  for (const broken of ['{', '}', '\\', '^', '_', String.raw`\frac{a`, String.raw`\text{`, String.raw`\sqrt[`, '$$']) {
    assert.doesNotThrow(() => parseTex(broken), broken);
  }
});

test('the reported line: $$ … $$ inside a list item is display maths', () => {
  const src = [
    '- **Strict Step Progression**: the suffix progressed:',
    String.raw`$$\text{85} \longrightarrow \text{87} \longrightarrow \text{89}$$`,
    String.raw`with the label lagging by 1: $$\text{84} \longrightarrow \text{86}$$`,
  ].join('\n');
  const [list] = parseMarkdown(src);
  const [para] = list.items[0];
  assert.deepEqual(maths(para.spans), [
    [String.raw`\text{85} \longrightarrow \text{87} \longrightarrow \text{89}`, true],
    [String.raw`\text{84} \longrightarrow \text{86}`, true],
  ]);
  assert.equal(para.spans.some((s) => s.type === 'text' && s.text.includes('$$')), false, 'no dollars left on screen');
});

test('the four delimiters, and a single $ only where it cannot be money', () => {
  assert.deepEqual(maths(parseInline(String.raw`see \(x^2\) and \[y\]`)), [['x^2', false], ['y', true]]);
  assert.deepEqual(maths(parseInline('the cost is $O(n^2)$ here')), [['O(n^2)', false]]);
  assert.deepEqual(maths(parseInline('it costs $5 and $10 a month')), [], 'money stays prose');
  assert.deepEqual(maths(parseInline('between $ 5 and 6 $ dollars')), [], 'a space inside the opening is not maths');
  assert.deepEqual(maths(parseInline('$x$5')), [], 'a digit after the close is money');
  assert.equal(parseInline(String.raw`\$x\$`).map((s) => s.text).join(''), '$x$', '`\\$` is a dollar');
  assert.deepEqual(maths(parseInline('a $$x^2 still streaming')), [], 'unclosed is shown as written');
  assert.deepEqual(maths(parseInline('`$x$` in code')), [], 'code is literal');
});

test('a $$ block on its own lines, across a blank line, is one display formula', () => {
  const blocks = parseMarkdown(['before', '', '$$', 'a = b', '', 'c = d', '$$', '', 'after'].join('\n'));
  assert.deepEqual(blocks.map((b) => b.type), ['paragraph', 'math', 'paragraph']);
  assert.equal(blocks[1].tex, 'a = b\n\nc = d');
  const bracket = parseMarkdown(['\\[', 'x', '\\]'].join('\n'));
  assert.deepEqual(bracket.map((b) => [b.type, b.tex]), [['math', 'x']]);
  // Never closed: not a block, and the text is still there.
  const open = parseMarkdown(['$$', 'x = 1'].join('\n'));
  assert.equal(open[0].type, 'paragraph');
});

test('drawn as nodes — sup, sub, a stacked fraction — with the source as the tooltip, never HTML', () => {
  const saved = globalThis.document;
  const node = (tag) => ({
    tag, className: '', title: '', children: [],
    append(...kids) { this.children.push(...kids); },
  });
  globalThis.document = { createElement: node, createTextNode: (text) => ({ text }) };
  try {
    const host = mathNode(String.raw`\frac{1}{n^2}`, true);
    assert.equal(host.className, 'md-math is-display');
    assert.equal(host.title, String.raw`\frac{1}{n^2}`);
    const [frac] = host.children;
    assert.equal(frac.className, 'md-frac');
    const [num, den] = frac.children;
    assert.deepEqual([num.className, den.className], ['md-num', 'md-den']);
    assert.equal(den.children[1].tag, 'sup');
  } finally {
    globalThis.document = saved;
  }
  for (const file of ['math.js', 'markdown.js']) {
    const code = readFileSync(new URL(`../../extension/sidepanel/${file}`, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    assert.doesNotMatch(code, /innerHTML|outerHTML|insertAdjacentHTML/, `${file} builds nodes`);
  }
});
