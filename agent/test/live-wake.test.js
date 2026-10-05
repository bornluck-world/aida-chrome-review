import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * Somebody being at the panel is a reason to check the connection is real.
 *
 * It has to be, because nothing inside the page can work any of it out. The
 * socket lives in the service worker; a worker Chrome has collected, a socket
 * across a slept laptop and a perfectly good quiet connection are the same
 * thing from here. And the fallback that used to cover for all of it is a
 * timer, which Chrome throttles in a background tab to roughly once a minute
 * — so the tab you switch away from is exactly the tab that goes stale, which
 * is how this was reported.
 *
 * `panel.js` cannot be imported, so the pieces are lifted and run
 * ([D139](../../SUMMARIZE.md#d139)).
 */

const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');

function declaration(re, what) {
  const found = panelJs.match(re);
  assert.ok(found, `${what} is not in panel.js`);
  return found[0];
}

function source(name) {
  const from = panelJs.indexOf(`function ${name}(`);
  assert.ok(from > 0, `${name} is not in panel.js under that name`);
  return panelJs.slice(from, panelJs.indexOf('\n}\n', from) + 2);
}

/*
 * The throttle is state, so it is lifted with the function rather than
 * reproduced here — a test that declared its own window would go on passing
 * after the real one was deleted.
 */
const WINDOW = declaration(/const WAKE_EVERY_MS = [^\n]+\n/, 'the wake throttle');
const COUNTER = declaration(/let lastWake = [^\n]+\n/, 'when the last wake was');

function panel() {
  const calls = [];
  let at = 100_000;
  const clock = { now: () => at };
  const stubs = {
    startLive: () => calls.push(['startLive']),
    send: async (kind) => calls.push(['send', kind]),
    syncOpenSession: (opts) => calls.push(['syncOpenSession', opts]),
    MSG: { LIVE_POKE: 'aida/livePoke' },
  };
  const wakeLive = new Function(
    'Date', 'stubs',
    `const { startLive, send, syncOpenSession, MSG } = stubs;
     ${WINDOW}${COUNTER}${source('wakeLive')}
     return wakeLive;`,
  )(clock, stubs);
  return { wakeLive, calls, tick: (ms) => { at += ms; } };
}

const kinds = (calls) => calls.map((c) => c[0]);

test('a wake revives the port, tells the worker, and catches the screen up', async () => {
  const { wakeLive, calls } = panel();
  wakeLive();
  await Promise.resolve();

  assert.deepEqual(kinds(calls), ['startLive', 'send', 'syncOpenSession'],
    'all three, because any one of them alone leaves a way to stay stale');
  assert.equal(calls[1][1], 'aida/livePoke');
  assert.deepEqual(calls[2][1], { now: true },
    'and the sync is the asked-for kind, which ignores the hidden check the poll keeps');
});

test('the mouse moving does not wake it thirty times a second', () => {
  const { wakeLive, calls, tick } = panel();
  wakeLive();
  const after = calls.length;

  for (let i = 0; i < 50; i += 1) {
    tick(50);
    wakeLive();
  }
  assert.equal(calls.length, after, 'two and a half seconds of mouse is still one wake');

  tick(5_000);
  wakeLive();
  assert.equal(calls.length, after * 2, 'and past the window it wakes again');
});

test('coming back to the tab is not throttled, whatever happened a moment ago', () => {
  // The deliberate signals are the reported case: two panels, one behind the
  // other. Making them wait out a throttle set by a stray mousemove would
  // reintroduce the delay they exist to remove.
  const { wakeLive, calls } = panel();
  wakeLive();
  const after = calls.length;

  wakeLive();
  assert.equal(calls.length, after, 'an ordinary wake is throttled');

  wakeLive({ force: true });
  assert.equal(calls.length, after * 2, 'a deliberate one is not');
});

test('and every signal is actually bound to it', () => {
  /*
   * At the call sites, because a correct `wakeLive` that nothing calls is the
   * state this suite has been caught in before.
   */
  const tail = panelJs.slice(panelJs.indexOf('function wakeLive('));

  assert.match(tail, /document\.addEventListener\('visibilitychange', \(\) => \{\n\s+if \(!document\.hidden\) wakeLive\(\{ force: true \}\);/);
  assert.match(tail, /globalThis\.addEventListener\?\.\('focus', \(\) => wakeLive\(\{ force: true \}\)\);/);

  // The accidental ones, which are worth having precisely because they need
  // no intent — a stray click, a key, a scroll, the mouse crossing the panel.
  assert.match(tail, /for \(const kind of \['pointerdown', 'keydown', 'wheel', 'mousemove'\]\)/);
  assert.match(tail, /document\.addEventListener\(kind, \(event\) => \{/);
  assert.match(tail, /\}, \{ passive: true \}\);/);

  // With one exemption: the live mark's own press does all of this and more,
  // and `pointerdown` arrives before `click` — so a wake fired here would
  // start a sync the press's own sync would then decline to repeat.
  assert.match(tail, /if \(event\?\.target\?\.closest\?\.\('#liveMark'\)\) return;/);
});

test('the poll no longer refuses a sync it was asked for', () => {
  const from = panelJs.indexOf('async function syncOpenSession({');
  assert.ok(from > 0, 'syncOpenSession moved');
  const guard = panelJs.slice(from, panelJs.indexOf('\n}\n', from));

  // Hidden is the poll's rule and only the poll's: a hidden tab has nobody to
  // show anything to, and its timers are throttled anyway.
  assert.match(guard, /if \(!now && document\.hidden\) return;/);
  assert.ok(
    !/if \(syncing \|\| document\.hidden/.test(guard),
    'the old unconditional guard would swallow every wake',
  );
  // Everything else it refuses for is still refused: a turn drawing, a save
  // waiting or in flight, a rename being typed. Typed, not merely focused: a
  // switch now leaves focus in the name box, and that must not stop the sync
  // (D269).
  assert.match(guard, /if \(port \|\| transcriptTimer \|\| savesInFlight\) return;/);
  assert.match(guard, /if \(renamingSession\) return;/);
});

test('the worker forwards the fact rather than acting on it where it is noticed', () => {
  const handlers = readFileSync(new URL('../../extension/lib/worker-handlers.js', import.meta.url), 'utf8');
  assert.match(handlers, /\[MSG\.LIVE_POKE\]: \(\) => agent\.pokeLive\(\),/);

  const client = readFileSync(new URL('../../extension/lib/agent-client.js', import.meta.url), 'utf8');
  // And it is a no-op on SSE, where there is no connection for it to be about.
  const from = client.indexOf('export async function pokeLive(');
  assert.ok(from > 0, 'pokeLive is not exported from agent-client.js');
  const body = client.slice(from, client.indexOf('\n}\n', from));
  assert.match(body, /if \(settings\.chatTransport !== 'ws'\) return \{ state: 'off' \};/);
});
