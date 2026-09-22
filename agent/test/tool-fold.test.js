import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * A tool card folds when its command ends.
 *
 * A turn that ran six commands used to put six screenfuls of build log between
 * you and the reply they were for. Folding fixes that **without throwing
 * anything away**, which is the whole distinction being drawn here: the
 * Summarise control further down really does replace the output with a
 * sentence, and that cannot be undone. This is one click and it is back.
 *
 * `panel.js` cannot be imported, so the pieces are lifted and run
 * ([D139](../../SUMMARIZE.md#d139)).
 */

const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
const panelCss = readFileSync(new URL('../../extension/sidepanel/panel.css', import.meta.url), 'utf8');

function lift(names) {
  const wanted = [].concat(names);
  const sources = wanted.map((name) => {
    const from = panelJs.indexOf(`function ${name}(`);
    assert.ok(from > 0, `${name} is not in panel.js under that name`);
    return panelJs.slice(from, panelJs.indexOf('\n}\n', from) + 2);
  });
  return new Function(`${sources.join('\n')}\nreturn { ${wanted.join(', ')} };`)();
}

/** Enough of a DOM for a summary, a status and an output pane. */
function fakeCard({ tagName = 'DETAILS', status = '', output = null } = {}) {
  const nodes = [];
  const make = (tag) => {
    const el = {
      tagName: tag.toUpperCase(),
      className: '',
      textContent: '',
      children: [],
      append(...kids) {
        this.children.push(...kids);
        nodes.push(...kids);
      },
      prepend(...kids) {
        this.children.unshift(...kids);
        nodes.push(...kids);
      },
      querySelector(sel) {
        const want = sel.replace(':scope > ', '').replace('.', '');
        return nodes.find((n) => n.className === want) ?? null;
      },
    };
    return el;
  };
  const card = make('div');
  card.tagName = tagName;
  card.querySelector = (sel) => {
    const want = sel.replace(':scope > ', '').replace('.', '');
    return nodes.find((n) => n.className === want) ?? null;
  };
  if (status) {
    const s = make('div');
    s.className = 'tool-status';
    s.textContent = status;
    card.append(s);
  }
  if (output !== null) {
    const o = make('pre');
    o.className = 'tool-out';
    o.textContent = output;
    card.append(o);
  }
  globalThis.document = { createElement: (tag) => make(tag) };
  return card;
}

const { refreshToolSummary, oneLine } = lift(['toolSummaryEl', 'oneLine', 'refreshToolSummary']);

test('the folded line says what ran, how it ended, and how much it said', () => {
  const card = fakeCard({ status: 'Exit 0', output: 'a\nb\nc\n' });
  refreshToolSummary(card, { command: 'npm test' });

  assert.equal(card.querySelector('.tool-sum-cmd').textContent, 'npm test');
  // The size is the part that stops a fold being a nuisance: it is how you
  // tell whether opening this costs you a glance or a scroll.
  assert.equal(card.querySelector('.tool-sum-meta').textContent, 'Exit 0 · 3 lines');
});

test('a trailing newline is not a line, and one line is not "1 lines"', () => {
  const card = fakeCard({ status: 'Exit 0', output: 'only\n' });
  refreshToolSummary(card, { command: 'whoami' });
  assert.equal(card.querySelector('.tool-sum-meta').textContent, 'Exit 0 · 1 line');

  // A command that printed nothing says so by saying nothing, rather than by
  // claiming one empty line.
  const quiet = fakeCard({ status: 'Exit 0', output: '' });
  refreshToolSummary(quiet, { command: 'true' });
  assert.equal(quiet.querySelector('.tool-sum-meta').textContent, 'Exit 0');
});

test('a command that is still running says so, and keeps counting', () => {
  const card = fakeCard({ status: 'Running…', output: 'one\ntwo\n' });
  refreshToolSummary(card, { command: './deploy.sh staging' });
  assert.equal(card.querySelector('.tool-sum-meta').textContent, 'Running… · 2 lines');

  // The same card a moment later. The line has to keep up, or it would say
  // "Running…" under a finished command, which is worse than no line.
  card.querySelector('.tool-out').textContent = 'one\ntwo\nthree\nfour\n';
  card.querySelector('.tool-status').textContent = 'Exit 1';
  refreshToolSummary(card);
  assert.equal(card.querySelector('.tool-sum-meta').textContent, 'Exit 1 · 4 lines');
  // And the command is not re-read from an argument that was not passed.
  assert.equal(card.querySelector('.tool-sum-cmd').textContent, './deploy.sh staging');
});

test('the summary is one line, whatever the command is', () => {
  // A folded card that wraps to four lines is not folded.
  assert.equal(oneLine('git log \\\n  --oneline \\\n  -20'), 'git log \\');
  assert.equal(oneLine('   spaced     out   '), 'spaced out');
  assert.equal(oneLine('\n\nsecond line is the first real one'), 'second line is the first real one');
  assert.equal(oneLine(''), '');
  assert.equal(oneLine(undefined), '');
});

test('a card that is not a details is left alone', () => {
  // `collapsedToolCard` draws a summarised run as a plain block — it has no
  // output left to fold, and prepending a summary to it would be nonsense.
  const plain = fakeCard({ tagName: 'DIV', status: 'Exit 0', output: 'x\n' });
  refreshToolSummary(plain, { command: 'ls' });
  assert.equal(plain.querySelector('.tool-sum'), null);
});

test('the card opens while it runs and folds itself when it ends', () => {
  // Open while running, because a command you are watching is one you chose to
  // watch — folding it out from under you mid-stream takes away the thing you
  // were looking at.
  const approval = panelJs.slice(panelJs.indexOf('function approvalCard('));
  const body = approval.slice(0, approval.indexOf('\n}\n'));
  assert.match(body, /document\.createElement\('details'\)/, 'the live card is foldable at all');
  assert.match(body, /card\.open = true;/);

  // And folds at the moment it exits, which is where a live pane becomes a
  // record.
  const finished = panelJs.slice(panelJs.indexOf("case 'tool_finished': {"));
  assert.match(finished.slice(0, finished.indexOf("case 'done'")), /card\.open = false;/);

  // A reopened conversation is almost all finished runs, and they come back
  // folded — open only for one that is somehow still going.
  const replay = panelJs.slice(panelJs.indexOf('function replayToolCard('));
  assert.match(replay.slice(0, replay.indexOf('\n}\n')), /card\.open = !run\.status;/);
});

test('folding keeps the output; Summarise is the one that does not', () => {
  // The distinction the whole change rests on, and the reason the control was
  // renamed: two things called "collapse", one reversible and one not, is a
  // mistake waiting for somebody in a hurry.
  assert.match(panelJs, /button\.textContent = 'Summarise';/);
  assert.doesNotMatch(panelJs, /button\.textContent = 'Collapse';/);
  assert.match(panelJs, /the output is not kept/, 'and the label says so out loud');

  // Nothing about folding touches what is stored.
  const finished = panelJs.slice(panelJs.indexOf("case 'tool_finished': {"));
  const bodyOf = finished.slice(0, finished.indexOf("case 'done'"));
  assert.doesNotMatch(bodyOf, /run\.output = ''/);
});

test('the folded line is laid out to stay one line', () => {
  const rule = panelCss.match(/\.tool-sum-cmd \{[^}]*\}/s)?.[0] ?? '';
  assert.match(rule, /white-space: nowrap/);
  assert.match(rule, /text-overflow: ellipsis/);
  // The marker is the only thing that says this card opens.
  assert.match(panelCss, /\.tool-sum \{[^}]*cursor: pointer/s);
});
