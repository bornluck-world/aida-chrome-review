/**
 * Markdown for the transcript.
 *
 * A model answers in markdown whether or not anything renders it, so a panel
 * that shows the source shows the punctuation of a format it is refusing to
 * read: `**` around every emphasis, a table as a wall of pipes, and code as
 * prose in the same face as the sentence above it.
 *
 * Two halves on purpose. `parseMarkdown` is a pure function of a string — no
 * `document`, no globals — so the grammar can be tested in node, which is
 * where the tests for this codebase run. `renderMarkdown` turns that tree into
 * nodes.
 *
 * **Nodes, never HTML.** There is no `innerHTML` in this file and there must
 * never be one: the text being rendered was written by a model, and in Flow
 * and Relay that model is repeating what a web page or a peer told it. Every
 * piece of text in the output arrives as `textContent` or a text node, so a
 * `<script>` in an answer is a `<script>` on screen and nothing else. The one
 * place a value reaches an attribute is a link's `href`, and `safeHref` is
 * what stands there.
 *
 * The subset is what a model actually emits: fences, headings, lists, quotes,
 * rules, pipe tables, inline code, emphasis and links, and TeX between `$$`,
 * `$`, `\[ \]` or `\( \)` — drawn by math.js as Unicode and nodes, not
 * typeset, and never as HTML. Deliberately absent —
 *
 *   - **raw HTML**, which is shown as the text it is. A transcript is not a
 *     document renderer, and the moment it becomes one every rule above is one
 *     bug away from being untrue. The one exception is `<br>`, drawn as a
 *     line break: it carries no attribute, no content and nothing to run.
 *   - **images**, drawn as a link rather than fetched. A `![](url)` in an
 *     answer is a remote request made by the panel on behalf of whoever wrote
 *     the url, which is a beacon with a picture in front of it.
 *   - **indented code blocks**, because four spaces is also how a list
 *     continues, and models fence their code.
 */

import { parseTex, texHeight } from './math.js';

/* ---------- links ---------- */

/**
 * The only schemes a rendered link may carry.
 *
 * An allowlist, and a refusal rather than a repair: a `javascript:` url that
 * has been "sanitized" is a url someone will find the second spelling of. What
 * is refused is drawn as its own label in plain text, so nothing disappears —
 * the reader still sees exactly what the model wrote.
 */
const SAFE_SCHEME = /^(?:https?|mailto):/i;

export function safeHref(raw) {
  // Control characters and whitespace out first, because `java\tscript:` is
  // the oldest trick against a scheme test and a real url has neither.
  const url = String(raw ?? '').replace(/[\s\p{Cc}]+/gu, '');
  if (!url) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(url)) return SAFE_SCHEME.test(url) ? url : null;
  // Scheme-relative is the one shorthand worth completing. A bare relative
  // path is not: there is no page here for it to be relative to.
  if (url.startsWith('//')) return `https:${url}`;
  return null;
}

/* ---------- inline ---------- */

/** Punctuation a backslash may escape, from the CommonMark set. */
const ESCAPABLE = /[\\`*_{}[\]()#+\-.!>~|$]/;

/** `<https://…>` — the pointed form, which is a link and its own label. */
const AUTOLINK = /^<((?:https?|mailto):[^>\s]+)>/;

/**
 * An address written on its own, which is how a model gives you a source:
 * `https://…`, or `www.…` (linked as https). Taken to the next space, then
 * trimmed of what a sentence puts after it — a full stop, a comma, a quote —
 * and of a closing bracket only when the address does not open one, so
 * "(see https://x/y)" leaves the bracket out and
 * `https://en.wikipedia.org/wiki/Foo_(bar)` keeps its own.
 */
function bareUrlAt(text, i) {
  const m = /^(?:https?:\/\/|www\.)[^\s<]*/i.exec(text.slice(i));
  if (!m) return null;
  const www = /^www\./i.test(m[0]);
  // `www.` only where a word starts, and only before something like a domain.
  if (www && i > 0 && !/[\s*_~(]/.test(text[i - 1])) return null;
  let url = m[0];
  const count = (c) => url.split(c).length - 1;
  for (;;) {
    const last = url.at(-1);
    if (/[.,;:!?'"*_~]/.test(last)) { url = url.slice(0, -1); continue; }
    const pair = { ')': '(', ']': '[', '}': '{' }[last];
    if (pair && count(last) > count(pair)) { url = url.slice(0, -1); continue; }
    break;
  }
  if (www ? !/^www\.[\w-]+\.[\w-]/i.test(url) : !/^https?:\/\/[^/?#]/i.test(url)) return null;
  return { url, href: www ? `https://${url}` : url };
}

/** An email address written on its own, linked as `mailto:`. */
const EMAIL = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)*\.[A-Za-z]{2,}/;

/**
 * HTML entities, decoded to the character they name: `&amp;`, `&#39;`,
 * `&#x2014;`. Decoding only — the result is text like any other, so `&lt;`
 * becomes a `<` on screen and never markup. A name not in this list is left
 * as written.
 */
const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', copy: '©', reg: '®', trade: '™',
  hellip: '…', mdash: '—', ndash: '–', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»',
  bull: '•', middot: '·', times: '×', divide: '÷', deg: '°', plusmn: '±', para: '¶', sect: '§',
  euro: '€', pound: '£', yen: '¥', cent: '¢', micro: 'µ', frac12: '½', frac14: '¼', frac34: '¾', sup2: '²', sup3: '³',
  larr: '←', rarr: '→', uarr: '↑', darr: '↓', harr: '↔', lArr: '⇐', rArr: '⇒', hArr: '⇔',
  le: '≤', ge: '≥', ne: '≠', asymp: '≈', infin: '∞', minus: '−', check: '✓', ensp: '\u2002', emsp: '\u2003', thinsp: '\u2009',
  zwj: '\u200d', zwnj: '\u200c', shy: '\u00ad', iexcl: '¡', iquest: '¿',
};

function entityAt(text, i) {
  const m = /^&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([A-Za-z][A-Za-z0-9]{1,31}));/.exec(text.slice(i, i + 40));
  if (!m) return null;
  if (m[3]) return Object.hasOwn(ENTITIES, m[3]) ? { char: ENTITIES[m[3]], end: i + m[0].length } : null;
  const code = Number.parseInt(m[1] ?? m[2], m[1] ? 10 : 16);
  // As HTML does: nothing, a surrogate or past Unicode is the replacement character.
  const ok = code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff);
  return { char: ok ? String.fromCodePoint(code) : '\ufffd', end: i + m[0].length };
}

/**
 * `[label](url "title")` and `![alt](url)`, read by hand rather than by one
 * pattern: a label may hold brackets (`[a [b] c]`, an image inside a link), a
 * url may hold balanced parentheses, and a title may be in "double", 'single'
 * or (round) quotes. Null when this is not one.
 */
function linkAt(text, i) {
  const image = text[i] === '!';
  let j = image ? i + 1 : i;
  if (text[j] !== '[') return null;
  let depth = 0;
  const labelFrom = j + 1;
  for (; j < text.length; j += 1) {
    const c = text[j];
    if (c === '\\') { j += 1; continue; }
    if (c === '[') depth += 1;
    else if (c === ']') {
      depth -= 1;
      if (depth === 0) break;
    }
  }
  if (depth !== 0 || text[j + 1] !== '(') return null;
  const label = text.slice(labelFrom, j);
  j += 2;
  while (/[ \t\n]/.test(text[j] ?? '')) j += 1;
  let href;
  if (text[j] === '<') {
    const close = text.indexOf('>', j);
    if (close === -1) return null;
    href = text.slice(j + 1, close);
    if (/[\n<]/.test(href)) return null;
    j = close + 1;
  } else {
    let parens = 0;
    const from = j;
    for (; j < text.length; j += 1) {
      const c = text[j];
      if (c === '\\' && j + 1 < text.length) { j += 1; continue; }
      if (/\s/.test(c)) break;
      if (c === '(') parens += 1;
      else if (c === ')') {
        if (parens === 0) break;
        parens -= 1;
      }
    }
    if (parens !== 0) return null;
    href = text.slice(from, j).replace(/\\([^\w\s])/g, '$1');
  }
  let title = null;
  const space = /^[ \t\n]*/.exec(text.slice(j))[0];
  let k = j + space.length;
  const quote = text[k];
  if (space && (quote === '"' || quote === "'" || quote === '(')) {
    const close = text.indexOf(quote === '(' ? ')' : quote, k + 1);
    if (close === -1) return null;
    title = text.slice(k + 1, close);
    k = close + 1 + /^[ \t\n]*/.exec(text.slice(close + 1))[0].length;
  }
  if (text[k] !== ')') return null;
  return { image, label, href, title, end: k + 1 };
}

/** A link's label with any link inside it taken out: an anchor holds no anchor. */
function unlinked(spans) {
  return spans.flatMap((s) => (s.type === 'link' ? unlinked(s.spans) : [{ ...s, ...(s.spans ? { spans: unlinked(s.spans) } : {}) }]));
}

/**
 * Emphasis, longest first so `***x***` is not read as `*` then `**`.
 *
 * `_` is held to a word boundary on both sides and `*` is not, which is the
 * distinction that keeps `snake_case_names` and `__init__` intact while
 * leaving `*emphasis*` mid-word working.
 */
const DELIMITERS = [
  ['***', 'strong-em'], ['___', 'strong-em'],
  ['**', 'strong'], ['__', 'strong'],
  ['~~', 'strike'],
  ['*', 'em'], ['_', 'em'],
];

const WORDISH = /[\p{L}\p{N}]/u;

/** Spans, from one paragraph's worth of text. */
export function parseInline(src) {
  const text = String(src ?? '');
  const out = [];
  let plain = '';
  const flush = () => {
    if (plain) out.push({ type: 'text', text: plain });
    plain = '';
  };
  const link = (href, spans, title = null) => {
    const safe = safeHref(href);
    // Refused, so it is drawn as what it is. `spans` already holds the label.
    if (!safe) { out.push(...spans); return; }
    out.push({ type: 'link', href: safe, spans, ...(title ? { title } : {}) });
  };
  // Worth looking for an address only in text that has an `@` at all.
  const mayHoldEmail = text.includes('@');

  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    const rest = text.slice(i);

    // Maths before escapes: `\(` and `\[` open it rather than escaping a bracket.
    if (ch === '$' || (ch === '\\' && (text[i + 1] === '(' || text[i + 1] === '['))) {
      const m = mathAt(text, i);
      if (m) {
        flush();
        out.push({ type: 'math', tex: m.tex, display: m.display });
        i = m.end;
        continue;
      }
    }

    if (ch === '\\' && ESCAPABLE.test(text[i + 1] ?? '')) {
      plain += text[i + 1];
      i += 2;
      continue;
    }

    // Code first, and greedily: everything inside a span of backticks is
    // literal, including the asterisks that would otherwise be emphasis.
    if (ch === '`') {
      const m = /^(`+)([\s\S]*?[^`])\1(?!`)/.exec(rest);
      if (m) {
        flush();
        out.push({ type: 'code', text: m[2].replace(/^ (.*) $/s, '$1') });
        i += m[0].length;
        continue;
      }
    }

    if (ch === '<') {
      // The one tag that is drawn: a model breaks a line in a table cell or a
      // bullet with `<br>`, and a break carries nothing but a break. Every
      // other tag is still shown as the text it is.
      const br = /^<br\s*\/?>/i.exec(rest);
      if (br) {
        flush();
        out.push({ type: 'br' });
        i += br[0].length;
        // The break is drawn; a newline written after it is not a second one.
        if (text[i] === '\n') i += 1;
        continue;
      }
      const m = AUTOLINK.exec(rest);
      if (m) {
        flush();
        link(m[1], [{ type: 'text', text: m[1] }]);
        i += m[0].length;
        continue;
      }
    }

    if (ch === '[' || ch === '!') {
      const m = linkAt(text, i);
      if (m) {
        flush();
        if (m.image) {
          // An image, shown as its link. The alt text is what the model wrote
          // the picture to say, so it is the label; a nameless image says so.
          link(m.href, [{ type: 'text', text: m.label || 'image' }], m.title);
        } else {
          link(m.href, unlinked(parseInline(m.label)), m.title);
        }
        i = m.end;
        continue;
      }
    }

    if (ch === 'h' || ch === 'w' || ch === 'H' || ch === 'W') {
      const m = bareUrlAt(text, i);
      if (m) {
        flush();
        link(m.href, [{ type: 'text', text: m.url }]);
        i += m.url.length;
        continue;
      }
    }

    if (ch === '&') {
      const m = entityAt(text, i);
      if (m) {
        plain += m.char;
        i = m.end;
        continue;
      }
    }

    // An email address, from where a word starts: never from the middle of
    // one, or of an address already being read.
    if (mayHoldEmail && /[A-Za-z0-9]/.test(ch) && !/[A-Za-z0-9._%+\-/:@]/.test(text[i - 1] ?? '')) {
      const m = EMAIL.exec(rest);
      if (m) {
        flush();
        link(`mailto:${m[0]}`, [{ type: 'text', text: m[0] }]);
        i += m[0].length;
        continue;
      }
    }

    if (ch === '*' || ch === '_' || ch === '~') {
      const span = emphasis(text, i);
      if (span) {
        flush();
        out.push(span.node);
        i = span.end;
        continue;
      }
    }

    plain += ch;
    i += 1;
  }
  flush();
  return out;
}

/**
 * TeX starting at `i`, or null when this is not the start of any.
 *
 * `$$…$$` and `\[…\]` are display maths, `\(…\)` and `$…$` inline. A single
 * `$` is held to the rule pandoc uses, because a dollar is far more often money
 * than maths: the opening one has no space after it, the closing one no space
 * before it and no digit after it, so "costs $5 and $10" stays prose. An
 * unclosed one is text — a reply mid-stream shows the source until the close
 * arrives.
 */
function mathAt(text, i) {
  for (const [open, close, display] of [['$$', '$$', true], ['\\[', '\\]', true], ['\\(', '\\)', false]]) {
    if (!text.startsWith(open, i)) continue;
    const at = text.indexOf(close, i + open.length);
    if (at === -1) return null;
    const tex = text.slice(i + open.length, at).trim();
    return tex ? { tex, display, end: at + close.length } : null;
  }
  if (text[i] !== '$' || text[i - 1] === '\\') return null;
  if (!text[i + 1] || /\s/.test(text[i + 1])) return null;
  for (let at = text.indexOf('$', i + 1); at !== -1; at = text.indexOf('$', at + 1)) {
    if (text[at - 1] === '\\' || /\s/.test(text[at - 1]) || /\d/.test(text[at + 1] ?? '')) continue;
    const tex = text.slice(i + 1, at);
    // One line at most: a `$` further down the paragraph is another dollar.
    return tex.includes('\n') ? null : { tex, display: false, end: at + 1 };
  }
  return null;
}

/**
 * The emphasis run starting at `i`, or null if this delimiter opens nothing.
 *
 * Closing is found by scanning forward for the same delimiter, with content
 * between them that neither starts nor ends in a space — `a * b * c` is
 * arithmetic, not emphasis, and a model writing about multiplication should
 * not have half its line go italic.
 */
function emphasis(text, i) {
  for (const [delim, kind] of DELIMITERS) {
    if (!text.startsWith(delim, i)) continue;
    const underscore = delim[0] === '_';
    if (underscore && WORDISH.test(text[i - 1] ?? '')) continue;

    let from = i + delim.length;
    if (text[from] === undefined || /\s/.test(text[from])) continue;

    for (;;) {
      const at = text.indexOf(delim, from);
      if (at === -1) break;
      const inner = text.slice(i + delim.length, at);
      const after = text[at + delim.length];
      const closes = inner.length > 0
        && !/\s$/.test(inner)
        && !(underscore && WORDISH.test(after ?? ''));
      if (!closes) { from = at + delim.length; continue; }
      const spans = parseInline(inner);
      const node = kind === 'strong-em'
        ? { type: 'strong', spans: [{ type: 'em', spans }] }
        : { type: kind, spans };
      return { node, end: at + delim.length };
    }
  }
  return null;
}

/* ---------- blocks ---------- */

const FENCE = /^ {0,3}(`{3,}|~{3,})[ \t]*([^`\n]*)$/;
const HEADING = /^ {0,3}(#{1,6})[ \t]+(.*?)[ \t]*#*[ \t]*$/;
const RULE = /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const QUOTE = /^ {0,3}>[ \t]?/;
const ITEM = /^( {0,7})([-*+]|\d{1,9}[.)])([ \t]+)(.*)$/;
/** `[!NOTE]` and its four siblings, opening a quote. */
const ALERT = /^\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*(.*)$/i;
/** `[ ]` or `[x]` opening a list item: a task, done or not. */
const TASK = /^\[([ xX])\](?:[ \t]+|$)/;
const TABLE_RULE = /^ {0,3}\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;

/** The tree for a whole message. */
export function parseMarkdown(src) {
  return parseBlocks(String(src ?? '').replace(/\r\n?/g, '\n').split('\n'));
}

function parseBlocks(lines) {
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i += 1; continue; }

    const fence = FENCE.exec(line);
    if (fence) {
      const [, marks, info] = fence;
      const closing = new RegExp(`^ {0,3}[${marks[0]}]{${marks.length},}[ \\t]*$`);
      const body = [];
      let closed = false;
      i += 1;
      while (i < lines.length) {
        if (closing.test(lines[i])) { closed = true; i += 1; break; }
        body.push(lines[i]);
        i += 1;
      }
      // An unclosed fence is the ordinary state of a reply mid-stream, not an
      // error: the block runs to the end of what has arrived so far, which is
      // what makes code look like code while it is still being written.
      const lang = info.trim().split(/\s+/)[0] ?? '';
      // A `math` fence is display maths, as GitHub draws it — once it is
      // closed; until then it is shown as the source being written.
      if (closed && lang.toLowerCase() === 'math' && body.join('').trim()) {
        out.push({ type: 'math', tex: body.join('\n').trim() });
        continue;
      }
      out.push({ type: 'code', lang, text: body.join('\n'), closed });
      continue;
    }

    // `$$` or `\[` opening a block closed further down — across blank lines
    // too, which a paragraph would stop at. Closed on its own line, it is a
    // paragraph, and the inline parser draws it.
    const mathOpen = /^ {0,3}(\$\$|\\\[)(.*)$/.exec(line);
    if (mathOpen) {
      const close = mathOpen[1] === '$$' ? '$$' : '\\]';
      if (!mathOpen[2].includes(close)) {
        const body = [mathOpen[2]];
        let j = i + 1;
        let closed = false;
        for (; j < lines.length; j += 1) {
          const at = lines[j].indexOf(close);
          if (at !== -1) {
            body.push(lines[j].slice(0, at));
            closed = lines[j].slice(at + close.length).trim() === '';
            break;
          }
          body.push(lines[j]);
        }
        if (closed && body.join('').trim()) {
          out.push({ type: 'math', tex: body.join('\n').trim() });
          i = j + 1;
          continue;
        }
      }
    }

    const heading = HEADING.exec(line);
    if (heading) {
      out.push({ type: 'heading', level: heading[1].length, spans: parseInline(heading[2]) });
      i += 1;
      continue;
    }

    if (RULE.test(line)) {
      out.push({ type: 'rule' });
      i += 1;
      continue;
    }

    if (QUOTE.test(line)) {
      const body = [];
      // Lazy continuation: a wrapped quote line often loses its `>`, and a
      // quote that ends mid-sentence because the model stopped repeating the
      // marker reads as two blocks that disagree.
      while (i < lines.length && lines[i].trim() && !RULE.test(lines[i]) && !FENCE.test(lines[i])) {
        body.push(lines[i].replace(QUOTE, ''));
        i += 1;
      }
      // GitHub's callouts: `> [!NOTE]` on the quote's first line names its kind.
      const alert = ALERT.exec(body[0] ?? '');
      if (alert) {
        body[0] = alert[2];
        if (!body[0].trim()) body.shift();
        out.push({ type: 'quote', alert: alert[1].toLowerCase(), blocks: parseBlocks(body) });
        continue;
      }
      out.push({ type: 'quote', blocks: parseBlocks(body) });
      continue;
    }

    if (line.includes('|') && TABLE_RULE.test(lines[i + 1] ?? '')) {
      const head = splitRow(line);
      const align = splitRow(lines[i + 1]).map((cell) => (
        /^:-+:$/.test(cell) ? 'center' : /-+:$/.test(cell) ? 'right' : /^:-+/.test(cell) ? 'left' : ''
      ));
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        rows.push(splitRow(lines[i]));
        i += 1;
      }
      out.push({ type: 'table', head, align, rows });
      continue;
    }

    if (ITEM.test(line)) {
      const [list, next] = parseList(lines, i);
      out.push(list);
      i = next;
      continue;
    }

    const para = [];
    while (i < lines.length && lines[i].trim()
      && !FENCE.test(lines[i]) && !HEADING.test(lines[i]) && !RULE.test(lines[i])
      && !QUOTE.test(lines[i]) && !ITEM.test(lines[i])) {
      para.push(lines[i].trim());
      i += 1;
    }
    // A single newline inside a paragraph is kept as a soft break: a model
    // that writes an address, or a short list without markers, means those
    // lines to be lines.
    out.push({ type: 'paragraph', spans: parseInline(para.join('\n')) });
  }

  return out;
}

/**
 * One list, and where it ends.
 *
 * Nesting is by re-entry rather than by a second code path: a continuation
 * line has the item's own indent removed and is handed back to `parseBlocks`,
 * so an indented `- b` under `- a` is simply a list inside an item. The same
 * applies to a fenced block inside a bullet, which is the shape that matters
 * most here — a numbered list of steps with a command under each one.
 */
function parseList(lines, start) {
  const first = ITEM.exec(lines[start]);
  const ordered = /\d/.test(first[2]);
  const items = [];
  const tasks = [];
  let loose = false;
  let i = start;

  while (i < lines.length) {
    const m = ITEM.exec(lines[i]);
    if (!m || /\d/.test(m[2]) !== ordered) break;

    const indent = m[1].length + m[2].length + m[3].length;
    // `- [ ] todo` and `- [x] done`: a task, drawn with its box.
    const task = TASK.exec(m[4]);
    tasks.push(task ? task[1] !== ' ' : null);
    const body = [task ? m[4].slice(task[0].length) : m[4]];
    let blanks = 0;
    i += 1;

    while (i < lines.length) {
      const l = lines[i];
      if (!l.trim()) { blanks += 1; i += 1; continue; }
      const indented = /^[ \t]*/.exec(l)[0].length >= indent;
      if (!indented && (blanks || ITEM.test(l))) break;
      // Unindented, no blank between: the model wrapped the bullet's own
      // sentence onto the next line.
      if (!indented) { body.push(l.trim()); i += 1; continue; }
      // A blank line inside an item is part of it, and it is also what makes
      // the whole list loose — a spacing decision taken once, here, rather
      // than guessed at by the renderer.
      if (blanks) { loose = true; body.push(...Array(blanks).fill('')); blanks = 0; }
      body.push(l.slice(indent));
      i += 1;
    }

    items.push(parseBlocks(body));
    // A blank line then another item keeps the list going, loosely. A blank
    // line then anything else ended it, and those blanks belong to whatever
    // comes next.
    if (blanks) {
      const next = i < lines.length ? ITEM.exec(lines[i]) : null;
      if (next && /\d/.test(next[2]) === ordered) loose = true;
      else break;
    }
  }

  const list = { type: 'list', ordered, start: ordered ? Number.parseInt(first[2], 10) : 1, loose, items };
  if (tasks.some((t) => t !== null)) list.tasks = tasks;
  return [list, i];
}

/** A table row's cells, with the outer pipes dropped and `\|` kept as text. */
function splitRow(line) {
  return line.trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim().replace(/\\\|/g, '|'));
}

/* ---------- rendering ---------- */

/** Draw a parsed message into `host`, replacing whatever was there. */
export function renderMarkdown(host, src) {
  const blocks = parseMarkdown(src);
  host.replaceChildren(...blocks.map(blockNode));
  return blocks;
}

const ALERT_TITLES = { note: 'Note', tip: 'Tip', important: 'Important', warning: 'Warning', caution: 'Caution' };

function el(tag, className = '') {
  const node = document.createElement(tag);
  if (className) node.className = className;
  return node;
}

function inlineInto(host, spans) {
  for (const span of spans) {
    switch (span.type) {
      case 'text':
        host.append(document.createTextNode(span.text));
        break;

      case 'code': {
        const code = el('code', 'md-code');
        code.textContent = span.text;
        host.append(code);
        break;
      }

      case 'math':
        host.append(mathNode(span.tex, span.display));
        break;

      case 'br':
        host.append(el('br'));
        break;

      case 'link': {
        // Checked at parse time and again here, because this is the only
        // attribute in the file that carries a value from the message.
        const href = safeHref(span.href);
        if (!href) { inlineInto(host, span.spans); break; }
        const a = el('a', 'md-link');
        a.href = href;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        // The address on hover, because a label can say anything at all and
        // the panel is too narrow to show both — under the link's own title,
        // when it has one.
        a.title = span.title ? `${span.title}\n${href}` : href;
        inlineInto(a, span.spans);
        host.append(a);
        break;
      }

      default: {
        const tag = span.type === 'strong' ? 'strong' : span.type === 'strike' ? 's' : 'em';
        const node = el(tag);
        inlineInto(node, span.spans ?? []);
        host.append(node);
      }
    }
  }
  return host;
}

/**
 * TeX, drawn from math.js's tree: text nodes, `<sup>`, `<sub>`, and spans for
 * a fraction and a root. The source is the tooltip, so what the model wrote is
 * one hover away from what it was turned into.
 */
export function mathNode(tex, display = false) {
  const host = el('span', display ? 'md-math is-display' : 'md-math');
  host.title = tex;
  return mathInto(host, parseTex(tex, { display }));
}

/**
 * A bracket drawn to the height of what it holds. A glyph stretched
 * vertically: the height is the formula's own (`texHeight`), a number, so no
 * text from the message reaches the style.
 */
function delimiterNode(glyph, height) {
  const node = el('span', 'md-delim');
  node.textContent = glyph;
  if (height > 1.2) node.style.transform = `scaleY(${Math.min(height, 8).toFixed(2)})`;
  return node;
}

function mathInto(host, nodes) {
  for (const node of nodes) {
    if (node.t === 'text') host.append(document.createTextNode(node.text));
    else if (node.t === 'br') host.append(el('br'));
    else if (node.t === 'sup' || node.t === 'sub') host.append(mathInto(el(node.t), node.nodes));
    else if (node.t === 'subsup') {
      const both = el('span', 'md-subsup');
      both.append(mathInto(el('sup'), node.sup), mathInto(el('sub'), node.sub));
      host.append(both);
    }
    else if (node.t === 'frac') {
      const frac = el('span', node.bare ? 'md-frac is-bare' : 'md-frac');
      frac.append(mathInto(el('span', 'md-num'), node.num), mathInto(el('span', 'md-den'), node.den));
      host.append(frac);
    } else if (node.t === 'sqrt') {
      if (node.index?.length) host.append(mathInto(el('sup', 'md-root-index'), node.index));
      host.append(document.createTextNode('√'));
      host.append(mathInto(el('span', 'md-sqrt'), node.nodes));
    } else if (node.t === 'stack') {
      // Limits, labels and braces: over the base, the base, under it.
      // Which sides it has decides how it sits on the line (panel.css).
      const over = Boolean(node.over || node.brace === 'over');
      const under = Boolean(node.under || node.brace === 'under');
      const stack = el('span', ['md-stack', node.rel && 'is-rel', over && 'has-over', under && 'has-under'].filter(Boolean).join(' '));
      if (node.over) stack.append(mathInto(el('span', 'md-over'), node.over));
      if (node.brace === 'over') stack.append(el('span', 'md-brace is-over'));
      stack.append(mathInto(el('span', 'md-base'), node.base));
      if (node.brace === 'under') stack.append(el('span', 'md-brace is-under'));
      if (node.under) stack.append(mathInto(el('span', 'md-under'), node.under));
      host.append(stack);
    } else if (node.t === 'box') {
      host.append(mathInto(el('span', 'md-boxed'), node.nodes));
    } else if (node.t === 'fence') {
      const height = texHeight(node.nodes);
      const fence = el('span', 'md-fence');
      if (node.open) fence.append(delimiterNode(node.open, height));
      fence.append(mathInto(el('span', 'md-fenced'), node.nodes));
      if (node.close) fence.append(delimiterNode(node.close, height));
      host.append(fence);
    } else if (node.t === 'table') {
      // A grid, one column per cell of the widest row, each aligned as the
      // environment says (`aligned` right then left, `cases` left, a matrix centred).
      // Aligned equations sit tight at their `&`; a matrix's columns stand apart.
      const table = el('span', node.align.includes('r') && node.align.includes('l') ? 'md-grid is-aligned' : 'md-grid');
      table.style.gridTemplateColumns = `repeat(${node.align.length}, auto)`;
      for (const row of node.rows) {
        node.align.forEach((align, n) => {
          table.append(mathInto(el('span', `md-cell is-${align}`), row[n] ?? []));
        });
      }
      host.append(table);
    }
  }
  return host;
}

/**
 * Put text on the clipboard, in a page that may not be allowed the clipboard.
 *
 * `navigator.clipboard` exists only in a secure context, and the web panel
 * reached from another device is `http://<address>:8787`, which is not one:
 * there it is undefined and every copy failed. The old `execCommand('copy')`
 * on a selected, off-screen textarea still works outside a secure context,
 * during a click, so it is the fallback. Resolves true when the text went.
 */
export async function copyText(text) {
  try {
    if (globalThis.navigator?.clipboard && globalThis.isSecureContext !== false) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Refused, or not allowed here; the fallback below may still work.
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.readOnly = true;
    area.style.cssText = 'position:fixed;top:0;left:-9999px;opacity:0;';
    document.body.append(area);
    area.select();
    const done = document.execCommand('copy');
    area.remove();
    return done;
  } catch {
    return false;
  }
}

/**
 * Copy for one code block, at its bottom right.
 *
 * The label is drawn by CSS from `data-label` rather than written as text, so
 * the button adds nothing to the block's `textContent` — which is what the
 * rails, the quoted reply and anything else reading a bubble's words see.
 * The code copied is the block's own text, not whatever is on screen.
 */
function copyButton(text) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'md-copy';
  button.dataset.label = 'Copy';
  button.ariaLabel = 'Copy this code';
  let timer = null;
  button.addEventListener('click', async (event) => {
    event.preventDefault();
    const ok = await copyText(text);
    button.dataset.label = ok ? 'Copied' : 'Blocked';
    clearTimeout(timer);
    timer = setTimeout(() => { button.dataset.label = 'Copy'; }, 1_500);
  });
  return button;
}

function blockNode(block) {
  switch (block.type) {
    case 'heading': {
      const h = el(`h${Math.min(block.level, 6)}`, 'md-h');
      return inlineInto(h, block.spans);
    }

    case 'code': {
      const pre = el('pre', 'md-pre');
      const code = document.createElement('code');
      code.textContent = block.text;
      // Named, when the model said what it was. A reader scanning a long
      // answer for the powershell block is scanning for the word.
      if (block.lang) pre.dataset.lang = block.lang;
      pre.append(code, copyButton(block.text));
      return pre;
    }

    case 'rule':
      return el('hr', 'md-rule');

    case 'math': {
      const p = el('p', 'md-p');
      p.append(mathNode(block.tex, true));
      return p;
    }

    case 'quote': {
      const quote = el('blockquote', block.alert ? `md-quote md-alert is-${block.alert}` : 'md-quote');
      if (block.alert) {
        const title = el('div', 'md-alert-title');
        title.textContent = ALERT_TITLES[block.alert];
        quote.append(title);
      }
      quote.append(...block.blocks.map(blockNode));
      return quote;
    }

    case 'list': {
      const list = el(block.ordered ? 'ol' : 'ul', block.loose ? 'md-list md-loose' : 'md-list');
      if (block.ordered && block.start !== 1) list.start = block.start;
      if (block.tasks) list.classList.add('md-tasks');
      for (const [n, item] of block.items.entries()) {
        const li = document.createElement('li');
        const task = block.tasks?.[n] ?? null;
        if (task !== null) {
          // Shown, not used: ticking it would change nothing the model wrote.
          li.classList.add('md-task');
          const box = el('input', 'md-check');
          box.type = 'checkbox';
          box.checked = task;
          box.disabled = true;
          li.append(box);
        }
        // A tight item is its paragraph's words, not a paragraph: wrapping
        // one-line bullets in `<p>` is where the vertical rhythm of a list
        // goes wrong, and a side panel has no room to spare for it.
        if (!block.loose && item.length === 1 && item[0].type === 'paragraph') {
          inlineInto(li, item[0].spans);
        } else {
          li.append(...item.map(blockNode));
        }
        list.append(li);
      }
      return list;
    }

    case 'table': {
      // Its own scroller. The panel is ~345px wide and a four-column table is
      // wider than that; the alternative to scrolling one table is a sideways
      // scrollbar on the whole conversation, which this file's own CSS spends
      // a paragraph explaining it does not want.
      const wrap = el('div', 'md-table-wrap');
      const table = el('table', 'md-table');
      const head = el('tr');
      block.head.forEach((cell, n) => {
        const th = el('th');
        if (block.align[n]) th.style.textAlign = block.align[n];
        head.append(inlineInto(th, parseInline(cell)));
      });
      const thead = el('thead');
      thead.append(head);
      const tbody = el('tbody');
      for (const row of block.rows) {
        const tr = el('tr');
        // Walked by header rather than by cell, so a short row is padded and a
        // long one is trimmed: a ragged table is a table that stops lining up.
        block.head.forEach((_, n) => {
          const td = el('td');
          if (block.align[n]) td.style.textAlign = block.align[n];
          tr.append(inlineInto(td, parseInline(row[n] ?? '')));
        });
        tbody.append(tr);
      }
      table.append(thead, tbody);
      wrap.append(table);
      return wrap;
    }

    default: {
      const p = el('p', 'md-p');
      return inlineInto(p, block.spans);
    }
  }
}
