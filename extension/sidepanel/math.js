/**
 * TeX, as a model writes it in an answer, turned into something readable.
 *
 * Not a typesetter. A model writes `$$\text{85} \longrightarrow \text{87}$$`
 * or `$O(n^2)$` or `\frac{a}{b}`, and the panel used to show the backslashes.
 * What is here is the subset that carries the meaning: symbols as their
 * Unicode characters, `^` and `_` as superscript and subscript, `\frac` as a
 * stacked fraction, `\sqrt` as a root, `\text` and its kin as words, and the
 * spacing TeX puts around a relation or an operator. Beyond that, the layout
 * a formula's meaning depends on: matrices and aligned equations as grids,
 * `\left…\right` brackets that stretch over what they hold, limits under and
 * over `\sum` and `\lim` in display maths, and labels over and under a symbol
 * (`\overset`, `\overbrace`, `\xrightarrow`). Anything it does not know is
 * left as it was written, backslash included, so nothing is lost or guessed.
 *
 * Pure, like `parseMarkdown`: a string in, a tree out, no `document`. The
 * renderer in markdown.js turns the tree into nodes — never HTML — for the
 * reason that file gives.
 *
 * The tree:
 *   - `{ t: 'text', text }`, `{ t: 'br' }`
 *   - `{ t: 'sup' | 'sub', nodes }`, `{ t: 'subsup', sub, sup }` (both on one base)
 *   - `{ t: 'frac', num, den, bare? }` — `bare` draws no bar (`\binom`)
 *   - `{ t: 'sqrt', index, nodes }`
 *   - `{ t: 'stack', base, over, under, brace?, rel? }` — a label over and/or
 *     under a base: limits, `\overset`, `\xrightarrow`; `brace` is `over` or
 *     `under`; `rel` is spaced as a relation (an arrow)
 *   - `{ t: 'box', nodes }` — `\boxed`
 *   - `{ t: 'fence', open, close, nodes }` — brackets that stretch
 *   - `{ t: 'table', rows, align }` — rows of cells, each cell nodes; `align`
 *     is one of `l`, `c`, `r` per column
 */

const GREEK = {
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ϵ', varepsilon: 'ε', zeta: 'ζ', eta: 'η', theta: 'θ',
  vartheta: 'ϑ', iota: 'ι', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π', varpi: 'ϖ', rho: 'ρ',
  varrho: 'ϱ', sigma: 'σ', varsigma: 'ς', tau: 'τ', upsilon: 'υ', phi: 'ϕ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
  Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π', Sigma: 'Σ', Upsilon: 'Υ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
};

/** Relations and arrows: spaced on both sides, as TeX spaces them. */
const RELATIONS = {
  to: '→', rightarrow: '→', longrightarrow: '⟶', leftarrow: '←', longleftarrow: '⟵', gets: '←',
  Rightarrow: '⇒', Longrightarrow: '⟹', implies: '⟹', Leftarrow: '⇐', Longleftarrow: '⟸',
  leftrightarrow: '↔', longleftrightarrow: '⟷', Leftrightarrow: '⇔', Longleftrightarrow: '⟺', iff: '⟺',
  mapsto: '↦', longmapsto: '⟼', uparrow: '↑', downarrow: '↓', Uparrow: '⇑', Downarrow: '⇓',
  hookrightarrow: '↪', rightleftharpoons: '⇌',
  leq: '≤', le: '≤', geq: '≥', ge: '≥', neq: '≠', ne: '≠', approx: '≈', sim: '∼', simeq: '≃', cong: '≅',
  equiv: '≡', propto: '∝', ll: '≪', gg: '≫', in: '∈', notin: '∉', ni: '∋', subset: '⊂', subseteq: '⊆',
  supset: '⊃', supseteq: '⊇', perp: '⊥', parallel: '∥', mid: '∣', models: '⊨', vdash: '⊢', coloneqq: '≔',
  triangleq: '≜', doteq: '≐', prec: '≺', succ: '≻', preceq: '⪯', succeq: '⪰',
};

/** Binary operators: spaced on both sides too. */
const OPERATORS = {
  times: '×', cdot: '·', div: '÷', pm: '±', mp: '∓', ast: '∗', star: '⋆', circ: '∘', bullet: '•',
  cup: '∪', cap: '∩', setminus: '∖', wedge: '∧', land: '∧', vee: '∨', lor: '∨', oplus: '⊕', otimes: '⊗',
};

/** Large operators: their limits go under and over them in display maths. */
const BIG = {
  sum: '∑', prod: '∏', coprod: '∐', bigcup: '⋃', bigcap: '⋂', bigoplus: '⨁', bigotimes: '⨂',
  bigvee: '⋁', bigwedge: '⋀', bigsqcup: '⨆',
};

/** Everything else that is one character. */
const SYMBOLS = {
  ...GREEK,
  infty: '∞', partial: '∂', nabla: '∇', forall: '∀', exists: '∃', nexists: '∄', emptyset: '∅', varnothing: '∅',
  neg: '¬', lnot: '¬', int: '∫', iint: '∬', iiint: '∭', oint: '∮',
  ldots: '…', cdots: '⋯', dots: '…', vdots: '⋮', ddots: '⋱', prime: '′', angle: '∠', triangle: '△',
  ell: 'ℓ', hbar: 'ℏ', aleph: 'ℵ', Re: 'ℜ', Im: 'ℑ', top: '⊤', bot: '⊥', therefore: '∴', because: '∵',
  langle: '⟨', rangle: '⟩', lfloor: '⌊', rfloor: '⌋', lceil: '⌈', rceil: '⌉', lbrace: '{', rbrace: '}',
  vert: '|', Vert: '‖', backslash: '\\', degree: '°', checkmark: '✓', square: '□', blacksquare: '■',
  quad: ' ', qquad: '  ',
};

/** Named functions, upright as TeX sets them. */
const FUNCTIONS = new Set([
  'sin', 'cos', 'tan', 'cot', 'sec', 'csc', 'arcsin', 'arccos', 'arctan', 'sinh', 'cosh', 'tanh',
  'log', 'ln', 'lg', 'exp', 'lim', 'liminf', 'limsup', 'max', 'min', 'sup', 'inf', 'arg', 'argmax', 'argmin',
  'det', 'dim', 'gcd', 'deg', 'ker', 'hom', 'Pr', 'mod', 'bmod',
]);

/** Functions whose limits go under them in display maths, as `\sum`'s do. */
const LIMIT_FUNCTIONS = new Set(['lim', 'liminf', 'limsup', 'max', 'min', 'sup', 'inf', 'argmax', 'argmin', 'det', 'gcd', 'Pr']);

/** Commands whose argument is words, shown as they are. */
const TEXTUAL = new Set([
  'text', 'textrm', 'textnormal', 'mathrm', 'mbox', 'textbf', 'mathbf', 'boldsymbol', 'bm', 'textit', 'mathit',
  'textsf', 'mathsf', 'texttt', 'mathtt', 'mathcal', 'mathscr', 'mathfrak', 'operatorname', 'emph',
]);

/** Accents, as the combining character put after a single character. */
const ACCENTS = {
  hat: '̂', widehat: '̂', bar: '̄', overline: '̅', tilde: '̃', widetilde: '̃',
  vec: '⃗', dot: '̇', ddot: '̈', acute: '́', grave: '̀', breve: '̆', check: '̌',
};

const DOUBLE_STRUCK = {
  A: '𝔸', B: '𝔹', C: 'ℂ', D: '𝔻', E: '𝔼', F: '𝔽', G: '𝔾', H: 'ℍ', I: '𝕀', J: '𝕁', K: '𝕂', L: '𝕃', M: '𝕄',
  N: 'ℕ', O: '𝕆', P: 'ℙ', Q: 'ℚ', R: 'ℝ', S: '𝕊', T: '𝕋', U: '𝕌', V: '𝕍', W: '𝕎', X: '𝕏', Y: '𝕐', Z: 'ℤ',
  1: '𝟙',
};

/** Sizing and spacing that changes nothing a reader needs. */
const IGNORED = new Set([
  'big', 'Big', 'bigg', 'Bigg', 'bigl', 'bigr', 'Bigl', 'Bigr', 'biggl', 'biggr', 'bigm', 'Bigm', 'middle',
  'nolimits', 'displaystyle', 'textstyle', 'scriptstyle', 'scriptscriptstyle', 'nonumber', 'notag', 'hline',
  'centering', 'small', 'large', 'Large', 'normalsize',
]);

/** Ignored with their arguments: a label, a tag, a space, a colour. */
const IGNORED_WITH_ARGUMENT = new Set(['label', 'tag', 'hspace', 'vspace', 'phantom', 'hphantom', 'vphantom', 'ref', 'eqref']);

/** What `\left` and `\right` may be followed by, besides a plain character. */
const DELIMITERS = {
  '{': '{', '}': '}', '|': '‖', langle: '⟨', rangle: '⟩', lvert: '|', rvert: '|', lVert: '‖', rVert: '‖',
  vert: '|', Vert: '‖', lfloor: '⌊', rfloor: '⌋', lceil: '⌈', rceil: '⌉', lbrace: '{', rbrace: '}',
  lbrack: '[', rbrack: ']', uparrow: '↑', downarrow: '↓',
};

/** Environments that are a grid: the brackets around them and how their columns align. */
const ENVIRONMENTS = {
  matrix: ['', '', 'c'], pmatrix: ['(', ')', 'c'], bmatrix: ['[', ']', 'c'], Bmatrix: ['{', '}', 'c'],
  vmatrix: ['|', '|', 'c'], Vmatrix: ['‖', '‖', 'c'], smallmatrix: ['', '', 'c'],
  cases: ['{', '', 'l'], dcases: ['{', '', 'l'], rcases: ['', '}', 'l'],
  aligned: ['', '', 'rl'], align: ['', '', 'rl'], 'align*': ['', '', 'rl'], alignat: ['', '', 'rl'], 'alignat*': ['', '', 'rl'],
  split: ['', '', 'rl'], eqnarray: ['', '', 'rcl'], 'eqnarray*': ['', '', 'rcl'],
  gathered: ['', '', 'c'], gather: ['', '', 'c'], 'gather*': ['', '', 'c'], multline: ['', '', 'c'],
  array: ['', '', null], subarray: ['', '', null],
};

const SPACES = { ',': ' ', ':': ' ', ';': ' ', '!': '', ' ': ' ', '>': ' ' };

const SPACED = ' ';

/**
 * Parse TeX into the tree above. Never throws: what cannot be read is text.
 * `display` is whether it is set on a line of its own, which decides where
 * `\sum`'s and `\lim`'s limits go, as TeX decides it.
 */
export function parseTex(src, { display = false } = {}) {
  const s = String(src ?? '');
  let i = 0;

  const group = () => {
    // After `{`: everything to the matching `}`.
    const nodes = sequence('}');
    if (s[i] === '}') i += 1;
    return nodes;
  };

  /** Read `{…}` verbatim, for `\text`: TeX keeps a text argument's spaces. */
  const rawGroup = () => {
    skipSpace();
    if (s[i] !== '{') return '';
    let depth = 0;
    const from = i + 1;
    for (; i < s.length; i += 1) {
      if (s[i] === '\\') { i += 1; continue; }
      if (s[i] === '{') depth += 1;
      else if (s[i] === '}') {
        depth -= 1;
        if (depth === 0) { i += 1; return s.slice(from, i - 1).replace(/\\([{}$%&#_ ])/g, '$1'); }
      }
    }
    return s.slice(from);
  };

  /** `[…]`, an optional argument, verbatim; null when there is none. */
  const optional = () => {
    skipSpace();
    if (s[i] !== '[') return null;
    const close = s.indexOf(']', i);
    if (close === -1) return null;
    const inside = s.slice(i + 1, close);
    i = close + 1;
    return inside;
  };

  const skipSpace = () => { while (/\s/.test(s[i] ?? '')) i += 1; };

  /** One argument: a group, a command, or one character. */
  const argument = () => {
    skipSpace();
    if (i >= s.length) return [];
    if (s[i] === '{') { i += 1; return group(); }
    if (s[i] === '\\') return atom() ?? [];
    const ch = s[i];
    i += 1;
    return [{ t: 'text', text: ch === '-' ? '−' : ch }];
  };

  /** The delimiter after `\left` or `\right`: `(`, `\{`, `\langle`, or `.` for none. */
  const delimiter = () => {
    skipSpace();
    const ch = s[i];
    if (ch === undefined) return '';
    if (ch === '.') { i += 1; return ''; }
    if (ch === '\\') {
      const name = /^[A-Za-z]+/.exec(s.slice(i + 1))?.[0] ?? s[i + 1] ?? '';
      i += 1 + name.length;
      return DELIMITERS[name] ?? name;
    }
    i += 1;
    return ch;
  };

  /**
   * `\begin{env}…\end{env}`, from just after `\begin`. A grid environment is
   * split at `\\` into rows and at `&` into cells, at the top level only — a
   * nested environment or a braced group keeps its own — and each cell is
   * parsed on its own. Anything else is its content, parsed in place.
   */
  const environment = () => {
    const env = rawGroup();
    const shape = ENVIRONMENTS[env];
    let columns = shape?.[2] ?? 'c';
    if (env === 'array' || env === 'subarray' || env === 'tabular') columns = rawGroup().replace(/[^lcr]/g, '') || 'c';
    if (env === 'alignat' || env === 'alignat*') rawGroup();
    const from = i;
    let depth = 0;
    let end = s.length;
    let after = s.length;
    const opener = /\\(begin|end)\s*\{([^}]*)\}/g;
    opener.lastIndex = i;
    for (let m = opener.exec(s); m; m = opener.exec(s)) {
      if (m[1] === 'begin') { depth += 1; continue; }
      if (depth > 0) { depth -= 1; continue; }
      end = m.index;
      after = m.index + m[0].length;
      break;
    }
    const body = s.slice(from, end);
    i = after;
    if (!shape && env !== 'tabular') return parseTex(body, { display });
    const rows = splitGrid(body).map((row) => row.map((cell) => parseTex(cell, { display })));
    // A trailing `\\` leaves an empty last row, which is no row at all.
    while (rows.length > 1 && rows.at(-1).every((cell) => cell.length === 0)) rows.pop();
    const width = Math.max(1, ...rows.map((row) => row.length));
    const align = Array.from({ length: width }, (_, n) => columns[n % columns.length] ?? 'c');
    const table = { t: 'table', rows, align };
    const [open, close] = shape ?? ['', ''];
    return open || close ? [{ t: 'fence', open, close, nodes: [table] }] : [table];
  };

  /** One thing at `i`, as nodes; null when it was nothing (a space, an ignored command). */
  const atom = () => {
    const ch = s[i];
    if (ch === '\\') {
      const name = /^[A-Za-z]+/.exec(s.slice(i + 1))?.[0];
      if (!name) {
        const next = s[i + 1] ?? '';
        i += 2;
        if (next === '\\') return [{ t: 'br' }];
        if (next in SPACES) return SPACES[next] ? [{ t: 'text', text: SPACES[next] }] : null;
        return [{ t: 'text', text: next }];
      }
      i += 1 + name.length;
      // `\operatorname*`, `\align*` and the like: the star is not content.
      const starred = s[i] === '*';
      if (starred) i += 1;
      if (name === 'frac' || name === 'dfrac' || name === 'tfrac' || name === 'cfrac') {
        const num = argument();
        const den = argument();
        return [{ t: 'frac', num, den }];
      }
      if (name === 'binom' || name === 'dbinom' || name === 'tbinom') {
        const top = argument();
        const bottom = argument();
        return [{ t: 'fence', open: '(', close: ')', nodes: [{ t: 'frac', num: top, den: bottom, bare: true }] }];
      }
      if (name === 'sqrt') {
        const index = optional();
        return [{ t: 'sqrt', index: index === null ? null : parseTex(index), nodes: argument() }];
      }
      if (name === 'left') {
        const open = delimiter();
        const nodes = sequence(null, true);
        let close = '';
        if (/^\\right(?![A-Za-z])/.test(s.slice(i))) {
          i += '\\right'.length;
          close = delimiter();
        }
        return [{ t: 'fence', open, close, nodes }];
      }
      // A stray `\right` with no `\left`: its delimiter, at ordinary size.
      if (name === 'right') return [{ t: 'text', text: delimiter() }];
      if (name === 'begin') return environment();
      if (name === 'end') { rawGroup(); return null; }
      if (name === 'overset' || name === 'stackrel' || name === 'underset') {
        const label = argument();
        const base = argument();
        return [{ t: 'stack', base, over: name === 'underset' ? null : label, under: name === 'underset' ? label : null }];
      }
      if (name === 'overbrace' || name === 'underbrace') {
        // The label comes after, as `^{…}` or `_{…}`, and `sequence` puts it in.
        return [{ t: 'stack', base: argument(), over: null, under: null, brace: name === 'overbrace' ? 'over' : 'under', takes: true }];
      }
      if (name === 'xrightarrow' || name === 'xleftarrow' || name === 'xRightarrow' || name === 'xLeftarrow') {
        const below = optional();
        const above = argument();
        const arrow = { xrightarrow: '⟶', xleftarrow: '⟵', xRightarrow: '⟹', xLeftarrow: '⟸' }[name];
        return [{
          t: 'stack',
          base: [{ t: 'text', text: arrow }],
          over: above,
          under: below === null ? null : parseTex(below),
          op: true,
        }];
      }
      if (name === 'boxed' || name === 'fbox') return [{ t: 'box', nodes: name === 'fbox' ? [{ t: 'text', text: rawGroup() }] : argument() }];
      if (name === 'color' || name === 'textcolor' || name === 'colorbox') {
        // The colour is dropped: a model's choice of colour is not meaning,
        // and nothing from the message is put into a style. `\color{red} x`
        // colours what follows rather than an argument, which is then just text.
        rawGroup();
        return name === 'color' ? null : argument();
      }
      if (IGNORED_WITH_ARGUMENT.has(name)) { rawGroup(); return null; }
      if (name === 'mathbb') {
        const raw = rawGroup();
        return [{ t: 'text', text: [...raw].map((c) => DOUBLE_STRUCK[c] ?? c).join('') }];
      }
      if (TEXTUAL.has(name)) {
        // Words in `\text` keep their spaces; maths in `\mathbf{x+1}` is still maths.
        if (/^(?:text|mbox|emph)/.test(name)) return [{ t: 'text', text: rawGroup() }];
        const nodes = argument();
        if (name !== 'operatorname') return nodes;
        // `\operatorname*{arg\,max}` takes its limits under it, like `\lim`.
        return starred && display ? [{ t: 'text', text: nodes.map((n) => n.text ?? '').join(''), limits: true }] : [...nodes, { t: 'text', text: ' ' }];
      }
      if (name in ACCENTS) {
        const nodes = argument();
        const only = nodes.length === 1 && nodes[0].t === 'text' && [...nodes[0].text].length === 1;
        return only ? [{ t: 'text', text: nodes[0].text + ACCENTS[name] }] : nodes;
      }
      if (name === 'limits') {
        // Forces the limits under and over whatever came before; `sequence` reads it.
        return [{ t: 'limits' }];
      }
      if (IGNORED.has(name)) return null;
      if (name in RELATIONS) return [{ t: 'text', text: `${SPACED}${RELATIONS[name]}${SPACED}`, op: true }];
      if (name in OPERATORS) return [{ t: 'text', text: `${SPACED}${OPERATORS[name]}${SPACED}`, op: true }];
      if (name in BIG) return [{ t: 'text', text: BIG[name], ...(display ? { limits: true } : {}) }];
      if (name in SYMBOLS) return [{ t: 'text', text: SYMBOLS[name] }];
      if (FUNCTIONS.has(name)) {
        if (name === 'bmod') return [{ t: 'text', text: ' mod ' }];
        const word = name === 'argmax' ? 'arg max' : name === 'argmin' ? 'arg min' : name;
        if (display && LIMIT_FUNCTIONS.has(name) && /^\s*[_^]/.test(s.slice(i))) return [{ t: 'text', text: word, limits: true }];
        // A thin space before its argument; none before a sub/superscript or a bracket.
        // Nor at the end of a group or a cell, where nothing follows it.
        const next = /\S/.exec(s.slice(i))?.[0] ?? '';
        return [{ t: 'text', text: next && !'^_({[}&)]'.includes(next) ? `${word} ` : word }];
      }
      if (name === 'not') {
        const next = argument();
        const text = next.map((n) => n.text ?? '').join('').trim();
        return [{ t: 'text', text: `${SPACED}${text}̸${SPACED}`, op: true }];
      }
      // Unknown: as written, its arguments with their braces, so the reader
      // sees what the model meant to say.
      let written = `\\${name}${starred ? '*' : ''}`;
      while (s[i] === '{') written += `{${rawGroup()}}`;
      return [{ t: 'text', text: written }];
    }
    if (ch === '{') { i += 1; return group(); }
    if (/\s/.test(ch)) { i += 1; return null; }
    if (ch === '~') { i += 1; return [{ t: 'text', text: ' ' }]; }
    if (ch === '&') { i += 1; return [{ t: 'text', text: ' ' }]; }
    i += 1;
    if (ch === '=' || ch === '<' || ch === '>' || ch === '+') return [{ t: 'text', text: `${SPACED}${ch}${SPACED}`, op: true }];
    if (ch === '-') return [{ t: 'text', text: '−', minus: true }];
    if (ch === "'") return [{ t: 'text', text: '′' }];
    return [{ t: 'text', text: ch }];
  };

  /**
   * Atoms until `stop`, a `\right` (inside `\left…\right`), or the end, with
   * `^` and `_` attached to what came before: a superscript and subscript on
   * one base are one node, and on a large operator in display maths, or on a
   * brace, they are its limits or its label.
   */
  function sequence(stop, untilRight = false) {
    const out = [];
    while (i < s.length && s[i] !== stop) {
      if (untilRight && /^\\right(?![A-Za-z])/.test(s.slice(i, i + 7))) break;
      const ch = s[i];
      if (ch === '^' || ch === '_') {
        i += 1;
        const nodes = argument();
        const over = ch === '^';
        const prev = out.at(-1);
        if (prev?.t === 'stack' && prev.takes) {
          prev[over ? 'over' : 'under'] = nodes;
          continue;
        }
        if (prev?.limits) {
          out[out.length - 1] = {
            t: 'stack', base: [{ t: 'text', text: prev.text }], over: over ? nodes : null, under: over ? null : nodes, takes: true,
          };
          continue;
        }
        const kind = over ? 'sup' : 'sub';
        if (prev && (prev.t === 'sup' || prev.t === 'sub') && prev.t !== kind) {
          out[out.length - 1] = { t: 'subsup', sub: prev.t === 'sub' ? prev.nodes : nodes, sup: prev.t === 'sup' ? prev.nodes : nodes };
          continue;
        }
        out.push({ t: kind, nodes });
        continue;
      }
      if (ch === '}') { i += 1; continue; }
      const nodes = atom();
      if (!nodes) continue;
      // `\limits` after an operator: its limits go under and over it, inline too.
      if (nodes.length === 1 && nodes[0].t === 'limits') {
        const prev = out.at(-1);
        if (prev?.t === 'text') prev.limits = true;
        continue;
      }
      out.push(...nodes);
    }
    for (const node of out) if (node.t === 'stack') delete node.takes;
    return tidy(out);
  }

  return sequence(null);
}

/**
 * The rows of a grid environment's body, each a list of cell sources: split at
 * `\\` and `&` where neither is inside braces or a nested environment. An
 * optional spacing after `\\` (`\\[4pt]`) is dropped.
 */
function splitGrid(body) {
  const rows = [[]];
  let cell = '';
  let braces = 0;
  let envs = 0;
  for (let k = 0; k < body.length; k += 1) {
    const ch = body[k];
    if (ch === '\\') {
      const rest = body.slice(k);
      const env = /^\\(begin|end)\s*\{[^}]*\}/.exec(rest);
      if (env) {
        envs += env[1] === 'begin' ? 1 : -1;
        cell += env[0];
        k += env[0].length - 1;
        continue;
      }
      if (body[k + 1] === '\\' && braces === 0 && envs === 0) {
        rows.at(-1).push(cell);
        rows.push([]);
        cell = '';
        k += 1;
        const spacing = /^\s*\[[^\]]*\]/.exec(body.slice(k + 1));
        if (spacing) k += spacing[0].length;
        continue;
      }
      cell += ch + (body[k + 1] ?? '');
      k += 1;
      continue;
    }
    if (ch === '{') braces += 1;
    if (ch === '}') braces -= 1;
    if (ch === '&' && braces === 0 && envs === 0) {
      rows.at(-1).push(cell);
      cell = '';
      continue;
    }
    cell += ch;
  }
  rows.at(-1).push(cell);
  return rows;
}

/**
 * A minus between two things is subtraction, and spaced; at the start, or
 * after an operator or an opening bracket, it is a sign, and is not.
 * Neighbouring text is merged, and an operator at either end loses its outer
 * space, so `=x` in a superscript is not padded.
 */
function tidy(nodes) {
  const out = [];
  for (const node of nodes) {
    if (node.minus) {
      const prev = out.at(-1);
      const sign = !prev || prev.op || (prev.t === 'text' && /[([{,⟨|\s]$/.test(prev.text));
      out.push(sign ? { t: 'text', text: '−' } : { t: 'text', text: `${SPACED}−${SPACED}`, op: true });
      continue;
    }
    const prev = out.at(-1);
    if (node.t === 'text' && prev?.t === 'text' && !node.op && !prev.op && !node.limits && !prev.limits) {
      prev.text += node.text;
      continue;
    }
    out.push({ ...node });
  }
  // Two spaces where operators meet, and none at the ends.
  for (let k = 0; k < out.length; k += 1) {
    const node = out[k];
    if (node.t === 'stack' && node.op) {
      // An extensible arrow is a relation: the renderer spaces it like one.
      delete node.op;
      node.rel = true;
      continue;
    }
    if (node.t !== 'text') continue;
    if (k === 0) node.text = node.text.replace(/^ +/, '');
    if (k === out.length - 1) node.text = node.text.replace(/ +$/, '');
    if (node.op && out[k + 1]?.op) node.text = node.text.replace(/ +$/, '');
    delete node.op;
    delete node.minus;
    delete node.limits;
  }
  return out.filter((n) => n.t !== 'text' || n.text !== '');
}

/**
 * How many lines tall a formula stands, roughly: what a stretching bracket is
 * scaled to. A line of text is 1; a fraction is its two halves; a grid is its
 * rows; limits and labels add a little.
 */
export function texHeight(nodes) {
  let h = 1;
  for (const n of nodes ?? []) {
    if (n.t === 'frac') h = Math.max(h, texHeight(n.num) * 0.8 + texHeight(n.den) * 0.8);
    else if (n.t === 'table') h = Math.max(h, n.rows.reduce((sum, row) => sum + Math.max(1, ...row.map(texHeight)), 0));
    else if (n.t === 'fence' || n.t === 'sqrt' || n.t === 'box') h = Math.max(h, texHeight(n.nodes));
    else if (n.t === 'stack') h = Math.max(h, texHeight(n.base) + (n.over ? 0.6 : 0) + (n.under ? 0.6 : 0));
    else if (n.t === 'subsup') h = Math.max(h, 1.3);
  }
  return h;
}

/** The tree as plain text, for a tooltip or a test: `x²`-style is not attempted, `^`/`_` are kept. */
export function texText(nodes) {
  return nodes.map((n) => {
    if (n.t === 'text') return n.text;
    if (n.t === 'sup') return `^(${texText(n.nodes)})`;
    if (n.t === 'sub') return `_(${texText(n.nodes)})`;
    if (n.t === 'subsup') return `_(${texText(n.sub)})^(${texText(n.sup)})`;
    if (n.t === 'frac') return `(${texText(n.num)})/(${texText(n.den)})`;
    if (n.t === 'sqrt') return `√(${texText(n.nodes)})`;
    if (n.t === 'stack') {
      return `${texText(n.base)}${n.under ? `_[${texText(n.under)}]` : ''}${n.over ? `^[${texText(n.over)}]` : ''}`;
    }
    if (n.t === 'box') return `[${texText(n.nodes)}]`;
    if (n.t === 'fence') return `${n.open}${texText(n.nodes)}${n.close}`;
    if (n.t === 'table') return n.rows.map((row) => row.map(texText).join(' & ')).join(' \\\\ ');
    if (n.t === 'br') return '\n';
    return '';
  }).join('');
}
