import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * D526: a turn that fails because the connection closed is continued on the
 * same model, by itself, up to three times (after 2, 5 and 10 s), before the
 * usual Try again and Continue with [model]. The panel's own functions,
 * lifted and run against a small stand-in page.
 */
const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
const lift = (name) => {
  const from = panelJs.indexOf(`function ${name}(`);
  assert.ok(from > 0, `${name} is in panel.js`);
  return panelJs.slice(from, panelJs.indexOf('\n}\n', from) + 2);
};
const constant = (name) => panelJs.match(new RegExp(`^const ${name} = .*;$`, 'm'))[0];

/** A node that keeps what is appended to it, and knows when it was removed. */
function node(tag = 'div') {
  return {
    tag, children: [], dataset: {}, classList: { add() {} }, removed: false, listeners: {},
    append(...kids) { this.children.push(...kids); },
    remove() { this.removed = true; },
    addEventListener(type, fn) { this.listeners[type] = fn; },
    querySelector() { return null; },
  };
}

/** The chain's functions in one page, with the globals they read as fields of `page`. */
function pageWith({ sessionId = 's1', messages = [{ role: 'user', content: 'q' }] } = {}) {
  const timers = [];
  const page = {
    session: { id: sessionId },
    turnInFlight: false,
    messages,
    pendingAsk: null,
    ran: 0,
    recovered: [],
    busy: [],
    timers,
  };
  const body = `
    ${constant('CONTINUE_TEXT')}
    ${constant('AUTO_CONTINUE_WAITS_MS')}
    let autoContinue = null;
    ${constant('autoContinueTries')}
    ${lift('autoContinueWait')}
    ${lift('autoContinueText')}
    ${lift('endAutoContinue')}
    ${lift('scheduleAutoContinue')}
    ${lift('continueSameModel')}
    ${lift('markContinued')}
    return {
      autoContinueWait, autoContinueText, autoContinueTries, scheduleAutoContinue, endAutoContinue,
      get chain() { return autoContinue; },
    };`;
  const env = {
    document: { createElement: (tag) => node(tag) },
    setTimeout: (fn, ms) => { const t = { fn, ms, cleared: false }; timers.push(t); return t; },
    clearTimeout: (t) => { if (t) t.cleared = true; },
    runTurn: () => { page.ran += 1; },
    offerRecovery: (wrap, event, failed) => page.recovered.push({ wrap, event, failed }),
    setBusy: (b) => page.busy.push(b),
    syncChatBar: () => {},
    newId: (p) => `${p}-new`,
    turn: () => ({ wrap: node() }),
  };
  const names = Object.keys(env);
  // The page's globals, read live: `session`, `turnInFlight`, `messages`, `pendingAsk`.
  const fn = new Function(...names, 'page', `
    with (page) { ${body} }`);
  const api = fn(...names.map((n) => env[n]), page);
  return { page, api };
}

test('only a closed connection is continued, three times, after 2, 5 and 10 seconds', () => {
  const { api } = pageWith();
  assert.deepEqual([0, 1, 2, 3].map((n) => api.autoContinueWait('connection_failed', n)), [2_000, 5_000, 10_000, null]);
  for (const code of ['rate_limited', 'not_connected', 'refusal', 'overloaded', undefined]) {
    assert.equal(api.autoContinueWait(code, 0), null, String(code));
  }
  assert.equal(api.autoContinueText('gemini-4-hydrogen-low', 2, 5_000), 'Connection closed · continuing on gemini-4-hydrogen-low (2 of 3) in 5 s');
});

test('with no reply yet, the question is asked again on the same model; the line says which try, and the count goes on', () => {
  const { page, api } = pageWith();
  const wrap = node();
  api.scheduleAutoContinue(wrap, { code: 'connection_failed' }, { provider: 'agy', model: 'm-1' }, { sessionId: 's1', attempt: 1, waitMs: 2_000 });
  const row = wrap.children[0];
  assert.equal(row.children[0].textContent, 'Connection closed · continuing on m-1 (1 of 3) in 2 s');
  assert.equal(row.children[1].textContent, 'Stop');
  assert.equal(page.timers[0].ms, 2_000);
  assert.equal(api.autoContinueTries('s1'), 1);
  assert.equal(api.autoContinueTries('other'), 0);

  page.timers[0].fn();
  assert.equal(page.ran, 1, 'asked again');
  assert.equal(wrap.removed, true, 'the failed line makes way for the new turn');
  assert.equal(page.messages.length, 1, 'nothing added: the question is the last line');
  assert.equal(api.autoContinueTries('s1'), 1, 'the count is kept until a turn finishes');
});

test('with part of a reply there, it sends the continue line, marked as sent by itself', () => {
  const { page, api } = pageWith({ messages: [{ role: 'user', content: 'q' }, { role: 'assistant', content: 'half' }] });
  api.scheduleAutoContinue(node(), { code: 'connection_failed' }, { model: 'm-1' }, { sessionId: 's1', attempt: 2, waitMs: 5_000 });
  page.timers[0].fn();
  const line = page.messages.at(-1);
  assert.equal(line.content, 'Continue from where you stopped.');
  assert.equal(line.continued, true);
  assert.equal(line.autoContinued, true);
  assert.equal(page.pendingAsk.id, line.id);
  assert.equal(page.ran, 1);
});

test('Stop ends the chain and offers the usual choice; so does leaving the conversation', () => {
  const { page, api } = pageWith();
  const wrap = node();
  const failed = { provider: 'agy', model: 'm-1' };
  api.scheduleAutoContinue(wrap, { code: 'connection_failed' }, failed, { sessionId: 's1', attempt: 1, waitMs: 2_000 });
  wrap.children[0].children[1].listeners.click();
  assert.equal(page.timers[0].cleared, true);
  assert.equal(api.chain, null);
  assert.equal(page.recovered.length, 1);
  assert.equal(page.recovered[0].failed, failed);
  assert.equal(page.ran, 0);

  const other = pageWith();
  other.api.scheduleAutoContinue(node(), { code: 'connection_failed' }, failed, { sessionId: 's1', attempt: 1, waitMs: 2_000 });
  other.page.session = { id: 's2' };
  other.page.timers[0].fn();
  assert.equal(other.page.ran, 0, 'not continued in a conversation no longer on screen');
  assert.equal(other.page.recovered.length, 1);
  assert.equal(other.api.chain, null);
});

test('the turn wires it: a closed connection continues until three tries are spent, a finished turn or your own message ends the chain', () => {
  const error = panelJs.slice(panelJs.indexOf("        recordTurn();\n        {\n          const failedOn"), panelJs.indexOf('        finish();\n        break;', panelJs.indexOf('const failedOn')));
  assert.match(error, /const tries = autoContinueTries\(sessionId\);/);
  assert.match(error, /const waitMs = sessionId && sessionId === session\?\.id \? autoContinueWait\(event\?\.code, tries\) : null;/);
  assert.match(error, /if \(waitMs !== null\) \{\n\s+scheduleAutoContinue\(said, event, failedOn, \{ sessionId, attempt: tries \+ 1, waitMs \}\);\n\s+\} else \{\n\s+if \(autoContinue\?\.sessionId === sessionId\) endAutoContinue\(\);\n\s+offerRecovery\(said, event, failedOn\);/);
  assert.match(panelJs, /case 'done': \{\n\s+\/\/ A turn that finished ends a chain of continues \(D526\)\.\n\s+if \(autoContinue\?\.sessionId === own\.session\?\.id\) endAutoContinue\(\);/);
  assert.match(panelJs, /endAutoContinue\(\);\n\s+setBusy\(true\);\n\s+runTurn\(\);\n\}/, 'Send ends a waiting chain');

  // Three failures in a row, then the choice: the count as the error branch keeps it.
  const { page, api } = pageWith();
  const waits = [];
  for (let n = 0; n < 4; n += 1) {
    const tries = api.autoContinueTries('s1');
    const wait = api.autoContinueWait('connection_failed', tries);
    waits.push(wait);
    if (wait === null) { api.endAutoContinue(); break; }
    api.scheduleAutoContinue(node(), { code: 'connection_failed' }, { model: 'm-1' }, { sessionId: 's1', attempt: tries + 1, waitMs: wait });
    page.timers.at(-1).fn();
  }
  assert.deepEqual(waits, [2_000, 5_000, 10_000, null]);
  assert.equal(page.ran, 3);
  assert.equal(api.chain, null, 'spent: the next failure offers the choice, and a new chain starts from one');
});
