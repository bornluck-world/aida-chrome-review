import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * The panel's side of D394: a scheduled ping's or command's line is drawn
 * muted and said to be kept from the model; its result has Reply, which puts
 * it at the top of the draft; it is not counted, not compacted, and a ping's
 * usage is not the conversation's. Lifted and run (D139) over a small DOM.
 */

const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
const panelCss = readFileSync(new URL('../../extension/sidepanel/panel.css', import.meta.url), 'utf8');
const source = (name) => {
  let at = panelJs.indexOf(`\nfunction ${name}(`);
  if (at < 0) at = panelJs.indexOf(`\nasync function ${name}(`);
  assert.ok(at >= 0, `${name} is in panel.js`);
  return panelJs.slice(at + 1, panelJs.indexOf('\n}\n', at) + 2);
};

class Node {
  constructor(tag) {
    Object.assign(this, { tag, className: '', type: '', own: '', children: [], attrs: {}, handlers: {} });
  }
  get textContent() { return this.own + this.children.map((c) => c.textContent).join(''); }
  set textContent(v) { this.children = []; this.own = String(v); }
  get classList() {
    return { add: (c) => { if (!this.className.split(' ').includes(c)) this.className = `${this.className} ${c}`.trim(); } };
  }
  append(...kids) { this.children.push(...kids); }
  setAttribute(k, v) { this.attrs[k] = v; }
  addEventListener(type, fn) { this.handlers[type] = fn; }
  querySelector(sel) {
    if (sel === ':scope > .aside-note') return this.children.find((c) => c.className === 'aside-note') ?? null;
    throw new Error(`no stand-in for ${sel}`);
  }
  find(fn) {
    for (const c of this.children) {
      if (fn(c)) return c;
      const deeper = c.find(fn);
      if (deeper) return deeper;
    }
    return null;
  }
}

function lift(draft = '') {
  const input = { value: draft, focused: false, events: [], dispatchEvent(e) { this.events.push(e.type); }, focus() { this.focused = true; } };
  const scope = {
    document: { createElement: (tag) => new Node(tag) },
    input,
    Event: class { constructor(type) { this.type = type; } },
  };
  const code = [
    ...['chatCount', 'asideQuestion', 'fenceFor', 'asideReplyText', 'markAside', 'describeControl'].map(source),
    'return { chatCount, asideQuestion, fenceFor, asideReplyText, markAside };',
  ].join('\n');
  return { ...new Function(...Object.keys(scope), code)(...Object.values(scope)), input };
}

const ping = { id: 'm-1', role: 'user', content: 'are you up?\nsecond line', scheduled: 't-a-1', aside: 'ping' };
const pong = { id: 'm-2', role: 'assistant', content: 'yes\nall good', aside: 'ping' };
const ran = (over = {}) => ({ id: 'm-3', role: 'user', content: '', scheduled: 't-a-2', aside: 'command', tools: [{ command: 'df -h', status: 'Exit 0', output: 'disk ok\n\n', ...over }] });

test('Reply text: a ping\'s reply quoted under its question; a command with how it ended and what it printed', () => {
  const h = lift();
  assert.equal(h.asideQuestion([ping, pong], 1), ping.content);
  assert.equal(h.asideQuestion([{ role: 'user', content: 'typed' }, pong], 1), null, 'only an aside ping question');
  assert.equal(h.asideReplyText(pong, ping.content), 'Scheduled ping "are you up?" replied:\n> yes\n> all good');
  assert.equal(h.asideReplyText(pong, null), 'Scheduled ping "ping" replied:\n> yes\n> all good');
  assert.equal(h.asideReplyText(ping), null, 'the question has nothing to reply to');
  assert.equal(h.asideReplyText(ran()), 'Scheduled command `df -h` (Exit 0) printed:\n```\ndisk ok\n```');
  assert.equal(h.asideReplyText(ran({ status: undefined })), 'Scheduled command `df -h` (still running) printed:\n```\ndisk ok\n```');
  assert.equal(h.asideReplyText(ran({ output: 'a ```` b' })).split('\n')[1], '`````', 'a fence longer than any in the output');
  assert.equal(h.asideReplyText({ ...ran(), tools: [] }), null);
  assert.equal(h.asideReplyText({ role: 'assistant', content: 'x' }), null, 'a chat line is not aside');
});

test('a result line is muted, says it is kept from the model, and Reply puts it at the top of the draft', () => {
  const h = lift('my own words');
  const wrap = new Node('div');
  h.markAside({ wrap }, () => ({ m: pong, question: ping.content }));
  h.markAside({ wrap }, () => ({ m: pong, question: ping.content }));
  assert.ok(wrap.className.includes('is-aside'));
  const notes = wrap.children.filter((c) => c.className === 'aside-note');
  assert.equal(notes.length, 1, 'once however often drawn');
  assert.match(notes[0].textContent, /^Not sent to the model/);
  const reply = wrap.find((n) => n.className === 'linky aside-reply');
  assert.equal(reply.textContent, 'Reply');
  assert.match(reply.attrs['aria-label'], /so the model reads it when you send/);
  reply.handlers.click();
  assert.equal(h.input.value, 'Scheduled ping "are you up?" replied:\n> yes\n> all good\n\nmy own words');
  assert.deepEqual([h.input.events, h.input.focused], [['input'], true]);
});

test('Reply reads the line as it is when pressed; into an empty draft, just the result; the question has no Reply', () => {
  const h = lift('   ');
  const wrap = new Node('div');
  let line = ran({ status: undefined, output: 'half' });
  h.markAside({ wrap }, () => ({ m: line }));
  line = ran({ status: 'Exit 1', output: 'all of it' });
  wrap.find((n) => n.className === 'linky aside-reply').handlers.click();
  assert.equal(h.input.value, 'Scheduled command `df -h` (Exit 1) printed:\n```\nall of it\n```');

  const question = new Node('div');
  h.markAside({ wrap: question }, () => ({ m: ping }));
  assert.ok(question.className.includes('is-aside'));
  assert.equal(question.find((n) => n.className === 'linky aside-reply'), null);
  assert.match(question.textContent, /Not sent to the model/);
});

test('counted, compacted and metered without lines written aside', () => {
  const h = lift();
  assert.equal(h.chatCount([ping, pong, ran(), { role: 'user', content: 'q' }]), 1);
  assert.match(source('forWire'), /if \(m\.aside\) continue;/);
  assert.match(source('compactChat'), /if \(!provider \|\| forWire\(tail\)\.length === 0 \|\| !session\?\.id\) return false;/);
  assert.match(source('syncChatBar'), /const empty = chatCount\(liveView\(\)\.tail\) === 0;/);
  assert.match(source('maybeAutoCompact'), /chatCount\(liveView\(\)\.tail\) === 0\) return;/);
  assert.match(panelJs, /row\.messageCount = chatCount\(target\.messages\) \+ movedTotals\(target\.compactions\)\.chat;/);
  assert.match(source('askDeleteSession'), /messageCount: chatCount\(messages\) \+ movedTotals\(compactions\)\.chat/);
});

test('wired: kept on load and on the turn\'s own record; a ping\'s usage and a scheduled turn\'s compaction left to the agent', () => {
  assert.match(panelJs, /\.\.\.\(m\.aside === 'ping' \|\| m\.aside === 'command' \? \{ aside: m\.aside \} : \{\}\),/);
  assert.match(panelJs, /\.\.\.\(turnAside \? \{ aside: turnAside \} : \{\}\),\n\s+at,/);
  assert.match(panelJs, /if \(snap\.aside === 'ping'\) turnAside = 'ping';\n\s+if \(snap\.scheduled === true\) turnScheduled = true;/);
  const done = panelJs.slice(panelJs.indexOf("      case 'done': {"), panelJs.indexOf("      case 'done': {") + 9000);
  assert.match(done, /if \(event\.aside === 'ping'\) turnAside = 'ping';\n\s+if \(event\.scheduled === true\) turnScheduled = true;\n[\s\S]*const at = recordTurn\(\);/,
    'set before the turn is recorded');
  assert.match(done, /const share = turnAside \? null : renderContextUsage\(event\.usage/);
  assert.match(done, /if \(turnAside\) markAside\(\{ wrap: t\.wrap \}/);
  assert.match(done, /if \(!turnScheduled\) maybeAutoCompact\(share\);/);
  assert.match(source('drawTurns'), /if \(m\.aside\) markAside\(t, \(\) => \(\{ m, question: asideQuestion\(messages, i\) \}\)\);/);
  assert.match(panelCss, /\.turn\.is-aside > \.bubble, \.turn\.is-aside > \.tool-group \{ opacity: 0\.72; \}/);
  assert.match(panelCss, /\.aside-note \{[^}]*color: var\(--muted\)/);
});

/**
 * D425: the same conversation rebuilt in place keeps what the meter last
 * measured. Live, a ping written beside a watched conversation made the panel
 * rebuild it, and the rebuild put "— / 1,048,576 tokens" back over the chat
 * turn's figure. Run: `renderContextUsage` itself, and the lines of
 * `openSessionNow` around the model bar, with the model bar drawing the dash
 * the way `renderContextLimit` does.
 */
test('D425: a rebuild in place keeps the meter\'s last figure; a switch, a compaction or another model do not', () => {
  const open = source('openSessionNow');
  const from = open.indexOf('  const measured = ');
  const to = open.indexOf('\n', open.indexOf('  if (measured) renderContextUsage('));
  assert.ok(from > 0 && to > from, 'the block is in openSessionNow');
  const block = open.slice(from, to);
  assert.ok(block.indexOf('renderContextUsage(null);') < block.indexOf('renderChatModels(providerCache);'), 'cleared, then the bar drawn');

  const box = { hidden: true, textContent: '', classList: { toggle() {}, remove() {} } };
  const world = new Function('box', `
    let session = { id: 'c-1', provider: 'p', model: 'm' };
    let contextMeasured = null;
    const selectedProvider = null; const defaultProvider = null;
    const el = () => box;
    const usageOf = (u) => ({ used: u?.used ?? null, size: 1000 });
    const spentTail = () => '';
    const providerCache = [];
    const renderChatModels = () => { box.hidden = false; box.textContent = '— / 1,000 tokens'; };
    ${source('renderContextUsage')}
    const rebuild = (id, inPlace) => { ${block} };
    return {
      measure: (used, provider = 'p', model = 'm') => renderContextUsage({ used }, { provider, model }),
      clear: () => renderContextUsage(null),
      rebuild,
      set: (next) => { session = next; },
      measured: () => contextMeasured,
    };
  `)(box);

  world.measure(77);
  assert.equal(box.textContent, '77 / 1,000 tokens · 8%');
  assert.deepEqual(world.measured(), { id: 'c-1', usage: { used: 77 }, provider: 'p', model: 'm' });
  world.rebuild('c-1', true);
  assert.equal(box.textContent, '77 / 1,000 tokens · 8%', 'a ping written beside it: the figure stays');

  world.rebuild('c-1', false);
  assert.equal(box.textContent, '— / 1,000 tokens', 'opened afresh: the dash');
  assert.equal(world.measured(), null);

  world.measure(77);
  world.set({ id: 'c-2', provider: 'p', model: 'm' });
  world.rebuild('c-2', true);
  assert.equal(box.textContent, '— / 1,000 tokens', 'another conversation: not its figure');

  world.set({ id: 'c-1', provider: 'p', model: 'm' });
  world.measure(77);
  world.set({ id: 'c-1', provider: 'p', model: 'other' });
  world.rebuild('c-1', true);
  assert.equal(box.textContent, '— / 1,000 tokens', 'its model changed elsewhere: not measured against this one');

  world.set({ id: 'c-1', provider: 'p', model: 'm' });
  world.measure(77);
  world.clear();
  world.rebuild('c-1', true);
  assert.equal(box.textContent, '— / 1,000 tokens', 'after a compaction cleared it');
});

/**
 * D426: one Reply on a ping's or command's line. The message's own Reply
 * (quote the bubble) sat beside the aside's Reply (what ran and what came
 * back); the quote is hidden on lines marked aside.
 */
test('D426: a line marked aside shows the aside\'s Reply, not the quote', () => {
  const actions = source('turnActions');
  assert.match(actions, /const quote = act\('Reply', 'Quote this message in the composer', [^\n]+\);\n\s+quote\.classList\.add\('turn-act-reply'\);\n\s+row\.append\(\n\s+quote,/);
  assert.match(panelCss, /\.turn\.is-aside \.turn-act-reply \{ display: none; \}/);
  // The aside's own Reply is another class, so it stays.
  assert.match(source('markAside'), /reply\.className = 'linky aside-reply';/);
  assert.doesNotMatch(panelCss, /\.aside-reply[^{]*\{[^}]*display: none/);
});
