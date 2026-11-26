import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * The mark in the chat header is a button, and pressing it re-checks everything.
 *
 * The mark exists because a socket that is up and in no room is
 * indistinguishable from a working one: heartbeats arrive, the poll stays
 * quiet, and the panel sits on a conversation that has moved on. Saying which
 * state you are in is half of that; being able to do something about it from
 * the same two pixels is the other half.
 *
 * `panel.js` cannot be imported, so the pieces are lifted and run
 * ([D139](../../SUMMARIZE.md#d139)).
 */

const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
const panelCss = readFileSync(new URL('../../extension/sidepanel/panel.css', import.meta.url), 'utf8');
const panelHtml = readFileSync(new URL('../../extension/sidepanel/index.html', import.meta.url), 'utf8');

function declaration(re, what) {
  const found = panelJs.match(re);
  assert.ok(found, `${what} is not in panel.js`);
  return found[0];
}

function source(name) {
  const at = panelJs.indexOf(`function ${name}(`);
  assert.ok(at > 0, `${name} is not in panel.js under that name`);
  // Back over an `async`, or the lifted copy is a function with an `await` in
  // it — which `new Function` rejects outright rather than quietly.
  const from = panelJs.slice(at - 6, at) === 'async ' ? at - 6 : at;
  return panelJs.slice(from, panelJs.indexOf('\n}\n', from) + 2);
}

/*
 * Both flags are lifted rather than declared here. `liveBusy` is what makes a
 * second press a no-op and `lastWake` is what stops the release of the mouse
 * repeating half the work — a test that wrote its own copies would go on
 * passing after either was deleted from the panel.
 */
const BUSY = declaration(/let liveBusy = false;\n/, 'the in-flight flag');
const WAKE = declaration(/let lastWake = [^\n]+\n/, 'when the last wake was');

function panel({ alive = false, port = {}, session = { id: 's1' }, poke, watch } = {}) {
  const calls = [];
  const notes = [];
  const drawn = [];
  const stubs = {
    startLive: () => calls.push(['startLive']),
    send: async (kind) => {
      calls.push(['send', kind]);
      if (kind === 'aida/livePoke') return poke ?? { ok: true, data: { state: 'live' } };
      return watch ?? { ok: true, data: { watching: 's1' } };
    },
    syncOpenSession: async (opts) => { calls.push(['syncOpenSession', opts]); },
    refreshLiveTurns: async () => { calls.push(['refreshLiveTurns']); },
    loadSessions: async () => { calls.push(['loadSessions']); },
    // This conversation's turn, made to agree with the agent (D309); its own
    // cases are in refresh-turn.test.js.
    reconcileOpenTurn: () => { calls.push(['reconcileOpenTurn']); return stubs.turnState ?? 'idle'; },
    // Accounts copied in by hand (D495); its own cases are below.
    rescanAccounts: async () => { calls.push(['rescanAccounts']); },
    refreshOnScreen: async () => { calls.push(['refreshOnScreen']); return ['models']; },
    refreshOpenMeta: async () => { calls.push(['refreshOpenMeta']); return { model: 'p / m', compacting: false }; },
    syncChatBar: () => calls.push(['syncChatBar']),
    liveNote: (text) => notes.push(text),
    liveWhich: () => 'this conversation',
    MSG: { LIVE_POKE: 'aida/livePoke', SESSION_WATCH: 'aida/sessionWatch' },
  };
  const made = new Function(
    'stubs', 'busyPeek',
    `const { startLive, send, syncOpenSession, refreshLiveTurns, loadSessions, reconcileOpenTurn, rescanAccounts, refreshOnScreen, refreshOpenMeta, syncChatBar, liveNote, liveWhich, MSG } = stubs;
     const session = stubs.session;
     const sessionList = [{ id: 's1' }, { id: 's2' }];
     const livePort = stubs.port;
     const socketAlive = () => stubs.alive;
     ${BUSY}${WAKE}
     const renderLiveMark = (state) => stubs.drawn.push([state, liveBusy]);
     ${source('refreshLive')}
     return { refreshLive, busy: () => liveBusy, wokeAt: () => lastWake };`,
  )({ ...stubs, session, port, alive, drawn }, null);
  return { ...made, calls, notes, drawn };
}

const kinds = (calls) => calls.map((c) => c[0]);

test('a press revives the port, checks the socket, re-asserts the room, then catches up', async () => {
  const { refreshLive, calls } = panel();
  await refreshLive();

  assert.deepEqual(kinds(calls), ['startLive', 'send', 'send', 'refreshLiveTurns', 'loadSessions', 'refreshOpenMeta', 'syncOpenSession', 'reconcileOpenTurn', 'rescanAccounts', 'refreshOnScreen', 'syncChatBar']);
  // The port first: the two after it are messages to the worker, and a worker
  // Chrome has collected has to be woken before it can be asked anything.
  assert.equal(calls[1][1], 'aida/livePoke');
  // The re-watch is the step a wake has no reason to take, and the one that
  // clears the failure the mark was added to make visible.
  assert.equal(calls[2][1], 'aida/sessionWatch');
  // The list is re-read too (D259) — the working dots first, so the list is
  // drawn with them — and before the transcript, so a conversation deleted
  // elsewhere is left before it is synced.
  // Last, so it reads the transcript after the connection has had its chance
  // to be repaired rather than before.
  assert.deepEqual(calls[6][1], { now: true });
  // This conversation's name, model and compaction straight after the list
  // (D449), and the bar under it redrawn last, from all of it.
});

test('the mark reads busy while it runs and settles on what is true afterwards', async () => {
  const { refreshLive, drawn, busy } = panel({ alive: true });
  await refreshLive();

  assert.deepEqual(drawn[0], [undefined, true], 'drawn busy before any of the work');
  assert.deepEqual(drawn.at(-1), ['live', false]);
  assert.equal(busy(), false);
});

test('what it settles on is the state now, not the state it started in', async () => {
  // Connected, but the agent has not confirmed the room yet: the answer may
  // still be in flight, and the next frame moves the mark without a press.
  const trying = panel({ alive: false, port: {} });
  await trying.refreshLive();
  assert.deepEqual(trying.drawn.at(-1), ['connecting', false]);

  // No line to the worker at all, so the poll is the whole mechanism.
  const gone = panel({ alive: false, port: null });
  await gone.refreshLive();
  assert.deepEqual(gone.drawn.at(-1), ['off', false]);
});

test('pressed twice is pressed once', async () => {
  // The steps are not idempotent: a second poke can replace the socket the
  // first one has only just opened.
  const { refreshLive, calls } = panel();
  const first = refreshLive();
  const second = refreshLive();
  await Promise.all([first, second]);

  assert.equal(kinds(calls).filter((k) => k === 'send').length, 2, 'one poke and one watch, not two of each');
});

test('the press counts as the wake, so the mouse leaving it does not repeat the work', async () => {
  const { refreshLive, wokeAt } = panel();
  assert.equal(wokeAt(), 0);
  await refreshLive();
  assert.ok(wokeAt() > 0, 'the wake throttle is armed by the press itself');
});

test('every step says what it found, because that is what the balloon is for', async () => {
  const { refreshLive, notes } = panel();
  await refreshLive();

  assert.match(notes[0], /^Checking, by hand$/);
  assert.ok(notes.some((n) => /^Socket: live$/.test(n)));
  assert.ok(notes.some((n) => /^Asked to watch this conversation$/.test(n)));
  assert.ok(notes.some((n) => /^List: 2 conversations$/.test(n)), 'and what the list came back as (D259)');
  assert.ok(notes.some((n) => /^Model: p \/ m; compacting: no$/.test(n)), 'and this conversation\'s model and compaction (D449)');
});

test('and when a step fails it says that, rather than nothing', async () => {
  // The press is how you find out *which* part is broken. A refresh that
  // logged only its verdict would answer the question the mark already does.
  const { refreshLive, notes } = panel({
    poke: { ok: false, error: 'no_reply_from_worker' },
    watch: { ok: false, error: 'extension_stale' },
  });
  await refreshLive();

  assert.ok(notes.some((n) => n.includes('no_reply_from_worker')));
  assert.ok(notes.some((n) => n.includes('extension_stale')));
});

test('a conversation has to be open before there is a room to ask for', async () => {
  const { refreshLive, calls } = panel({ session: null });
  await refreshLive();

  // No room to ask for — but the list is still read, and reading it is what
  // opens a conversation when none is (D259).
  assert.deepEqual(kinds(calls), ['startLive', 'send', 'refreshLiveTurns', 'loadSessions', 'refreshOpenMeta', 'syncOpenSession', 'reconcileOpenTurn', 'rescanAccounts', 'refreshOnScreen', 'syncChatBar']);
  assert.equal(calls[1][1], 'aida/livePoke');
});

test('the mark is a real button, and is bound to the press', () => {
  // A span with a click handler is a control nobody can reach by keyboard and
  // nothing announces as pressable, and this spent a round being one.
  assert.match(panelHtml, /<button type="button" id="liveMark" class="live-mark" hidden><\/button>/);
  assert.match(panelJs, /el\('liveMark'\)\?\.addEventListener\('click', \(\) => \{/);

  assert.match(panelCss, /\.live-mark\[data-balloon-pos\] \{ cursor: pointer; \}/);
  const reset = panelCss.match(/\.live-mark \{[^}]*\}/s)?.[0] ?? '';
  assert.match(reset, /appearance: none/, 'stripped back to the glyph');
  assert.match(reset, /cursor: pointer/);
});

test('busy is drawn over the state, not instead of it', () => {
  const render = source('renderLiveMark');
  // The colour stays the state's own while it is checked, so what is being
  // checked is still readable while it is checked.
  assert.match(render, /live-mark live-\$\{state\}\$\{liveBusy \? ' live-busy' : ''\}/);
  assert.match(render, /liveBusy\n\s+\? \['◐', 'checking'/);
  // And the balloon stops inviting a press while it is already doing one.
  assert.match(render, /const press = liveBusy \? '' : ' Click to check now\.';/);

  // Dimmed, not turning. An 11px glyph that moves in the corner of a bar takes
  // attention the balloon beside it has already spent words on.
  const busy = panelCss.match(/\.live-mark\.live-busy \{[^}]*\}/s)?.[0] ?? '';
  assert.match(busy, /opacity: 0\.55/);
  assert.doesNotMatch(busy, /animation|transform/);
});

test('nothing rotates the live mark, and no rule is left behind that would', () => {
  // The spin is gone whole: the rule, the keyframes it named, and the
  // reduced-motion branch that existed only to switch it off. A leftover
  // `@keyframes` is dead weight that reads as though something still uses it.
  assert.doesNotMatch(panelCss, /live-mark-spin/);
  assert.doesNotMatch(panelCss, /@keyframes[^{]*live-mark/);
  // One appearance for everybody, so there is no second rule to keep in step.
  assert.doesNotMatch(panelCss, /prefers-reduced-motion[^}]*live-mark/s);
  // And no rotation reaches the mark from anywhere else in the stylesheet.
  for (const rule of panelCss.match(/\.live-mark[^{]*\{[^}]*\}/gs) ?? []) {
    assert.doesNotMatch(rule, /rotate|animation/, rule);
  }
});

/* ---------- D495: accounts copied into .aida/subs/ by hand ---------- */

function liftRescan(answer) {
  const notes = [];
  const sent = [];
  const run = new Function('stubs', `
    const MSG = { PROVIDERS_RESCAN: 'aida/providersRescan' };
    const send = async (kind, body) => { stubs.sent.push([kind, body]); return stubs.answer; };
    const liveNote = (t) => stubs.notes.push(t);
    ${source('rescanAccounts')}
    return rescanAccounts;
  `)({ answer, notes, sent });
  return { run, notes, sent };
}

test('the press asks the agent to look for accounts before the models are read (D495)', async () => {
  const { run, notes, sent } = liftRescan({ ok: true, data: {
    added: [{ id: 'antigravity-cli-2', handle: '#m2' }, { id: 'codex-3', handle: '#m3' }],
    dropped: [{ id: 'claude-2', handle: '#m2' }],
  } });
  await run();
  assert.deepEqual(sent, [['aida/providersRescan', {}]]);
  assert.deepEqual(notes, ['Accounts: picked up #m2 (antigravity-cli-2), #m3 (codex-3); dropped #m2 (claude-2)']);

  // Before refreshOnScreen, which is what reads /providers for the picker.
  const body = source('refreshLive');
  assert.ok(body.indexOf('await rescanAccounts();') > 0);
  assert.ok(body.indexOf('await rescanAccounts();') < body.indexOf('refreshOnScreen()'));
  assert.match(panelJs, /PROVIDERS_RESCAN/);
  // Wired through to the route, as a POST: it changes what the agent offers.
  const client = readFileSync(new URL('../../extension/lib/agent-client.js', import.meta.url), 'utf8');
  const messages = readFileSync(new URL('../../extension/lib/messages.js', import.meta.url), 'utf8');
  const handlers = readFileSync(new URL('../../extension/lib/worker-handlers.js', import.meta.url), 'utf8');
  assert.match(client, /export async function rescanProviders\(\) \{\n {2}return request\('\/providers\/rescan', \{ method: 'POST' \}\);/);
  assert.match(messages, /PROVIDERS_RESCAN: 'aida\/providersRescan',/);
  assert.match(handlers, /\[MSG\.PROVIDERS_RESCAN\]: \(\) => agent\.rescanProviders\(\),/);
});

test('nothing new says so, and an agent that cannot look says why (D495)', async () => {
  const quiet = liftRescan({ ok: true, data: { added: [], dropped: [] } });
  await quiet.run();
  assert.deepEqual(quiet.notes, ['Accounts: none new']);

  const old = liftRescan({ ok: true, data: { added: [{ id: 'codex-2', handle: '#m2' }], dropped: [] } });
  await old.run();
  assert.deepEqual(old.notes, ['Accounts: picked up #m2 (codex-2)']);

  const failed = liftRescan({ ok: false, error: 'agent_unreachable' });
  await failed.run();
  assert.deepEqual(failed.notes, ['Accounts: could not look again: agent_unreachable']);

  const silent = liftRescan(undefined);
  await silent.run();
  assert.deepEqual(silent.notes, ['Accounts: could not look again: no answer']);
});

/* ---------- D449: the model, the compaction and the picker, whatever was seen ---------- */

function liftOpenMeta({ answer, session = { id: 's1', provider: 'p', model: 'm' }, seen = new Map() } = {}) {
  const applied = [];
  const compacting = [];
  const notes = [];
  const made = new Function('stubs', `
    let session = stubs.session;
    const metaStamps = stubs.seen;
    const isStamp = (v) => typeof v === 'string' && /^\\d{14}\\.\\d{4}$/.test(v);
    const MSG = { SESSION_SYNC: 'aida/sessionSync' };
    const send = async (kind, body) => { stubs.asked = [kind, body]; return stubs.answer; };
    const applySessionMeta = (meta) => { stubs.applied.push(meta); if (meta.model) session = { ...session, provider: meta.provider, model: meta.model }; };
    const noteCompacting = (id, on) => stubs.compacting.push([id, on]);
    const liveNote = (t) => stubs.notes.push(t);
    ${source('refreshOpenMeta')}
    return refreshOpenMeta;
  `);
  const stubs = { session, seen, answer, applied, compacting, notes };
  return { run: made(stubs), stubs };
}

test('the press applies this conversation\'s model and compaction even under a timecode already seen (D449)', async () => {
  const stamp = '20261120101010.0001';
  const { run, stubs } = liftOpenMeta({
    seen: new Map([['s1', stamp]]),
    answer: { ok: true, data: { id: 's1', metaAt: stamp, title: 'Trip', provider: 'q', model: 'n', compacting: true } },
  });
  assert.deepEqual(await run(), { model: 'q / n', compacting: true });
  assert.deepEqual(stubs.asked, ['aida/sessionSync', { id: 's1' }]);
  // Without its timecode, so the stamp gate cannot drop it.
  assert.equal(stubs.applied.length, 1);
  assert.ok(!('metaAt' in stubs.applied[0]), 'applied without the timecode');
  assert.equal(stubs.applied[0].model, 'n');
  assert.deepEqual(stubs.compacting, [['s1', true]]);
  assert.equal(stubs.seen.get('s1'), stamp);
});

test('a newer timecode is recorded as seen; a failed read says so and applies nothing (D449)', async () => {
  const later = liftOpenMeta({
    seen: new Map([['s1', '20261120101010.0001']]),
    answer: { ok: true, data: { id: 's1', metaAt: '20261120111111.0002', compacting: false } },
  });
  assert.equal((await later.run()).compacting, false);
  assert.equal(later.stubs.seen.get('s1'), '20261120111111.0002');

  const failed = liftOpenMeta({ answer: { ok: false, error: 'no_reply_from_worker' } });
  assert.equal(await failed.run(), null);
  assert.deepEqual([failed.stubs.applied, failed.stubs.compacting], [[], []]);
  assert.match(failed.stubs.notes[0], /no_reply_from_worker/);

  assert.equal(await liftOpenMeta({ session: null }).run(), null, 'no conversation open');
});

test('the stamp gate is skipped only when there is no timecode, which is what the press relies on', () => {
  assert.match(source('applySessionMeta'), /if \(isStamp\(meta\.metaAt\)\) \{/);
});

test('the picker marks a conversation busy in any way the Chat List shows, and says which (D449)', () => {
  const pickerBusy = new Function('liveTurns', `${source('pickerBusy')}\nreturn pickerBusy;`)(new Map([['s1', { working: true }], ['s2', { working: false }]]));
  assert.equal(pickerBusy({ id: 's1' }), 'Running a turn');
  assert.equal(pickerBusy({ id: 's2' }), '', 'a finished turn is not busy');
  assert.equal(pickerBusy({ id: 's3', workingFor: { id: 's9', title: 'Planning' } }), 'Working for \u201cPlanning\u201d');
  assert.equal(pickerBusy({ id: 's3', workingFor: { id: 's9', title: '' }, compacting: true }), 'Compacting for \u201canother conversation\u201d');
  // A summary as an agent after 10 min idle is nobody's (D458).
  assert.equal(pickerBusy({ id: 's3', compacting: true, idleCompacting: true }), 'Compacting (idle)');
  assert.equal(pickerBusy({ id: 's3', compacting: true }), 'Compacting');
  assert.equal(pickerBusy({ id: 's4', compacting: true }), 'Compacting');
  assert.equal(pickerBusy({ id: 's5' }), '');
  const picker = source('renderSessionPicker');
  assert.match(picker, /const busy = pickerBusy\(s\);\n\s+const option = new Option\(`\$\{busy \? '• ' : ''\}/);
  assert.match(picker, /if \(busy\) option\.title = busy;/);
});
