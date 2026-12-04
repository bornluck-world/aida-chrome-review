import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * D572: the status line under a running turn ("● Running … · 12s · this turn
 * 1m 2s") is a fold, open unless you fold it, and its body is the latest run's
 * result: the newest command's output, three lines tall, following the end
 * unless you scroll up in it, and how it ended. Every command keeps its own
 * card in the box above.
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

function lift({ pref = null } = {}) {
  const store = new Map(pref === null ? [] : [['aida.workingOpen', pref]]);
  const log = node('main');
  const ansi = [];
  const scope = {
    document: { createElement: node },
    localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) },
    log,
    ESC: String.fromCharCode(27),
    renderAnsi: (el, raw) => { ansi.push(raw); el.textContent = `ansi:${raw}`; },
    oneLine: (t) => String(t).replace(/\s+/g, ' ').trim(),
    setInterval: () => 1,
    clearInterval: () => {},
  };
  const code = [slice('duration'), slice('elapsed'), constLine('WORKING_TICK_MS'), constLine('WORKING_OPEN_KEY'), constLine('WORKING_TAIL'),
    slice('workingOpenPref'), slice('atScrollEnd'), slice('workingRow')].join('\n');
  const workingRow = new Function('scope', `with (scope) { ${code}\nreturn workingRow; }`)(scope);
  const working = workingRow({ owns: () => true, onScreen: () => true });
  const row = log.lastElementChild;
  const [line, result] = row.children;
  const [out, exit] = result.children;
  return { working, row, line, out, exit, store, ansi, log };
}

test('the line is a fold: open unless you folded it, your choice kept, and its result under it', () => {
  const t = lift();
  assert.equal(t.row.tag, 'details');
  assert.equal(t.row.open, true, 'open by default');
  assert.equal(t.line.tag, 'summary');
  assert.deepEqual(t.line.children.map((c) => c.className), ['turn-working-dot', 'turn-working-text', 'turn-working-clock']);
  assert.equal(t.out.textContent, 'No command yet in this turn.');
  assert.equal(t.out.classList.contains('is-empty'), true);
  // Folded by you: kept for the next turn.
  t.row.open = false;
  t.row.handlers.toggle();
  assert.equal(t.store.get('aida.workingOpen'), '0');
  assert.equal(lift({ pref: '0' }).row.open, false, 'the next one starts folded');
  assert.equal(lift({ pref: '1' }).row.open, true);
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

test('a command waiting for your approval says so, and opens a folded line without taking your fold', () => {
  const t = lift({ pref: '0' });
  assert.equal(t.row.open, false);
  t.working.result.waiting('job-9', 'rm -rf  build');
  assert.equal(t.out.textContent, 'Waiting for your approval: rm -rf build');
  assert.equal(t.row.open, true);
  t.row.handlers.toggle();
  assert.equal(t.store.get('aida.workingOpen'), '0', 'still folded for the next turn');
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
