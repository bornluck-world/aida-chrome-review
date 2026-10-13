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
  // Not in a turn's box; the box has its own test below.
  card.closest = () => null;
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

const { refreshToolSummary, oneLine, refreshGroupSummary } = lift([
  'toolSummaryEl', 'oneLine', 'refreshToolSummary', 'refreshGroupSummary',
]);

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

/** A turn's box: a summary line and a body of cards, as `toolGroup` makes it. */
function fakeGroup(cards) {
  const cls = (names) => ({ contains: (n) => names.split(' ').includes(n) });
  const card = ({ command, status = null, kind = '', collapsed = 0, more = 0 }) => {
    if (more) return { classList: cls('show-runs'), dataset: { count: String(more) } };
    return {
      classList: cls(collapsed ? 'tool tool-collapsed' : 'tool'),
      dataset: collapsed ? { count: String(collapsed) } : {},
      querySelector(sel) {
        if (sel === '.tool-status') return status === null ? null : { textContent: status, dataset: { kind } };
        if (sel === '.tool-cmd') return { textContent: command ?? '' };
        return null;
      },
    };
  };
  const sum = { textContent: '', title: '' };
  const body = { children: cards.map(card) };
  const group = {
    classList: cls('tool-group'),
    querySelector: (sel) => (sel.includes('sum') ? sum : body),
  };
  refreshGroupSummary(group);
  return sum.textContent;
}

test('the box says how many commands and how they went', () => {
  assert.equal(fakeGroup([
    { command: 'ls', status: 'Exit 0', kind: 'ok' },
    { command: 'npm test', status: 'Exit 0', kind: 'ok' },
  ]), '2 commands · all exit 0');
  // One failure among many is the reason to open it.
  assert.equal(fakeGroup([
    { command: 'ls', status: 'Exit 0', kind: 'ok' },
    { command: 'exit 3', status: 'Exit 3', kind: 'bad' },
    { command: 'rm x', status: 'Denied.', kind: 'bad' },
  ]), '3 commands · 2 failed');
  // A command still going is what the turn is waiting on, and is named.
  assert.equal(fakeGroup([
    { command: 'exit 3', status: 'Exit 3', kind: 'bad' },
    { command: 'npm run build\n--watch', status: 'Running…' },
  ]), '2 commands · running: npm run build');
  // Awaiting approval has no status yet, and is waited on all the same.
  assert.equal(fakeGroup([{ command: 'git push' }]), '1 command · running: git push');
  // A summarised batch counts as what it covers, "show earlier" as what it holds back.
  assert.equal(fakeGroup([
    { collapsed: 4 },
    { more: 10 },
    { command: 'ls', status: 'Exit 0', kind: 'ok' },
  ]), '15 commands · all exit 0');
});

test('the box opens while the turn runs and shuts when it ends', () => {
  const group = panelJs.slice(panelJs.indexOf('function toolGroup('));
  const body = group.slice(0, group.indexOf('\n}\n'));
  assert.match(body, /createElement\('details'\)/, 'a fold of its own');
  assert.match(body, /group\.open = open;/, 'opened only when it is made');
  assert.match(panelJs, /addToGroup\(first\.wrap, card, \{ open: true \}\)/, 'live: open');
  assert.match(panelJs, /open: snap\.state === 'running' \|\| snap\.state === 'paused'/, 'picked up: open only if still going');
  const finish = panelJs.slice(panelJs.indexOf('  const finish = () => {'));
  assert.match(finish.slice(0, finish.indexOf('\n  };\n')), /\.tool-group'\)\?\.removeAttribute\('open'\)/, 'shut at the end');
});

test('picking up a finished turn keeps the runs the record already has', () => {
  // The snapshot has no output and no tone; writing its runs over the record
  // saved `exit 3` as a bare "exit" and every output as nothing.
  const snap = panelJs.slice(panelJs.indexOf("case 'snapshot': {"));
  const body = snap.slice(0, snap.indexOf("case 'text': {"));
  assert.match(body, /\.find\(\(r\) => r\.jobId === run\.jobId\)/);
  assert.match(body, /kept \? \{ \.\.\.kept \}/);
  // A real exit status otherwise, or "running in the background" (D312).
  assert.match(body, /run\.state === 'finished'\s*\?\s*runEnding\(run\)/, 'a real exit status otherwise');
  assert.doesNotMatch(body, /status: run\.state === 'finished' \? 'exit'/, 'the bare "exit" is gone');
});

test('the box\'s Summarise sits at the bottom when open and on its line when shut', () => {
  const { placeGroupSummarize } = lift(['placeGroupSummarize']);
  // Two homes and a control, with just enough DOM to move a node between them.
  const home = (name) => ({
    name,
    kids: [],
    get lastElementChild() { return this.kids.at(-1) ?? null; },
    append(node) {
      node.parentElement?.kids.splice(node.parentElement.kids.indexOf(node), 1);
      this.kids.push(node);
      node.parentElement = this;
    },
  });
  const sum = home('sum');
  const body = home('body');
  body.append({ card: 1 });
  const control = { control: true };
  body.append(control);
  const group = {
    open: true,
    querySelector(sel) {
      if (sel.includes('.tool-summarize')) return control;
      return sel.includes('tool-group-sum') ? sum : body;
    },
  };
  placeGroupSummarize(group);
  assert.equal(body.lastElementChild, control, 'open: under the commands');
  group.open = false;
  placeGroupSummarize(group);
  assert.equal(control.parentElement, sum, 'shut: on the line, the only thing a shut box shows');
  assert.equal(body.kids.length, 1);
  group.open = true;
  placeGroupSummarize(group);
  assert.equal(body.lastElementChild, control);

  // It moves on every fold, and a card added later still goes above it.
  const make = panelJs.slice(panelJs.indexOf('function toolGroup('));
  assert.match(make.slice(0, make.indexOf('\n}\n')), /addEventListener\('toggle', \(\) => placeGroupSummarize\(group\)\)/);
  const add = panelJs.slice(panelJs.indexOf('function addToGroup('));
  assert.match(add.slice(0, add.indexOf('\n}\n')), /insertBefore\(node, body\.querySelector\(':scope > \.tool-summarize'\)\)/);
  // The old name is gone, per-card control included.
  assert.doesNotMatch(panelJs, /tool-collapse['\s,]/);
  assert.doesNotMatch(panelCss, /\.tool-collapse[\s{]/);
  assert.match(panelCss, /\.tool-group-sum > \.tool-summarize \{ flex: none; \}/);
});
