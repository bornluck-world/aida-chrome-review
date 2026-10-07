/**
 * TeX, as a model writes it in an answer, turned into something readable.
 *
 * Not a typesetter. A model writes `$$\text{85} \longrightarrow \text{87}$$`
 * or `$O(n^2)$` or `\frac{a}{b}`, and the panel used to show the backslashes.
 * What is here is the subset that carries the meaning: symbols as their
 * Unicode characters, `^` and `_` as superscript and subscript, `\frac` as a
 * stacked fraction, `\sqrt` as a root, `\text` and its kin as words, and the
 * spacing TeX puts around a relation or an operator. Anything it does not know
 * is left as it was written, backslash included, so nothing is lost or guessed.
 *
 * Pure, like `parseMarkdown`: a string in, a tree out, no `document`. The
 * renderer in markdown.js turns the tree into nodes — never HTML — for the
 * reason that file gives.
 *
 * The tree: `{ t: 'text', text }`, `{ t: 'sup' | 'sub', nodes }`,
 * `{ t: 'subsup', sub, sup }` (both on one base), `{ t: 'frac', num, den }`,
 * `{ t: 'sqrt', index, nodes }`, `{ t: 'br' }`.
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
};

/** Binary operators: spaced on both sides too. */
const OPERATORS = {
  times: '×', cdot: '·', div: '÷', pm: '±', mp: '∓', ast: '∗', star: '⋆', circ: '∘', bullet: '•',
  cup: '∪', cap: '∩', setminus: '∖', wedge: '∧', land: '∧', vee: '∨', lor: '∨', oplus: '⊕', otimes: '⊗',
};

/** Everything else that is one character. */
const SYMBOLS = {
  ...GREEK,
  infty: '∞', partial: '∂', nabla: '∇', forall: '∀', exists: '∃', nexists: '∄', emptyset: '∅', varnothing: '∅',
  neg: '¬', lnot: '¬', sum: '∑', prod: '∏', coprod: '∐', int: '∫', iint: '∬', oint: '∮',
  ldots: '…', cdots: '⋯', dots: '…', vdots: '⋮', ddots: '⋱', prime: '′', angle: '∠', triangle: '△',
  ell: 'ℓ', hbar: 'ℏ', aleph: 'ℵ', Re: 'ℜ', Im: 'ℑ', top: '⊤', bot: '⊥', therefore: '∴', because: '∵',
  langle: '⟨', rangle: '⟩', lfloor: '⌊', rfloor: '⌋', lceil: '⌈', rceil: '⌉', lbrace: '{', rbrace: '}',
  vert: '|', Vert: '‖', backslash: '\\', degree: '°', checkmark: '✓', square: '□', blacksquare: '■',
  quad: ' ', qquad: '  ',
};

/** Named functions, upright as TeX sets them, followed by a thin space. */
const FUNCTIONS = new Set([
  'sin', 'cos', 'tan', 'cot', 'sec', 'csc', 'arcsin', 'arccos', 'arctan', 'sinh', 'cosh', 'tanh',
  'log', 'ln', 'lg', 'exp', 'lim', 'liminf', 'limsup', 'max', 'min', 'sup', 'inf', 'arg', 'det', 'dim',
  'gcd', 'deg', 'ker', 'hom', 'Pr', 'mod', 'bmod',
]);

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
  'left', 'right', 'big', 'Big', 'bigg', 'Bigg', 'bigl', 'bigr', 'Bigl', 'Bigr', 'biggl', 'biggr', 'middle',
  'limits', 'nolimits', 'displaystyle', 'textstyle', 'scriptstyle', 'nonumber', 'notag', 'label', 'tag',
]);

const SPACES = { ',': ' ', ':': ' ', ';': ' ', '!': '', ' ': ' ', '>': ' ' };

const SPACED = ' ';

/**
 * Parse TeX into the tree above. Never throws: what cannot be read is text.
 */
export function parseTex(src) {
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
      if (name === 'frac' || name === 'dfrac' || name === 'tfrac' || name === 'cfrac') {
        const num = argument();
        const den = argument();
        return [{ t: 'frac', num, den }];
      }
      if (name === 'binom' || name === 'dbinom' || name === 'tbinom') {
        const top = argument();
        const bottom = argument();
        return [{ t: 'text', text: '(' }, { t: 'frac', num: top, den: bottom, bare: true }, { t: 'text', text: ')' }];
      }
      if (name === 'sqrt') {
        skipSpace();
        let index = null;
        if (s[i] === '[') {
          const close = s.indexOf(']', i);
          if (close > i) {
            index = parseTex(s.slice(i + 1, close));
            i = close + 1;
          }
        }
        return [{ t: 'sqrt', index, nodes: argument() }];
      }
      if (name === 'mathbb') {
        const raw = rawGroup();
        return [{ t: 'text', text: [...raw].map((c) => DOUBLE_STRUCK[c] ?? c).join('') }];
      }
      if (TEXTUAL.has(name)) {
        // Words in `\text` keep their spaces; maths in `\mathbf{x+1}` is still maths.
        if (/^(?:text|mbox|emph)/.test(name)) return [{ t: 'text', text: rawGroup() }];
        const nodes = argument();
        return name === 'operatorname' ? [...nodes, { t: 'text', text: ' ' }] : nodes;
      }
      if (name in ACCENTS) {
        const nodes = argument();
        const only = nodes.length === 1 && nodes[0].t === 'text' && [...nodes[0].text].length === 1;
        return only ? [{ t: 'text', text: nodes[0].text + ACCENTS[name] }] : nodes;
      }
      if (name === 'begin' || name === 'end') {
        const env = rawGroup();
        // `egin{array}{cc}`: the column spec is not content.
        if (/^(?:array|tabular)$/.test(env) && name === 'begin') rawGroup();
        if (env === 'cases') return name === 'begin' ? [{ t: 'text', text: '{ ' }] : null;
        const brackets = { pmatrix: '()', bmatrix: '[]', Bmatrix: '{}', vmatrix: '||', Vmatrix: '‖‖' }[env];
        if (brackets) return [{ t: 'text', text: name === 'begin' ? brackets[0] : brackets[1] }];
        return null;
      }
      if (IGNORED.has(name)) {
        // `\left.` and `\right.` are invisible delimiters.
        if ((name === 'left' || name === 'right') && s[i] === '.') i += 1;
        return null;
      }
      if (name in RELATIONS) return [{ t: 'text', text: `${SPACED}${RELATIONS[name]}${SPACED}`, op: true }];
      if (name in OPERATORS) return [{ t: 'text', text: `${SPACED}${OPERATORS[name]}${SPACED}`, op: true }];
      if (name in SYMBOLS) return [{ t: 'text', text: SYMBOLS[name] }];
      if (FUNCTIONS.has(name)) {
        if (name === 'bmod') return [{ t: 'text', text: ' mod ' }];
        // A thin space before its argument; none before a sub/superscript or a bracket.
        const next = /\S/.exec(s.slice(i))?.[0] ?? '';
        return [{ t: 'text', text: next && !'^_({['.includes(next) ? `${name} ` : name }];
      }
      if (name === 'not') {
        const next = argument();
        const text = next.map((n) => n.text ?? '').join('').trim();
        return [{ t: 'text', text: `${SPACED}${text}̸${SPACED}`, op: true }];
      }
      // Unknown: as written, its arguments with their braces, so the reader
      // sees what the model meant to say.
      let written = `\\${name}`;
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

  /** Atoms until `stop` or the end, with `^` and `_` attached to what came before. */
  function sequence(stop) {
    const out = [];
    while (i < s.length && s[i] !== stop) {
      const ch = s[i];
      if (ch === '^' || ch === '_') {
        i += 1;
        const kind = ch === '^' ? 'sup' : 'sub';
        const nodes = argument();
        // `x_i^2` and `\sum_{i=1}^{n}`: both on one thing, stacked rather than in a row.
        const prev = out.at(-1);
        if (prev && (prev.t === 'sup' || prev.t === 'sub') && prev.t !== kind) {
          out[out.length - 1] = { t: 'subsup', sub: prev.t === 'sub' ? prev.nodes : nodes, sup: prev.t === 'sup' ? prev.nodes : nodes };
          continue;
        }
        out.push({ t: kind, nodes });
        continue;
      }
      if (ch === '}') { i += 1; continue; }
      const nodes = atom();
      if (nodes) out.push(...nodes);
    }
    return tidy(out);
  }

  return sequence(null);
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
    if (node.t === 'text' && prev?.t === 'text' && !node.op && !prev.op) {
      prev.text += node.text;
      continue;
    }
    out.push({ ...node });
  }
  // Two spaces where operators meet, and none at the ends.
  for (let k = 0; k < out.length; k += 1) {
    const node = out[k];
    if (node.t !== 'text') continue;
    if (k === 0) node.text = node.text.replace(/^ +/, '');
    if (k === out.length - 1) node.text = node.text.replace(/ +$/, '');
    if (node.op && out[k + 1]?.op) node.text = node.text.replace(/ +$/, '');
    delete node.op;
    delete node.minus;
  }
  return out.filter((n) => n.t !== 'text' || n.text !== '');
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
    if (n.t === 'br') return '\n';
    return '';
  }).join('');
}
