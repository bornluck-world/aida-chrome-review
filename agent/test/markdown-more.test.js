import test from 'node:test';
import assert from 'node:assert/strict';

import { parseMarkdown, parseInline, renderMarkdown, mathNode } from '../../extension/sidepanel/markdown.js';
import { parseTex, texText, texHeight } from '../../extension/sidepanel/math.js';

/**
 * The markdown a model writes that the renderer used to show as source:
 * links with brackets, parentheses and titles; bare `www.` and email
 * addresses; HTML entities; task lists; GitHub callouts; `math` fences; and
 * the layout parts of TeX — limits, labels, braces, boxes, stretching
 * brackets, matrices, cases and aligned equations.
 */

const links = (spans) => spans.filter((s) => s.type === 'link').map((s) => [s.href, words(s.spans), s.title ?? null]);
function words(spans) {
  return spans.map((s) => (s.type === 'text' || s.type === 'code' ? s.text : words(s.spans ?? []))).join('');
}

/* ---------- links ---------- */

test('a link url keeps its balanced parentheses, and a label its brackets', () => {
  assert.deepEqual(links(parseInline('see [Foo](https://en.wikipedia.org/wiki/Foo_(bar)) here')),
    [['https://en.wikipedia.org/wiki/Foo_(bar)', 'Foo', null]]);
  assert.deepEqual(links(parseInline('[a [b] c](https://x.test/)')), [['https://x.test/', 'a [b] c', null]]);
  assert.deepEqual(links(parseInline('[pointed](<https://x.test/a>)')), [['https://x.test/a', 'pointed', null]]);
});

test('a link title is kept, in any of its three quotes', () => {
  for (const title of ['"The title"', "'The title'", '(The title)']) {
    assert.deepEqual(links(parseInline(`[x](https://x.test/ ${title})`)), [['https://x.test/', 'x', 'The title']], title);
  }
});

test('a link inside a link label is taken apart: an anchor holds no anchor', () => {
  const [outer] = parseInline('[![logo](https://x.test/a.png)](https://x.test/)');
  assert.equal(outer.type, 'link');
  assert.equal(outer.href, 'https://x.test/');
  assert.ok(outer.spans.every((s) => s.type !== 'link'));
  assert.equal(words(outer.spans), 'logo');
});

test('what is not a whole link stays text, and a refused scheme is still drawn as its label', () => {
  // Not a link — though the address in it is still one, on its own.
  assert.deepEqual(links(parseInline('[open](https://x.test/(unbalanced)')).map((l) => l[1]), ['https://x.test/(unbalanced)']);
  assert.deepEqual(links(parseInline('[x](javascript:alert(1))')), []);
  assert.equal(words(parseInline('[x](javascript:alert(1))')), 'x');
});

test('bare addresses: parentheses of their own kept, a sentence\'s left out; www. as https', () => {
  assert.deepEqual(links(parseInline('https://en.wikipedia.org/wiki/Foo_(bar).')), [['https://en.wikipedia.org/wiki/Foo_(bar)', 'https://en.wikipedia.org/wiki/Foo_(bar)', null]]);
  assert.deepEqual(links(parseInline('(see https://x.test/y).')), [['https://x.test/y', 'https://x.test/y', null]]);
  assert.deepEqual(links(parseInline('go to www.example.com, then')), [['https://www.example.com', 'www.example.com', null]]);
  assert.deepEqual(links(parseInline('awww.example.com')), [], 'not from the middle of a word');
  assert.deepEqual(links(parseInline('www.nothing')), [], 'not without a domain');
});

test('an email address is a mailto link; one inside a url, or without a domain, is not', () => {
  assert.deepEqual(links(parseInline('mail first.last+tag@mail.example.co.uk.')), [['mailto:first.last+tag@mail.example.co.uk', 'first.last+tag@mail.example.co.uk', null]]);
  assert.deepEqual(links(parseInline('https://user@host.test/x')).map((l) => l[0]), ['https://user@host.test/x']);
  assert.deepEqual(links(parseInline('a@b and @handle')), []);
  assert.deepEqual(links(parseInline('`me@x.test`')), [], 'code is literal');
});

/* ---------- entities ---------- */

test('entities decode to their characters, as text, and only outside code', () => {
  assert.equal(words(parseInline('a &amp; b &lt;tag&gt; &#39;q&#39; &#x2014; &mdash; &nbsp;')), "a & b <tag> 'q' — —  ");
  assert.deepEqual(parseInline('&lt;script&gt;').map((s) => s.type), ['text'], 'a decoded < is a character, not markup');
  assert.equal(words(parseInline('&#0; &#xD800; &#1114112;')), '� � �');
  assert.equal(words(parseInline('&unknown; & alone &amp')), '&unknown; & alone &amp');
  assert.equal(parseInline('`&amp;`')[0].text, '&amp;');
});

/* ---------- blocks ---------- */

test('a task list knows which items are tasks, done or not, and drops the box from the text', () => {
  const [list] = parseMarkdown('- [ ] write it\n- [x] test it\n- [X] ship it\n- plain item');
  assert.deepEqual(list.tasks, [false, true, true, null]);
  assert.deepEqual(list.items.map((item) => words(item[0].spans)), ['write it', 'test it', 'ship it', 'plain item']);
  assert.equal(parseMarkdown('- a\n- b')[0].tasks, undefined, 'an ordinary list carries nothing extra');
  assert.equal(parseMarkdown('- [link](https://x.test/)')[0].tasks, undefined, 'a link is not a box');
});

test('GitHub callouts: the kind from the first line, the rest as the body', () => {
  const [note] = parseMarkdown('> [!NOTE]\n> Useful **info**.');
  assert.deepEqual([note.type, note.alert, note.blocks.length, words(note.blocks[0].spans)], ['quote', 'note', 1, 'Useful info.']);
  const [warn] = parseMarkdown('> [!warning] Careful here');
  assert.deepEqual([warn.alert, words(warn.blocks[0].spans)], ['warning', 'Careful here']);
  assert.equal(parseMarkdown('> [!OTHER]\n> x')[0].alert, undefined);
  assert.equal(parseMarkdown('> just a quote')[0].alert, undefined);
});

test('a math fence is display maths once closed; other fences, and an open one, are code', () => {
  assert.deepEqual(parseMarkdown('```math\nE = mc^2\n```').map((b) => [b.type, b.tex]), [['math', 'E = mc^2']]);
  assert.equal(parseMarkdown('```math\nE = mc^2').at(0).type, 'code', 'still being written');
  assert.equal(parseMarkdown('```latex\n\\documentclass{article}\n```').at(0).type, 'code', 'LaTeX source is code');
});

/* ---------- TeX layout ---------- */

const only = (src, options) => parseTex(src, options)[0];

test('limits go under and over a large operator in display maths, beside it inline', () => {
  const sum = only(String.raw`\sum_{i=1}^{n}`, { display: true });
  assert.deepEqual([sum.t, texText(sum.base), texText(sum.under), texText(sum.over)], ['stack', '∑', 'i = 1', 'n']);
  assert.equal(only(String.raw`\sum_{i=1}^{n}`).t, 'text', 'inline: the scripts follow it');
  const lim = only(String.raw`\lim_{x \to 0}`, { display: true });
  assert.deepEqual([lim.t, texText(lim.base), texText(lim.under)], ['stack', 'lim', 'x → 0']);
  const forced = only(String.raw`\sum\limits_{k}`);
  assert.equal(forced.t, 'stack', '\\limits forces it inline too');
  const argmax = only(String.raw`\operatorname*{arg\,max}_\theta`, { display: true });
  assert.deepEqual([argmax.t, texText(argmax.base), texText(argmax.under)], ['stack', 'arg max', 'θ']);
  assert.equal(parseTex(String.raw`\int_0^1`, { display: true })[1].t, 'subsup', 'an integral keeps its limits beside it, as TeX does');
});

test('labels over and under: overset, underset, braces, extensible arrows', () => {
  const over = only(String.raw`\overset{?}{=}`);
  assert.deepEqual([over.t, texText(over.base), texText(over.over)], ['stack', '=', '?']);
  const under = only(String.raw`\underset{x}{\max}`);
  assert.deepEqual([texText(under.base), texText(under.under)], ['max', 'x']);
  const brace = only(String.raw`\overbrace{a+b}^{n}`);
  assert.deepEqual([brace.brace, texText(brace.base), texText(brace.over)], ['over', 'a + b', 'n']);
  assert.equal(only(String.raw`\underbrace{x}_{k}`).brace, 'under');
  const arrow = parseTex(String.raw`a \xrightarrow[g]{f} b`)[1];
  assert.deepEqual([arrow.t, texText(arrow.base), texText(arrow.over), texText(arrow.under), arrow.rel], ['stack', '⟶', 'f', 'g', true]);
});

test('boxed, a dropped colour, ignored labels and tags; the unknown still as written', () => {
  assert.deepEqual([only(String.raw`\boxed{x=1}`).t, texText(only(String.raw`\boxed{x=1}`).nodes)], ['box', 'x = 1']);
  assert.equal(texText(parseTex(String.raw`\textcolor{red}{x} + \color{blue} y`)), 'x + y', 'no colour reaches a style');
  assert.equal(texText(parseTex(String.raw`x \label{eq:1} = 1 \tag{2}`)), 'x = 1');
  assert.equal(texText(parseTex(String.raw`\weird{a}`)), String.raw`\weird{a}`);
});

test('\\left and \\right fence what they hold, with the delimiters asked for', () => {
  const fence = only(String.raw`\left( \frac{a}{b} \right)`);
  assert.deepEqual([fence.t, fence.open, fence.close, fence.nodes[0].t], ['fence', '(', ')', 'frac']);
  assert.deepEqual([only(String.raw`\left\{ x \right.`).open, only(String.raw`\left\{ x \right.`).close], ['{', '']);
  assert.deepEqual([only(String.raw`\left\langle v \right\rangle`).open, only(String.raw`\left\langle v \right\rangle`).close], ['⟨', '⟩']);
  assert.ok(texHeight([fence]) > 1.2, 'tall enough to stretch');
  assert.equal(texHeight(parseTex('x')), 1);
});

test('matrices, cases and aligned equations are grids, each cell parsed on its own', () => {
  const pm = only(String.raw`\begin{pmatrix} a & b \\ c & d \end{pmatrix}`);
  assert.deepEqual([pm.t, pm.open, pm.close], ['fence', '(', ')']);
  const [grid] = pm.nodes;
  assert.deepEqual(grid.rows.map((row) => row.map(texText)), [['a', 'b'], ['c', 'd']]);
  assert.deepEqual(grid.align, ['c', 'c']);
  const cases = parseTex(String.raw`f = \begin{cases} 1 & x > 0 \\ 0 & \text{otherwise} \end{cases}`).at(-1);
  assert.deepEqual([cases.open, cases.close, cases.nodes[0].align], ['{', '', ['l', 'l']]);
  const aligned = only(String.raw`\begin{aligned} x &= 1 \\ y &= 22 \\ \end{aligned}`);
  assert.deepEqual([aligned.t, aligned.align, aligned.rows.length], ['table', ['r', 'l'], 2], 'a trailing \\\\ adds no row');
  const array = only(String.raw`\begin{array}{lr} a & b \end{array}`);
  assert.deepEqual(array.align, ['l', 'r']);
  const nested = only(String.raw`\begin{bmatrix} 1 & \begin{matrix} a & b \end{matrix} \\ 2 & 3 \end{bmatrix}`).nodes[0];
  assert.deepEqual([nested.rows.length, nested.rows[0].length, nested.rows[0][1][0].t], [2, 2, 'table'], 'a nested grid keeps its own cells');
  assert.equal(texHeight([only(String.raw`\begin{pmatrix} a \\ b \\ c \end{pmatrix}`)]), 3);
});

/* ---------- drawn ---------- */

function fakeDocument() {
  const node = (tag) => ({
    tag, className: '', title: '', textContent: '', type: '', checked: false, disabled: false, children: [], style: {}, start: 1,
    dataset: {}, listeners: {}, href: '',
    classList: {
      add(c) { this.owner.className = [this.owner.className, c].filter(Boolean).join(' '); },
      contains(c) { return this.owner.className.split(' ').includes(c); },
    },
    get lastElementChild() { return [...this.children].reverse().find((k) => k.tag) ?? null; },
    append(...kids) { this.children.push(...kids.map((k) => (typeof k === 'string' ? { text: k } : k))); },
    replaceChildren(...kids) { this.children = kids; },
    addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); },
  });
  return {
    createElement: (tag) => { const n = node(tag); n.classList.owner = n; return n; },
    createTextNode: (text) => ({ text }),
  };
}

function drawWith(fn) {
  const saved = globalThis.document;
  globalThis.document = fakeDocument();
  try {
    return fn();
  } finally {
    globalThis.document = saved;
  }
}

const find = (n, pred) => (pred(n) ? n : (n.children ?? []).map((k) => find(k, pred)).find(Boolean) ?? null);

test('drawn: a link\'s title over its address, a task\'s box shown and not usable, a callout\'s kind named', () => {
  drawWith(() => {
    const host = document.createElement('div');
    renderMarkdown(host, '[x](https://x.test/ "Docs")\n\n- [x] done\n- [ ] todo\n\n> [!TIP]\n> try it');
    const a = find(host, (n) => n.tag === 'a');
    assert.equal(a.title, 'Docs\nhttps://x.test/');
    const boxes = [];
    const walk = (n) => { if (n.tag === 'input') boxes.push(n); (n.children ?? []).forEach(walk); };
    walk(host);
    assert.deepEqual(boxes.map((b) => [b.type, b.checked, b.disabled, b.className]), [['checkbox', true, true, 'md-check'], ['checkbox', false, true, 'md-check']]);
    const tip = find(host, (n) => n.tag === 'blockquote');
    assert.equal(tip.className, 'md-quote md-alert is-tip');
    assert.equal(tip.children[0].textContent, 'Tip');
  });
});

test('drawn: brackets stretched by the formula\'s own height, a grid with one column per cell', () => {
  drawWith(() => {
    const host = mathNode(String.raw`\begin{pmatrix} a & b \\ c & d \\ e & f \end{pmatrix}`, true);
    const fence = host.children[0];
    assert.equal(fence.className, 'md-fence');
    const [open, inner, close] = fence.children;
    assert.deepEqual([open.textContent, close.textContent], ['(', ')']);
    assert.equal(open.style.transform, 'scaleY(3.00)');
    const grid = inner.children[0];
    assert.equal(grid.className, 'md-grid');
    assert.equal(grid.style.gridTemplateColumns, 'repeat(2, auto)');
    assert.equal(grid.children.length, 6);
    assert.equal(grid.children[0].className, 'md-cell is-c');
    const flat = mathNode('(x)').children[0];
    assert.equal(flat.text, '(x)', 'plain brackets are text, not stretched');
    const aligned = mathNode(String.raw`\begin{aligned} x &= 1 \end{aligned}`, true).children[0];
    assert.equal(aligned.className, 'md-grid is-aligned');
  });
});
