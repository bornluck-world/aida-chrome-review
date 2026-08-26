import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

/**
 * `reasoningFor` run against a tree, rather than read as text.
 *
 * It answers "whose working is this" from the shape of the DOM around a card,
 * and the two shapes it has to tell apart are laid out quite differently: while
 * a turn runs, each round is its own turn with its cards *after* it; on a
 * reread the whole reply is one turn with every card *inside* it and a single
 * merged block above them all. A source assertion cannot tell whether either
 * branch is reachable, and one of them was wrong on the first attempt in a way
 * only running it would show - see the ancestor rule below.
 *
 * A model that reasons *and* calls a tool in the same round is provider
 * behaviour rather than something a test can arrange, and the one to hand does
 * not, so this is where the branches are actually exercised.
 */

const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');

/**
 * The smallest tree the function touches: classes, children, and text.
 *
 * Hand-rolled because the project has no DOM library and this needs four
 * methods, one selector combinator, and the ancestor rule below - which is less
 * code than a dependency and, unlike a dependency, cannot quietly disagree with
 * the browser on the one rule that matters here.
 */
function node(spec) {
  const [head, ...rest] = spec.split(' ');
  const el = {
    tag: head.startsWith('.') ? 'div' : head,
    cls: (head.startsWith('.') ? head : rest.join(' ')).split('.').filter(Boolean),
    kids: [],
    parent: null,
    ownText: '',
  };
  el.classList = { contains: (c) => el.cls.includes(c) };
  return el;
}

function tree(spec, children = [], text = '') {
  const el = node(spec);
  el.ownText = text;
  for (const kid of children) { kid.parent = el; el.kids.push(kid); }
  return el;
}

const matchesOne = (el, token) => (token.startsWith('.')
  ? token.slice(1).split('.').every((c) => el.cls.includes(c))
  : el.tag === token);

/**
 * `.a`, `.a, .b`, and `.a b` - the three shapes the function uses.
 *
 * The descendant combinator walks **past the scope element**, which is the DOM
 * rule and the reason this test exists: `block.querySelector('.thinking div')`
 * called on the block itself still matches the block's own body, because the
 * scope counts as an ancestor. That put the merged block on the first card of a
 * reread and on no other - the worst of both answers, and invisible to any
 * assertion that only read the source.
 */
function matchSelector(el, selector) {
  return selector.split(',').map((s) => s.trim()).some((part) => {
    const steps = part.split(/\s+/);
    let cur = el;
    if (!matchesOne(cur, steps.at(-1))) return false;
    for (let i = steps.length - 2; i >= 0; i -= 1) {
      let up = cur.parent;
      while (up && !matchesOne(up, steps[i])) up = up.parent;
      if (!up) return false;
      cur = up;
    }
    return true;
  });
}

const descendants = (el) => el.kids.flatMap((k) => [k, ...descendants(k)]);

function wire(el) {
  el.matches = (s) => matchSelector(el, s);
  el.querySelector = (s) => descendants(el).find((d) => matchSelector(d, s)) ?? null;
  el.querySelectorAll = (s) => descendants(el).filter((d) => matchSelector(d, s));
  el.closest = (s) => {
    for (let n = el; n; n = n.parent) if (matchSelector(n, s)) return n;
    return null;
  };
  Object.defineProperty(el, 'previousElementSibling', {
    configurable: true,
    get() {
      const kin = el.parent?.kids ?? [];
      return kin[kin.indexOf(el) - 1] ?? null;
    },
  });
  Object.defineProperty(el, 'textContent', {
    configurable: true,
    get() { return el.ownText + descendants(el).map((d) => d.ownText).join(''); },
  });
  for (const kid of el.kids) wire(kid);
  return el;
}

/** A reasoning block, the way `thinkingBlock` builds one. */
const thinking = (text) => tree('.thinking', [tree('summary'), tree('div', [], text)]);
/** A command card, the way `approvalCard` builds one. */
const card = (command) => tree('.tool', [tree('pre .tool-cmd', [], command)]);

const source = panelJs.match(/function reasoningFor\(card\) \{[\s\S]*?\n\}/)?.[0];

function reasoningFor(target) {
  const ctx = { target, result: null };
  runInNewContext(`{ ${source}\nresult = reasoningFor(target); }`, ctx);
  return ctx.result;
}

test('reasoningFor is liftable', () => {
  assert.ok(source, 'the function was found in panel.js');
});

test('a running turn gives each command the round that produced it', () => {
  // One turn per round with the cards between them, which is what the live
  // stream builds: think, run, think, run.
  const first = card('Get-Date');
  const second = card('node --version');
  wire(tree('.log', [
    tree('.turn.user', [], 'do two things'),
    tree('.turn.assistant', [thinking('I need the date, so Get-Date.')]),
    first,
    tree('.turn.assistant', [thinking('Now the runtime version.')]),
    second,
  ]));

  assert.equal(reasoningFor(first), 'I need the date, so Get-Date.');
  assert.equal(reasoningFor(second), 'Now the runtime version.');
});

test('a round that reasoned nothing does not borrow the round before it', () => {
  const first = card('Get-Date');
  const second = card('node --version');
  wire(tree('.log', [
    tree('.turn.user', [], 'do two things'),
    tree('.turn.assistant', [thinking('I need the date, so Get-Date.')]),
    first,
    tree('.turn.assistant', []),
    second,
  ]));

  assert.equal(reasoningFor(first), 'I need the date, so Get-Date.');
  // The walk stops at the card above it. Otherwise the second dot would be
  // labelled with the reason for the first command.
  assert.equal(reasoningFor(second), null);
});

test('a command in a fresh exchange does not reach back into the last one', () => {
  const later = card('Get-ChildItem');
  wire(tree('.log', [
    tree('.turn.user', [], 'first question'),
    tree('.turn.assistant', [thinking('working on the first question')]),
    tree('.turn.user', [], 'second question'),
    tree('.turn.assistant', []),
    later,
  ]));

  assert.equal(reasoningFor(later), null, 'the question is a wall');
});

test('a reread hands a merged block to nobody when the turn ran several commands', () => {
  // The record keeps one `thinking` string per message, so `renderMessage`
  // draws one block above every card. Handing it to each dot in turn would put
  // the same paragraph on all of them, and a column of identical labels cannot
  // say which command is which - strictly worse than the commands it replaced.
  const first = card('cdp.mjs active');
  const second = card('cdp.mjs eval');
  wire(tree('.log', [
    tree('.turn.user', [], 'search for something'),
    tree('.turn.assistant', [
      thinking('**Searching** everything this turn reasoned, merged into one.'),
      first,
      second,
      tree('.bubble', [], 'here is what I found'),
    ]),
  ]));

  // Both, and the first especially: the scope-counts-as-ancestor rule gave the
  // first card the merged block while every other card fell back, which reads
  // as a bug in the rail rather than a limit of the record.
  assert.equal(reasoningFor(first), null);
  assert.equal(reasoningFor(second), null);
});

test('a reread does use the block when the turn ran exactly one command', () => {
  // One command in the turn makes the turn's working that command's working.
  const only = card('cdp.mjs active');
  wire(tree('.log', [
    tree('.turn.user', [], 'look something up'),
    tree('.turn.assistant', [
      thinking('I should look at the active tab first.'),
      only,
      tree('.bubble', [], 'here it is'),
    ]),
  ]));

  assert.equal(reasoningFor(only), 'I should look at the active tab first.');
});
