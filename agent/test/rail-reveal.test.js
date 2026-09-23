import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * A dot in the commands column lands on a command you can read.
 *
 * It did not, and the reason is that almost every card is behind three folds
 * at once: a turn's commands live in a box that shuts when the turn ends, a
 * summarised batch is a fold inside that box, and a card replayed from the
 * record is folded too. So the dot scrolled you precisely to a line reading
 * "12 commands · all exit 0" and called that arriving — the thing the dot is
 * named after was not on screen at all.
 *
 * Run rather than read, because the rule is about the shape of the tree
 * around a node and a source assertion cannot tell whether either half of it
 * is reachable. `panel.js` cannot be imported, so it is lifted
 * ([D139](../../SUMMARIZE.md#d139)).
 */

const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');

function source(name) {
  const from = panelJs.indexOf(`function ${name}(`);
  assert.ok(from > 0, `${name} is not in panel.js under that name`);
  return panelJs.slice(from, panelJs.indexOf('\n}\n', from) + 2);
}

/** The three properties the walk touches, and a parent link it can climb. */
function node(tag, { open = false, kids = [] } = {}) {
  const el = { tagName: tag.toUpperCase(), open, parentElement: null, kids };
  for (const kid of kids) kid.parentElement = el;
  return el;
}

function lift(log) {
  return new Function('log', `${source('revealStop')} return revealStop;`)(log);
}

test('every fold between the log and the card is opened', () => {
  const card = node('details');
  const batch = node('details', { kids: [card] });
  const group = node('details', { kids: [batch] });
  const turn = node('div', { kids: [group] });
  const log = node('div', { kids: [turn] });

  lift(log)(card);

  assert.ok(card.open, 'the card itself');
  assert.ok(batch.open, 'the batch standing for several commands');
  assert.ok(group.open, 'the turn’s box, without which the card is open and invisible');
});

test('a fold already open is left where it is', () => {
  // Not a toggle. The dot means "show me this", and a walk that flipped each
  // fold would shut the very box it had just been asked to open.
  const card = node('details', { open: true });
  const group = node('details', { open: true, kids: [card] });
  const log = node('div', { kids: [group] });

  lift(log)(card);

  assert.ok(card.open && group.open);
});

test('the walk stops at the log', () => {
  // Above the transcript are the panel's own sections, which have folds of
  // their own. Scrolling to a command is no reason to open the Settings tab.
  const card = node('details');
  const log = node('div', { kids: [card] });
  const section = node('details', { kids: [log] });

  lift(log)(card);

  assert.ok(card.open);
  assert.equal(section.open, false, 'a fold outside the transcript is not this dot’s business');
});

test('a stop that is not a fold, inside turns that are not folds, is harmless', () => {
  // The other two columns: a prompt turn and an answer's bubble, neither of
  // which is a `details`. The same walk runs for them and finds nothing.
  const bubble = node('div');
  const turn = node('div', { kids: [bubble] });
  const log = node('div', { kids: [turn] });

  assert.equal(lift(log)(bubble), bubble, 'and it answers the node it was given');
});

test('a detached node does not walk off the end of the world', () => {
  // A card removed from the log between the paint and the click. The loop's
  // guard is the node being falsy, not the log being reached.
  const orphan = node('details');
  const log = node('div');

  lift(log)(orphan);

  assert.ok(orphan.open);
});

test('the dot opens before it scrolls', () => {
  /*
   * The order is load-bearing rather than tidy. `goToStop` measures the
   * destination to decide whether to centre it or land on its top, and a card
   * still folded when that measurement is taken measures the height of its
   * own summary line — so it would be centred, and then grow downwards off
   * the screen the moment it opened.
   */
  const click = panelJs.slice(panelJs.indexOf("dot.addEventListener('click'"));
  const body = click.slice(0, click.indexOf('\n    });'));

  assert.match(body, /const target = spec\.goTo\(node\);/);
  assert.ok(
    body.indexOf('revealStop(target)') < body.indexOf('goToStop(target)'),
    'revealed first, scrolled to second',
  );
});
