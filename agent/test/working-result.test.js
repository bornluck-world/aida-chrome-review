import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * D572: the status line under a running turn ("● Running … · 12s · this turn
 * 1m 2s") is a fold, and its body is the latest run's result: the newest
 * command's output, three lines tall, following the end unless you scroll up
 * in it, and how it ended. Every command keeps its own card in the box above.
 *
 * D576: open while a command or call runs, folded when none does; opened, it
 * shows the end; a bar down its left.
 */

const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
const slice = (name) => {
  const at = panelJs.indexOf(`\nfunction ${name}(`);
  assert.ok(at >= 0, `${name} is in panel.js`);
  return panelJs.slice(at, panelJs.indexOf('\n}\n', at) + 3);
};
const constLine = (name) => panelJs.match(new RegExp(`^const ${name} = .*$`, 'm'))[0];

function node(tag) {
  const n = {
    tag,
    className: '',
    textContent: '',
    open: false,
    dataset: {},
    attrs: {},
    children: [],
    parentElement: null,
    handlers: {},
    scrollTop: 0,
    scrollHeight: 300,
    clientHeight: 60,
    classList: {
      add(c) { if (!n.className.split(' ').includes(c)) n.className = [n.className, c].filter(Boolean).join(' '); },
      remove(c) { n.className = n.className.split(' ').filter((x) => x && x !== c).join(' '); },
      contains(c) { return n.className.split(' ').includes(c); },
    },
    setAttribute(k, v) { n.attrs[k] = v; },
    addEventListener(k, fn) { n.handlers[k] = fn; },
    append(...kids) {
      for (const k of kids) {
        if (k.parentElement) k.remove();
        k.parentElement = n;
        n.children.push(k);
      }
    },
    remove() {
      if (n.parentElement) n.parentElement.children = n.parentElement.children.filter((c) => c !== n);
      n.parentElement = null;
    },
    get lastElementChild() { return n.children.at(-1) ?? null; },
  };
  return n;
}

function lift() {
  const log = node('main');
  const ansi = [];
  const scope = {
    document: { createElement: node },
    log,
    ESC: String.fromCharCode(27),
    renderAnsi: (el, raw) => { ansi.push(raw); el.textContent = `ansi:${raw}`; },
    oneLine: (t) => String(t).replace(/\s+/g, ' ').trim(),
    setInterval: () => 1,
    clearInterval: () => {},
  };
  const code = [slice('duration'), slice('elapsed'), constLine('WORKING_TICK_MS'), constLine('WORKING_TAIL'),
    slice('atScrollEnd'), slice('workingRow')].join('\n');
  const workingRow = new Function('scope', `with (scope) { ${code}\nreturn workingRow; }`)(scope);
  const working = workingRow({ owns: () => true, onScreen: () => true });
  const row = log.lastElementChild;
  const [line, result] = row.children;
  const [out, exit] = result.children;
  return { working, row, line, out, exit, ansi, log };
}

test('the line is a fold, folded while no command runs, its result under it', () => {
  const t = lift();
  assert.equal(t.row.tag, 'details');
  assert.equal(t.row.open, false, 'folded: nothing runs yet');
  assert.equal(t.line.tag, 'summary');
  assert.deepEqual(t.line.children.map((c) => c.className), ['turn-working-dot', 'turn-working-text', 'turn-working-clock']);
  assert.equal(t.out.textContent, 'No command yet in this turn.');
  assert.equal(t.out.classList.contains('is-empty'), true);
  // No fold is kept from one turn to the next any more.
  assert.doesNotMatch(panelJs, /aida\.workingOpen|workingOpenPref/);
});

test('a command starting opens it, its end folds it with the result kept; the next opens it again', () => {
  const t = lift();
  t.working.result.start('job-1');
  assert.equal(t.row.open, true, 'runs: open');
  t.working.result.output('job-1', 'built\n');
  t.working.result.end('job-1', 'Exit 0', 'ok');
  assert.equal(t.row.open, false, 'ended: folded');
  assert.deepEqual([t.out.textContent, t.exit.textContent], ['built\n', 'Exit 0'], 'still in it');
  t.working.result.start('job-2');
  assert.equal(t.row.open, true);
  // An older one ending does not fold the newer one's.
  t.working.result.end('job-1', 'Exit 1', 'bad');
  assert.equal(t.row.open, true);
});

test('your fold lasts while that command runs; its output does not open it, the next command does', () => {
  const t = lift();
  t.working.result.start('job-1');
  t.row.open = false;
  t.row.handlers.toggle();
  t.working.result.output('job-1', 'more\n');
  t.working.result.say('job-1', 'and more');
  assert.equal(t.row.open, false, 'folded, as you left it');
  t.working.result.start('job-2');
  assert.equal(t.row.open, true);
});

test('opened, by the turn or by you, it shows the end, though you had scrolled up', () => {
  const t = lift();
  t.working.result.start('job-1');
  t.working.result.output('job-1', 'a\n');
  t.out.scrollTop = 10;
  t.out.handlers.scroll();
  t.row.open = false;
  t.row.handlers.toggle();
  t.out.scrollHeight = 900;
  t.working.result.output('job-1', 'a\nb\n');
  assert.equal(t.out.scrollTop, 10, 'folded and scrolled up: left alone');
  t.row.open = true;
  t.row.handlers.toggle();
  assert.equal(t.out.scrollTop, 900, 'opened: at the end');
  // Folding scrolls nothing.
  t.out.scrollTop = 5;
  t.row.open = false;
  t.row.handlers.toggle();
  assert.equal(t.out.scrollTop, 5);
});

test('a bar down the left of the result, not a box', () => {
  const css = readFileSync(new URL('../../extension/sidepanel/panel.css', import.meta.url), 'utf8');
  const at = css.indexOf('\n.turn-working-out {');
  const rule = css.slice(at, css.indexOf('}', at));
  assert.match(rule, /border-left: 2px solid var\(--line\);/);
  assert.match(rule, /padding-left: 8px;/);
  assert.doesNotMatch(rule, /\bborder:/, 'only the left');
});

test('the newest command\'s output, its end, following the end; an older one\'s is ignored', () => {
  const t = lift();
  t.working.result.start('job-1');
  assert.equal(t.out.textContent, '');
  assert.equal(t.out.classList.contains('is-empty'), false);
  t.working.result.output('job-1', 'line 1\nline 2\n');
  assert.equal(t.out.textContent, 'line 1\nline 2\n');
  assert.equal(t.out.scrollTop, t.out.scrollHeight, 'at the end');
  // Long: only its end.
  t.working.result.output('job-1', `${'x'.repeat(5_000)}END`);
  assert.equal(t.out.textContent.length, 4_000);
  assert.ok(t.out.textContent.endsWith('END'));
  // Coloured as the card is.
  t.working.result.output('job-1', '\u001b[31mred\u001b[0m');
  assert.match(t.out.textContent, /^ansi:/);
  // A newer command takes the line; the older one's output no longer shows.
  t.working.result.start('job-2');
  t.working.result.output('job-1', 'old');
  assert.equal(t.out.textContent, '');
  t.working.result.output('job-2', 'new');
  assert.equal(t.out.textContent, 'new');
});

test('scrolled up in it, new output leaves you there; back at the end, it follows again', () => {
  const t = lift();
  t.working.result.start('job-1');
  t.working.result.output('job-1', 'a\n');
  t.out.scrollTop = 10;
  t.out.handlers.scroll();
  t.out.scrollHeight = 400;
  t.working.result.output('job-1', 'a\nb\n');
  assert.equal(t.out.scrollTop, 10, 'where you were reading');
  t.out.scrollTop = t.out.scrollHeight - t.out.clientHeight;
  t.out.handlers.scroll();
  t.out.scrollHeight = 500;
  t.working.result.output('job-1', 'a\nb\nc\n');
  assert.equal(t.out.scrollTop, 500, 'following');
  // A new command follows from the start.
  t.out.scrollTop = 0;
  t.out.handlers.scroll();
  t.working.result.start('job-2');
  t.working.result.output('job-2', 'x');
  assert.equal(t.out.scrollTop, t.out.scrollHeight);
});

test('how it ended, at the right, kept until the next one starts; an older one\'s end is not this one\'s', () => {
  const t = lift();
  t.working.result.start('job-1');
  t.working.result.output('job-1', 'done\n');
  t.working.result.end('job-1', 'Exit 0', 'ok');
  assert.deepEqual([t.exit.textContent, t.exit.dataset.kind], ['Exit 0', 'ok']);
  assert.equal(t.out.textContent, 'done\n', 'its result stays');
  t.working.result.start('job-2');
  assert.deepEqual([t.exit.textContent, t.exit.dataset.kind], ['', '']);
  t.working.result.end('job-1', 'Exit 1', 'bad');
  assert.equal(t.exit.textContent, '');
});

test('an agent call\'s progress, one line each, "Writing" counted up in place', () => {
  const t = lift();
  t.working.result.start('a-1');
  t.working.result.say('a-1', 'Asking #a1…');
  t.working.result.say('a-1', 'Working in “Research”');
  t.working.result.say('a-1', 'Writing · 120 characters');
  t.working.result.say('a-1', 'Writing · 1,240 characters');
  t.working.result.say('a-1', 'Running curl -s x');
  t.working.result.say('a-2', 'not this call');
  assert.equal(t.out.textContent, 'Asking #a1…\nWorking in “Research”\nWriting · 1,240 characters\nRunning curl -s x');
});

test('a command waiting for your approval says so, and opens the line', () => {
  const t = lift();
  assert.equal(t.row.open, false);
  t.working.result.waiting('job-9', 'rm -rf  build');
  assert.equal(t.out.textContent, 'Waiting for your approval: rm -rf build');
  assert.equal(t.row.open, true);
  // Waiting again for the one already shown opens it again too.
  t.row.open = false;
  t.working.result.waiting('job-9', 'rm -rf build');
  assert.equal(t.row.open, true);
  // Then it runs: its output takes the line.
  t.working.result.output('job-9', 'removed\n');
  assert.equal(t.out.textContent, 'removed\n');
});

test('the turn ending takes the line away', () => {
  const t = lift();
  t.working.stop();
  assert.equal(t.log.children.length, 0);
});

test('the turn feeds it: each command as it starts, its output, its end, an approval, a denial, an agent call, a turn picked up mid-run', () => {
  const fn = (from) => {
    const at = panelJs.indexOf(from);
    assert.ok(at > 0, from);
    return panelJs.slice(at, panelJs.indexOf('break;', at));
  };
  assert.match(fn("case 'approval_required'"), /working\.result\.waiting\(event\.jobId, event\.command\);/);
  assert.match(fn("case 'tool_denied'"), /working\.result\.end\(event\.jobId, why, 'bad'\);/);
  const started = panelJs.slice(panelJs.indexOf("case 'tool_started'"), panelJs.indexOf("case 'tool_output'"));
  assert.match(started, /working\.result\.start\(event\.jobId\);\n\s+working\.result\.say\(event\.jobId, `Asking \$\{event\.agent\.name\}…`\);/);
  assert.match(started, /if \(working\.result\.latest !== event\.jobId\) working\.result\.start\(event\.jobId\);/);
  assert.match(fn("case 'tool_output'"), /working\.result\.output\(event\.jobId, raw\);/);
  const finished = panelJs.slice(panelJs.indexOf("case 'tool_finished'"), panelJs.indexOf("working.set('Waiting for the model');\n        /*", panelJs.indexOf("case 'tool_finished'")));
  assert.match(finished, /working\.result\.end\(event\.jobId, status, ok \? 'ok' : 'bad'\);/);
  assert.match(finished, /working\.result\.end\(event\.jobId, status, tone\);/);
  assert.match(panelJs.slice(panelJs.indexOf("case 'agent_progress'")), /^\s+working\.result\.say\(event\.callId, asked\?\.querySelector\('\.agent-line'\)\?\.textContent \?\? ''\);\n\s+follow\(\);\n\s+break;/m);
  assert.match(panelJs, /if \(running\?\.jobId\) \{\n\s+working\.result\.start\(running\.jobId\);/);
});
