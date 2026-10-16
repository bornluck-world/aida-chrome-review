/**
 * Colour for fenced code, by a tokenizer small enough to read.
 *
 * The usual highlighters build an HTML string, and the transcript's rule is
 * nodes only (markdown.js says why). So this one returns plain data: a list of
 * `{ k, text }` pieces whose texts join back to exactly the code given, and
 * the renderer makes each a text node or a `<span class="md-tok-…">`. Nothing
 * here touches the DOM, so it is tested in node like the parser.
 *
 * **What it reads.** JS and TS, Python, shell, PowerShell and JSON: what a
 * model on this machine writes most. Any other language, or none, is drawn as
 * plain text, as before.
 *
 * **What it is not.** A grammar. Each language is a list of sticky patterns
 * tried in order at each position, so a string is a string and a comment a
 * comment, and words are classed by a list. It is wrong in the ways a list of
 * patterns is wrong — a JS regex literal is not recognised, a shell word is
 * not told apart from a command — and right about the parts that make code
 * easier to read: what is quoted, what is commented out, what is a keyword.
 *
 * Kinds, each a class in panel.css: `com` comment, `str` string, `num`
 * number, `kw` keyword, `lit` literal (true, null…), `var` variable, `fn` a
 * call or a cmdlet, `attr` a flag or parameter, `key` a JSON key, `type` a
 * PowerShell type.
 */

/** Past this, a block is drawn plain: a log pasted whole is read, not coloured. */
const MAX_CHARS = 200_000;

const words = (list) => new Set(list.split(/\s+/).filter(Boolean));

const NUMBER = /(?:0[xX][\da-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?n?|\.\d+(?:[eE][+-]?\d+)?)/y;

/** The next character that is not a space, for `name(` and `"key":`. */
function nextVisible(text, at) {
  const m = /[ \t]*(\S?)/y;
  m.lastIndex = at;
  return m.exec(text)?.[1] ?? '';
}

const JS_KW = words(`
  break case catch class const continue debugger default delete do else export extends finally for
  function if import in instanceof let new of return super switch throw try typeof var void while with
  yield async await static get set from as type interface enum implements private public protected
  readonly declare namespace abstract keyof satisfies`);
const JS_LIT = words('true false null undefined NaN Infinity this');

const js = [
  ['com', /\/\/[^\n]*/y],
  ['com', /\/\*[\s\S]*?(?:\*\/|$)/y],
  ['str', /"(?:[^"\\\n]|\\.)*"?/y],
  ['str', /'(?:[^'\\\n]|\\.)*'?/y],
  ['str', /`(?:[^`\\]|\\[\s\S])*`?/y],
  ['num', NUMBER],
  [(word, text, end) => (JS_KW.has(word) ? 'kw' : JS_LIT.has(word) ? 'lit' : nextVisible(text, end) === '(' ? 'fn' : null), /[A-Za-z_$][\w$]*/y],
];

const PY_KW = words(`
  and or not in is if elif else for while def class return import from as with try except finally
  raise pass break continue lambda yield global nonlocal assert del async await match case`);
const PY_LIT = words('True False None self cls');

const python = [
  ['com', /#[^\n]*/y],
  ['str', /(?:[rRbBuUfF]{1,2})?(?:"""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$))/y],
  ['str', /(?:[rRbBuUfF]{1,2})?(?:"(?:[^"\\\n]|\\.)*"?|'(?:[^'\\\n]|\\.)*'?)/y],
  ['fn', /@[A-Za-z_][\w.]*/y],
  ['num', NUMBER],
  [(word, text, end) => (PY_KW.has(word) ? 'kw' : PY_LIT.has(word) ? 'lit' : nextVisible(text, end) === '(' ? 'fn' : null), /[A-Za-z_]\w*/y],
];

const SH_KW = words(`
  if then else elif fi for while until do done case esac in function select return exit export local
  readonly declare unset shift break continue source alias set trap eval exec`);

const shell = [
  // `#` opens a comment only where a word starts: `${#x}` and `a#b` are not.
  ['com', /(?<![^\s;|&()])#[^\n]*/y],
  ['str', /'[^']*'?/y],
  ['str', /"(?:[^"\\]|\\[\s\S])*"?/y],
  ['var', /\$(?:\{[^}\n]*\}?|[A-Za-z_]\w*|[0-9@#?$!*-])/y],
  ['attr', /(?<![^\s])--?[A-Za-z][\w-]*/y],
  ['num', /(?<![\w.-])\d+(?![\w.])/y],
  [(word) => (SH_KW.has(word) ? 'kw' : null), /[A-Za-z_][\w.-]*/y],
];

const PS_KW = words(`
  if else elseif switch foreach for while do until break continue return function param begin process
  end try catch finally throw trap filter in exit class enum using dynamicparam`);

const powershell = [
  ['com', /<#[\s\S]*?(?:#>|$)/y],
  ['com', /#[^\n]*/y],
  ['str', /@"[\s\S]*?(?:\n"@|$)/y],
  ['str', /@'[\s\S]*?(?:\n'@|$)/y],
  ['str', /"(?:[^"`]|`[\s\S]|"")*"?/y],
  ['str', /'(?:[^']|'')*'?/y],
  [(word) => (/^\$(?:true|false|null)$/i.test(word) ? 'lit' : 'var'), /\$(?:\{[^}\n]*\}?|[A-Za-z_]\w*(?::\w+)?|[$?^_])/y],
  ['type', /\[[A-Za-z][\w.]*(?:\[\])?\]/y],
  ['attr', /(?<![^\s(|])-[A-Za-z]\w*/y],
  ['num', NUMBER],
  [(word) => (PS_KW.has(word.toLowerCase()) ? 'kw' : /^[A-Za-z]+-[A-Za-z]\w*$/.test(word) ? 'fn' : null), /[A-Za-z_]\w*(?:-[A-Za-z]\w*)?/y],
];

const json = [
  ['com', /\/\/[^\n]*/y],
  ['com', /\/\*[\s\S]*?(?:\*\/|$)/y],
  [(word, text, end) => (nextVisible(text, end) === ':' ? 'key' : 'str'), /"(?:[^"\\\n]|\\.)*"?/y],
  ['num', /-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/y],
  [(word) => (/^(?:true|false|null)$/.test(word) ? 'lit' : null), /[A-Za-z_]\w*/y],
];

/** The names a fence may give each language, lower-cased. */
const LANGS = new Map([
  ...['js', 'javascript', 'jsx', 'mjs', 'cjs', 'ts', 'typescript', 'tsx', 'node'].map((n) => [n, js]),
  ...['py', 'python', 'python3', 'py3'].map((n) => [n, python]),
  ...['sh', 'bash', 'shell', 'zsh', 'shellscript', 'console', 'terminal'].map((n) => [n, shell]),
  ...['powershell', 'ps1', 'pwsh', 'ps', 'psm1'].map((n) => [n, powershell]),
  ...['json', 'jsonc', 'json5'].map((n) => [n, json]),
]);

/** Whether a fence's language is one this file colours. */
export function highlights(lang) {
  return LANGS.has(String(lang ?? '').toLowerCase());
}

/**
 * The code as `{ k, text }` pieces, `k` null for plain text, or null when the
 * language is not one read here (or the block is too long to be worth it).
 * The texts always join back to `code`.
 */
export function highlight(lang, code) {
  const rules = LANGS.get(String(lang ?? '').toLowerCase());
  const text = String(code ?? '');
  if (!rules || !text || text.length > MAX_CHARS) return null;
  const out = [];
  const push = (k, piece) => {
    const last = out.at(-1);
    if (last && last.k === k) last.text += piece;
    else out.push({ k, text: piece });
  };
  let i = 0;
  scan: while (i < text.length) {
    for (const [kind, pattern] of rules) {
      pattern.lastIndex = i;
      const m = pattern.exec(text);
      if (!m || !m[0]) continue;
      const end = i + m[0].length;
      push(typeof kind === 'function' ? kind(m[0], text, end) : kind, m[0]);
      i = end;
      continue scan;
    }
    push(null, text[i]);
    i += 1;
  }
  return out;
}
