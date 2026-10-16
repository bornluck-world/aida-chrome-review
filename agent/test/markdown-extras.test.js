import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { parseMarkdown, parseInline, renderMarkdown, slugOf } from '../../extension/sidepanel/markdown.js';
import { highlight, highlights } from '../../extension/sidepanel/syntax.js';

/**
 * The Markdown items parked from the review of 36256b9: heading anchors,
 * Setext headings, hard line breaks, syntax colour for fenced code, footnotes
 * and reference-style links.
 */

const words = (spans) => spans.map((s) => (s.type === 'text' || s.type === 'code' ? s.text : s.type === 'br' ? '⏎' : words(s.spans ?? []))).join('');

/* ---------- a document small enough to draw into ---------- */

function fakeDocument() {
  const node = (tag) => {
    const n = {
      tag, className: '', title: '', textContent: '', children: [], style: {}, dataset: {}, listeners: {}, href: '', value: 0,
      classList: {
        add(c) { n.className = [n.className, c].filter(Boolean).join(' '); },
        remove(c) { n.className = n.className.split(' ').filter((x) => x !== c).join(' '); },
        contains(c) { return n.className.split(' ').includes(c); },
      },
      get lastElementChild() { return [...n.children].reverse().find((k) => k.tag) ?? null; },
      append(...kids) { n.children.push(...kids.map((k) => (typeof k === 'string' ? { text: k } : k))); for (const k of n.children) if (k.tag) k.parent = n; },
      replaceChildren(...kids) { n.children = []; n.append(...kids); },
      addEventListener(type, fn) { (n.listeners[type] ??= []).push(fn); },
      contains(other) { for (let at = other; at; at = at.parent) if (at === n) return true; return false; },
      closest(selector) {
        const want = /^a\[data-goto\]$/.test(selector);
        for (let at = n; at; at = at.parent) if (want && at.tag === 'a' && at.dataset.goto !== undefined) return at;
        return null;
      },
      querySelectorAll() { const all = []; const walk = (k) => { for (const c of k.children ?? []) { if (c.tag && c.dataset.anchor !== undefined) all.push(c); walk(c); } }; walk(n); return all; },
      scrollIntoView() { n.scrolled = (n.scrolled ?? 0) + 1; },
    };
    return n;
  };
  return { createElement: node, createTextNode: (text) => ({ text }) };
}

function drawn(src) {
  const saved = globalThis.document;
  globalThis.document = fakeDocument();
  try {
    const host = document.createElement('div');
    renderMarkdown(host, src);
    return host;
  } finally {
    globalThis.document = saved;
  }
}

const all = (n, pred, out = []) => { if (pred(n)) out.push(n); for (const k of n.children ?? []) all(k, pred, out); return out; };
const textOf = (n) => (n.text ?? '') + (n.children?.length ? n.children.map(textOf).join('') : n.textContent ?? '');

/* ---------- heading anchors ---------- */

test('every heading gets an anchor as GitHub makes it, unique within the message', () => {
  const blocks = parseMarkdown('# Set up: the agent!\n\n## Set up: the agent\n\n> ### Notes & Caveats\n\n- item\n\n  ## In a list');
  const anchors = [];
  const walk = (bs) => bs.forEach((b) => { if (b.type === 'heading') anchors.push(b.anchor); walk(b.blocks ?? []); (b.items ?? []).forEach(walk); });
  walk(blocks);
  assert.deepEqual(anchors, ['set-up-the-agent', 'set-up-the-agent-1', 'notes--caveats', 'in-a-list']);
  assert.equal(slugOf('Hello, World'), 'hello-world');
  assert.equal(slugOf('Ünïcode 日本'), 'ünïcode-日本', 'letters of any script are kept');
});

test('a `#fragment` link is a link to a heading in the same message, never a url', () => {
  const [p] = parseMarkdown('See [setup](#Setup), [two](#set%20up) and [back](https://x.test/#top).');
  const links = p.spans.filter((s) => s.type === 'link');
  assert.deepEqual(links.map((l) => l.anchor ?? l.href), ['setup', 'set-up', 'https://x.test/#top']);
  assert.ok(!('href' in links[0]), 'no href reaches safeHref or the page');
});

test('drawn: the link leads to its heading in this message, by value, and the host listens once', () => {
  const src = '[Go](#second)\n\n# First\n\ntext\n\n# Second';
  const host = drawn(src);
  const link = all(host, (n) => n.tag === 'a')[0];
  assert.deepEqual([link.href, link.dataset.goto, link.className], ['#second', 'second', 'md-link is-anchor']);
  assert.equal(link.target, undefined, 'stays in the panel');
  const headings = all(host, (n) => /^h\d$/.test(n.tag));
  assert.deepEqual(headings.map((h) => h.dataset.anchor), ['first', 'second']);

  // A click: the default prevented, the heading scrolled to and marked.
  let prevented = false;
  host.listeners.click[0]({ target: link.children[0].tag ? link.children[0] : link, currentTarget: host, preventDefault() { prevented = true; } });
  assert.ok(prevented);
  assert.equal(headings[1].scrolled, 1);
  assert.match(headings[1].className, /md-target/);

  // Redrawn on every chunk while a reply streams: still one listener.
  const saved = globalThis.document;
  globalThis.document = fakeDocument();
  try {
    renderMarkdown(host, `${src}\n\nmore`);
  } finally {
    globalThis.document = saved;
  }
  assert.equal(host.listeners.click.length, 1);
});

/* ---------- Setext headings ---------- */

test('a line over `===` is a first heading, over `---` a second; a rule after a blank line stays a rule', () => {
  const blocks = parseMarkdown('Title\n=====\n\nSub title\nsecond line\n---\n\ntext\n\n---\n\n===\n\nend');
  assert.deepEqual(blocks.map((b) => [b.type, b.level ?? null]), [
    ['heading', 1], ['heading', 2], ['paragraph', null], ['rule', null], ['paragraph', null], ['paragraph', null],
  ]);
  assert.equal(words(blocks[1].spans), 'Sub title\nsecond line');
  assert.equal(words(blocks[4].spans), '===', 'with nothing over it, `===` is text');
  assert.equal(blocks[0].anchor, 'title', 'anchored like any heading');
  // `- - -` and `***` under text are still rules, and `- item` a list.
  assert.deepEqual(parseMarkdown('text\n- - -').map((b) => b.type), ['paragraph', 'rule']);
  assert.deepEqual(parseMarkdown('text\n- item').map((b) => b.type), ['paragraph', 'list']);
});

/* ---------- hard line breaks ---------- */

test('two trailing spaces or a trailing backslash break the line; on the last line they break nothing', () => {
  const [p] = parseMarkdown('one  \ntwo\\\nthree\nfour');
  assert.deepEqual(p.spans.map((s) => s.type), ['text', 'br', 'text', 'br', 'text']);
  assert.equal(words(p.spans), 'one⏎two⏎three\nfour', 'a single newline is still the soft break it was');
  const [spaces] = parseMarkdown('last  ');
  assert.equal(words(spaces.spans), 'last');
  const [slash] = parseMarkdown('last\\');
  assert.equal(words(slash.spans), 'last\\', 'a backslash on the last line stays, as CommonMark leaves it');
  const [escaped] = parseMarkdown('a\\\\\nb');
  assert.equal(words(escaped.spans), 'a\\\nb', 'an escaped backslash is a backslash, not a break');
  const [list] = parseMarkdown('- one  \n  two');
  assert.deepEqual(list.items[0][0].spans.map((s) => s.type), ['text', 'br', 'text'], 'in a list item too');
  assert.deepEqual(parseInline('a\\\nb').map((s) => s.type), ['text', 'br', 'text']);
});

/* ---------- reference links ---------- */

test('reference links: full, collapsed and shortcut, any case; the definitions are not drawn', () => {
  const src = 'Read [the docs][Docs], [docs][] and [docs]. Not [this] or [that][none].\n\n[docs]: <https://docs.test/a> "The docs"\n[x]: javascript:alert(1)\n\nUse [x].';
  const blocks = parseMarkdown(src);
  assert.equal(blocks.length, 2, 'the definitions are gone');
  const links = blocks[0].spans.filter((s) => s.type === 'link');
  assert.deepEqual(links.map((l) => [words(l.spans), l.href, l.title]), [
    ['the docs', 'https://docs.test/a', 'The docs'], ['docs', 'https://docs.test/a', 'The docs'], ['docs', 'https://docs.test/a', 'The docs'],
  ]);
  assert.match(words(blocks[0].spans), /Not \[this\] or \[that\]\[none\]\./, 'undefined stays text');
  assert.equal(words(blocks[1].spans), 'Use x.', 'an unsafe url is refused, its label drawn as text');
  assert.ok(!blocks[1].spans.some((s) => s.type === 'link'));

  const [img] = parseMarkdown('![a chart][c]\n\n[c]: https://img.test/c.png');
  assert.deepEqual([img.spans[0].type, words(img.spans[0].spans), img.spans[0].href], ['link', 'a chart', 'https://img.test/c.png'], 'an image is its link, as always');

  // Mid-paragraph a definition is text, and in a fence it is code.
  assert.equal(parseMarkdown('text\n[d]: https://x.test').length, 1);
  assert.match(words(parseMarkdown('text\n[d]: https://x.test')[0].spans), /\[d\]: https:\/\/x\.test/);
  const fenced = parseMarkdown('```\n[d]: https://x.test\n```\n\n[d]');
  assert.equal(fenced[0].text, '[d]: https://x.test');
  assert.equal(words(fenced[1].spans), '[d]');
});

test('a reference in a table cell is resolved with the rest of the message', () => {
  const [table] = parseMarkdown('| a | b |\n|---|---|\n| [doc][d] | x[^n] |\n\n[d]: https://d.test\n[^n]: note');
  assert.equal(table.cells.rows[0][0][0].href, 'https://d.test');
  assert.equal(table.cells.rows[0][1][1].type, 'fnref');
  assert.equal(table.rows[0][0], '[doc][d]', 'the raw cell is kept beside it');
});

/* ---------- footnotes ---------- */

test('footnotes are numbered as first referred to, and listed at the foot of the message', () => {
  const src = 'B first[^b], then A[^a], B again[^b], and [^missing].\n\n[^a]: Note A.\n[^b]: Note B,\n    on two lines, citing[^c].\n[^c]: Note C.\n[^z]: Never used.';
  const blocks = parseMarkdown(src);
  const refs = blocks[0].spans.filter((s) => s.type === 'fnref');
  assert.deepEqual(refs.map((r) => [r.n, r.k]), [[1, 1], [2, 1], [1, 2]]);
  assert.match(words(blocks[0].spans), /and \[\^missing\]\./, 'a note never defined stays text');
  const foot = blocks.at(-1);
  assert.equal(foot.type, 'footnotes');
  assert.deepEqual(foot.items.map((i) => [i.n, i.refs, words(i.blocks[0].spans)]), [
    [1, 2, 'Note B,\non two lines, citing.'], [2, 1, 'Note A.'], [3, 1, 'Note C.'],
  ], 'the one note never referred to is left out; one cited by a note joins the end');
  assert.equal(parseMarkdown('no notes here').at(-1).type, 'paragraph');
});

test('drawn: each reference leads to its note, and each note back to every reference', () => {
  const host = drawn('One[^1] and again[^1].\n\n[^1]: The note.');
  const sups = all(host, (n) => n.tag === 'sup');
  assert.deepEqual(sups.map((s) => [s.className, s.children[0].textContent, s.children[0].dataset.goto, s.children[0].dataset.anchor]), [
    ['md-fnref', '1', 'fn-1', 'fnref-1-1'], ['md-fnref', '1', 'fn-1', 'fnref-1-2'],
  ]);
  const section = all(host, (n) => n.tag === 'section')[0];
  assert.equal(section.className, 'md-footnotes');
  const li = all(section, (n) => n.tag === 'li')[0];
  assert.deepEqual([li.value, li.dataset.anchor], [1, 'fn-1']);
  const backs = all(li, (n) => n.tag === 'a');
  assert.deepEqual(backs.map((b) => [b.textContent, b.dataset.goto]), [['↩', 'fnref-1-1'], ['↩2', 'fnref-1-2']]);
  assert.equal(backs[0].parent.tag, 'p', 'at the end of the note\'s own paragraph');
});

/* ---------- syntax colour ---------- */

const kinds = (lang, code) => highlight(lang, code).filter((t) => t.k).map((t) => `${t.k}:${t.text}`);

test('each language is read for what makes code easier to read', () => {
  assert.deepEqual(kinds('ts', 'const x = "a" + 42; // hi\nfoo(null)'), ['kw:const', 'str:"a"', 'num:42', 'com:// hi', 'fn:foo', 'lit:null']);
  assert.deepEqual(kinds('python', '@dec\ndef f(a=None):\n    return f"x" # c'), ['fn:@dec', 'kw:def', 'fn:f', 'lit:None', 'kw:return', 'str:f"x"', 'com:# c']);
  assert.deepEqual(kinds('bash', 'echo "$HOME" --flag # note\nif [ -f x ]; then a#b ${#x}; fi'),
    ['str:"$HOME"', 'attr:--flag', 'com:# note', 'kw:if', 'attr:-f', 'kw:then', 'var:${#x}', 'kw:fi'], '`#` mid-word is not a comment');
  assert.deepEqual(kinds('powershell', 'Get-ChildItem -Path $env:TEMP | Where-Object { $_.Length -gt 10 } # c\n[string]$x = $true'),
    ['fn:Get-ChildItem', 'attr:-Path', 'var:$env:TEMP', 'fn:Where-Object', 'var:$_', 'attr:-gt', 'num:10', 'com:# c', 'type:[string]', 'var:$x', 'lit:$true']);
  assert.deepEqual(kinds('PS1', '<# block #>\nIF ($a) { RETURN }'), ['com:<# block #>', 'kw:IF', 'var:$a', 'kw:RETURN'], 'PowerShell in any case');
  assert.deepEqual(kinds('json', '{"a": 1, "b": [true, null, "s"]}'), ['key:"a"', 'num:1', 'key:"b"', 'lit:true', 'lit:null', 'str:"s"']);
  assert.deepEqual(kinds('js', 'let s = "unclosed'), ['kw:let', 'str:"unclosed'], 'a reply mid-stream is still coloured');
});

test('the pieces always join back to the code, and an unknown language is left alone', () => {
  const samples = {
    js: 'a/*x*/b`t${1}`\'q\'"\\"" 1e3 0x1F .5 $_ foo()\n',
    python: '"""doc\nstring"""\nb\'x\' r"\\d" 1_000 lambda: 0',
    sh: 'x=$((1+2)); echo ${x:-y} "$@" \'a\'"b" # c\n',
    powershell: '@"\nhere $x\n"@\n\'it\'\'s\' "a`"b" -not $null',
    json: '{"k":"v\\"","n":-1.5e2,"x":[false]}',
  };
  for (const [lang, code] of Object.entries(samples)) {
    assert.equal(highlight(lang, code).map((t) => t.text).join(''), code, lang);
  }
  assert.equal(highlight('rust', 'fn main() {}'), null);
  assert.equal(highlight('', 'x'), null);
  assert.equal(highlight('js', 'x'.repeat(200_001)), null, 'a pasted log is drawn plain');
  assert.ok(highlights('TypeScript') && highlights('zsh') && !highlights('go'));
});

test('drawn: a coloured block is spans and text nodes, with the code\'s own text to copy', () => {
  const host = drawn('```js\nconst a = 1;\n```');
  const code = all(host, (n) => n.tag === 'code')[0];
  assert.deepEqual(code.children.map((c) => (c.tag ? `${c.className}:${c.textContent}` : c.text)), ['md-tok-kw:const', ' a = ', 'md-tok-num:1', ';']);
  assert.equal(textOf(code), 'const a = 1;');
  const plain = all(drawn('```rust\nfn x() {}\n```'), (n) => n.tag === 'code')[0];
  assert.equal(plain.textContent, 'fn x() {}');
});

test('the tokenizer cannot build html either', () => {
  const syntax = readFileSync(new URL('../../extension/sidepanel/syntax.js', import.meta.url), 'utf8');
  assert.doesNotMatch(syntax, /innerHTML|outerHTML|insertAdjacentHTML|document\./);
});
