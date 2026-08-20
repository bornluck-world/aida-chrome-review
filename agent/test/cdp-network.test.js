import test from 'node:test';
import assert from 'node:assert/strict';
import { createNetworkLog, formatEntry, formatSummary, shortUrl, bytes, took } from '../../cdp/cdp.mjs';

/**
 * The network watcher's accounting, without a browser.
 *
 * `createNetworkLog` is a fold over CDP events for exactly this reason: the
 * counting is the part that can be wrong in a way nobody notices, and it can be
 * driven from synthetic events. What is left — that Chrome sends these events
 * at all, and that the lines are readable — is verified live.
 */

/** A clock the test drives, so durations are assertions rather than weather. */
function fakeClock(start = 1_000) {
  let at = start;
  return { now: () => at, tick: (ms) => { at += ms; } };
}

test('a request is one line when it starts and one when it ends', () => {
  const clock = fakeClock();
  const log = createNetworkLog({ now: clock.now });

  const started = log.apply('Network.requestWillBeSent', {
    requestId: '1',
    request: { url: 'https://chatgpt.com/backend-api/conversation', method: 'POST' },
    type: 'XHR',
  });
  assert.equal(started.length, 1);
  assert.equal(started[0].phase, 'start');
  assert.equal(started[0].method, 'POST');

  clock.tick(120);
  assert.deepEqual(log.apply('Network.responseReceived', {
    requestId: '1',
    response: { status: 200, mimeType: 'text/event-stream' },
  }), [], 'a response is the beginning of the answer, not a line of its own');

  log.apply('Network.dataReceived', { requestId: '1', encodedDataLength: 900 });
  clock.tick(300);
  const [ended] = log.apply('Network.loadingFinished', { requestId: '1', encodedDataLength: 1_200 });
  assert.equal(ended.phase, 'end');
  assert.equal(ended.status, 200);
  assert.equal(ended.size, 1_200, 'the final length wins over the running total');
  assert.equal(ended.ms, 420);
});

test('an unfinished request is open, not missing', () => {
  // The case this exists for: a stream held for minutes is the normal shape of
  // an AIDA turn, and a summary that simply omitted it would report silence.
  const clock = fakeClock();
  const log = createNetworkLog({ now: clock.now });
  log.apply('Network.requestWillBeSent', {
    requestId: '1',
    request: { url: 'http://127.0.0.1:8787/chat/stream', method: 'POST' },
  });
  log.apply('Network.responseReceived', { requestId: '1', response: { status: 200, mimeType: 'text/event-stream' } });
  clock.tick(240_000);

  const s = log.summary();
  assert.equal(s.requests, 1);
  assert.equal(s.ok, 0);
  assert.equal(s.open.length, 1);
  assert.match(formatSummary(s).join('\n'), /open 4m00s/);
});

test('cancelled is not failed', () => {
  // A page navigating away, and a stream the user stopped, report the same
  // event as a DNS failure. Counting them together makes the summary cry wolf
  // on every reload — and the exit code with it.
  const log = createNetworkLog({ now: fakeClock().now });
  for (const [id, url] of [['1', 'https://x.test/a'], ['2', 'https://x.test/b']]) {
    log.apply('Network.requestWillBeSent', { requestId: id, request: { url, method: 'GET' } });
  }
  const [cancel] = log.apply('Network.loadingFailed', { requestId: '1', canceled: true, errorText: 'net::ERR_ABORTED' });
  const [fail] = log.apply('Network.loadingFailed', { requestId: '2', errorText: 'net::ERR_NAME_NOT_RESOLVED' });

  assert.equal(cancel.phase, 'canceled');
  assert.equal(fail.phase, 'fail');
  const s = log.summary();
  assert.equal(s.canceled, 1);
  assert.equal(s.failed.length, 1);
  assert.equal(s.failed[0].error, 'net::ERR_NAME_NOT_RESOLVED');
});

test('a redirect closes the hop it replaces', () => {
  // Chrome reuses the request id across a redirect. Without closing the first
  // hop it stays open forever and the summary reports a hang that is a 301.
  const clock = fakeClock();
  const log = createNetworkLog({ now: clock.now });
  log.apply('Network.requestWillBeSent', {
    requestId: '1',
    request: { url: 'http://x.test/old', method: 'GET' },
  });
  clock.tick(50);
  const out = log.apply('Network.requestWillBeSent', {
    requestId: '1',
    request: { url: 'https://x.test/new', method: 'GET' },
    redirectResponse: { status: 301 },
  });
  assert.deepEqual(out.map((e) => e.phase), ['redirect', 'start']);
  log.apply('Network.loadingFinished', { requestId: '1', encodedDataLength: 10 });

  const s = log.summary();
  assert.equal(s.open.length, 0, 'neither hop is left hanging');
  assert.equal(s.requests, 2, 'and both are counted');
});

test('stream messages are counted always and printed on request', () => {
  const sent = (log) => {
    log.apply('Network.requestWillBeSent', {
      requestId: '1',
      request: { url: 'https://chatgpt.com/backend-api/conversation', method: 'POST' },
    });
    return log.apply('Network.eventSourceMessageReceived', {
      requestId: '1',
      eventName: 'delta',
      data: '{"v":"Hello"}',
    });
  };

  const quiet = createNetworkLog({ now: fakeClock().now });
  assert.deepEqual(sent(quiet), [], 'a chat reply is thousands of these; they are counted, not printed');
  assert.equal(quiet.summary().messages, 1);

  const loud = createNetworkLog({ sse: true, now: fakeClock().now });
  const [line] = sent(loud);
  assert.equal(line.phase, 'sse');
  assert.equal(line.event, 'delta');
  assert.match(formatEntry(line), /delta {2}\{"v":"Hello"\}/);
});

test('a filter hides requests and says how many', () => {
  // A chat site fires hundreds of requests a minute. A watch with no filter is
  // unreadable, and a filter that hides its own effect is worse: you cannot
  // tell "nothing matched" from "nothing happened".
  const log = createNetworkLog({ filter: '/backend-api/', now: fakeClock().now });
  log.apply('Network.requestWillBeSent', { requestId: '1', request: { url: 'https://x.test/font.woff2', method: 'GET' } });
  const [shown] = log.apply('Network.requestWillBeSent', {
    requestId: '2',
    request: { url: 'https://chatgpt.com/backend-api/conversation', method: 'POST' },
  });
  assert.ok(shown, 'the one that matches is shown');
  assert.deepEqual(log.apply('Network.loadingFinished', { requestId: '1', encodedDataLength: 40_000 }), [],
    'and the one that does not stays hidden at every phase');

  const s = log.summary();
  assert.equal(s.requests, 1);
  assert.equal(s.hidden, 1);
  assert.match(formatSummary(s).join('\n'), /1 hidden by the filter/);
});

test('a websocket is a record like any other', () => {
  const clock = fakeClock();
  const log = createNetworkLog({ sse: true, now: clock.now });
  const [opened] = log.apply('Network.webSocketCreated', { requestId: 'w1', url: 'wss://x.test/socket' });
  assert.equal(opened.phase, 'ws-open');
  const [frame] = log.apply('Network.webSocketFrameReceived', { requestId: 'w1', response: { payloadData: 'pong' } });
  assert.equal(frame.phase, 'ws-in');
  clock.tick(2_000);
  const [closed] = log.apply('Network.webSocketClosed', { requestId: 'w1' });
  assert.equal(closed.phase, 'ws-close');
  assert.equal(log.summary().open.length, 0);
});

test('an event about a request that was never seen is ignored, not fatal', () => {
  // `Network.enable` mid-flight delivers the tail of requests whose start was
  // before the watch. Throwing on those would make attaching to a busy page a
  // crash instead of a watch.
  const log = createNetworkLog({ now: fakeClock().now });
  for (const method of [
    'Network.responseReceived', 'Network.dataReceived', 'Network.loadingFinished',
    'Network.loadingFailed', 'Network.eventSourceMessageReceived', 'Network.webSocketFrameSent',
  ]) {
    assert.deepEqual(log.apply(method, { requestId: 'unknown' }), [], method);
  }
  assert.deepEqual(log.apply('Network.somethingElse', {}), []);
  assert.equal(log.summary().requests, 0);
});

test('a long url keeps both ends, because the ends are what differ', () => {
  const url = 'https://chatgpt.com/backend-api/f/conversation/6a8571e2-c368-83ec-8995-c3562921a1dd/messages';
  const short = shortUrl(url);
  assert.ok(short.length <= 64);
  assert.ok(short.startsWith('https://chatgpt.com/'), 'the host says which site');
  assert.ok(short.endsWith('messages'), 'and the tail says which call');

  assert.equal(bytes(0), '0 B');
  assert.equal(bytes(1_536), '1.5 KB');
  assert.equal(took(420), '420ms');
  assert.equal(took(4_200), '4.2s');
  assert.equal(took(240_000), '4m00s');
});

test('the summary names the longest-held open requests, not all of them', () => {
  // Measured on chatgpt.com/library: a real page holds a dozen keepalive
  // fetches open at all times, and listing every one buries the stream you
  // were watching for under beacons nobody asked about.
  const clock = fakeClock();
  const log = createNetworkLog({ now: clock.now });
  for (let i = 0; i < 14; i += 1) {
    log.apply('Network.requestWillBeSent', {
      requestId: `r${i}`,
      request: { url: `https://x.test/beacon-${i}`, method: 'POST' },
    });
    clock.tick(1_000);
  }
  const lines = formatSummary(log.summary());
  const open = lines.filter((l) => l.includes('.. open'));
  assert.equal(open.length, 8);
  assert.match(open[0], /beacon-0/, 'the one held longest is first');
  assert.match(lines.at(-1), /and 6 more still open/);
});

test('a fetch-read stream is asked for and parsed, frame by frame', () => {
  // Chrome reports eventSourceMessageReceived only for a real EventSource, and
  // AIDA reads its own stream with fetch and a reader — so --sse showed nothing
  // for the one stream this repository most needs to watch. The body is asked
  // for with Network.streamResourceContent instead.
  const asked = [];
  const log = createNetworkLog({ sse: true, now: fakeClock().now, onStreamable: (id) => asked.push(id) });
  const chunk = (text) => log.apply('Network.dataReceived', {
    requestId: '1',
    encodedDataLength: text.length,
    data: Buffer.from(text, 'utf8').toString('base64'),
  });

  log.apply('Network.requestWillBeSent', { requestId: '1', request: { url: 'http://127.0.0.1:8787/chat', method: 'POST' } });
  log.apply('Network.responseReceived', { requestId: '1', response: { status: 200, mimeType: 'text/event-stream' } });
  assert.deepEqual(asked, ['1'], 'the caller is told which body to forward');

  const first = chunk('data: {"type":"text","text":"po');
  assert.deepEqual(first, [], 'half a frame is not a frame');
  const rest = chunk('ng"}\n\n: keepalive\n\ndata: {"type":"done"}\n\n');
  assert.deepEqual(rest.map((e) => [e.event, e.data]), [
    ['message', '{"type":"text","text":"pong"}'],
    ['comment', 'keepalive'],
    ['message', '{"type":"done"}'],
  ]);
  assert.equal(log.summary().messages, 3);
});

test('only a stream has its body forwarded, and only when asked', () => {
  // Forwarding response bodies is not free, and the interesting content of
  // anything that is not a stream can be read afterwards in devtools.
  const seen = [];
  const respond = (mime, options) => {
    const log = createNetworkLog({ ...options, now: fakeClock().now, onStreamable: (id) => seen.push(`${mime}:${id}`) });
    log.apply('Network.requestWillBeSent', { requestId: '1', request: { url: 'https://x.test/a', method: 'GET' } });
    log.apply('Network.responseReceived', { requestId: '1', response: { status: 200, mimeType: mime } });
  };
  respond('text/event-stream', { sse: true });
  respond('application/json', { sse: true });
  respond('text/event-stream', { sse: false });
  respond('text/event-stream', { sse: true, filter: 'nowhere' });
  assert.deepEqual(seen, ['text/event-stream:1']);
});

test('a stream that is not SSE is read a line at a time', () => {
  const log = createNetworkLog({ sse: true, now: fakeClock().now, onStreamable: () => {} });
  log.apply('Network.requestWillBeSent', { requestId: '1', request: { url: 'https://x.test/rows', method: 'GET' } });
  log.apply('Network.responseReceived', { requestId: '1', response: { status: 200, mimeType: 'application/x-ndjson' } });
  const out = log.apply('Network.dataReceived', {
    requestId: '1',
    data: Buffer.from('{"a":1}\n{"b":2}\n{"partial"', 'utf8').toString('base64'),
  });
  assert.deepEqual(out.map((e) => e.data), ['{"a":1}', '{"b":2}'], 'the incomplete tail waits for the rest');
});

/* ---------- cookie and storage export ---------- */

import { cookiesForDomain, cookiesToNetscape, storageWarning } from '../../cdp/cdp.mjs';

test('a domain filter matches by host, not by substring', () => {
  // Loose in the wrong direction for a credential: substring matching would
  // pull evil-chatgpt.com in with chatgpt.com. A cookie belongs to a host or a
  // parent domain a leading dot opens to subdomains, and nothing else.
  const cookies = [
    { name: 'a', domain: 'chatgpt.com' },
    { name: 'b', domain: '.chatgpt.com' },
    { name: 'c', domain: 'auth.chatgpt.com' },
    { name: 'd', domain: 'evil-chatgpt.com' },
    { name: 'e', domain: 'chatgpt.com.evil.test' },
  ];
  const names = cookiesForDomain(cookies, 'chatgpt.com').map((c) => c.name);
  assert.deepEqual(names, ['a', 'b', 'c'], 'host, dotted parent, and subdomain — not a lookalike');

  // A leading dot on the query is normalised, and no filter is everything.
  assert.equal(cookiesForDomain(cookies, '.chatgpt.com').length, 3);
  assert.equal(cookiesForDomain(cookies, null).length, 5);
});

test('the netscape format keeps the two conventions curl relies on', () => {
  const out = cookiesToNetscape([
    { name: 'sess', value: 'secret', domain: '.chatgpt.com', path: '/', secure: true, httpOnly: true, expires: 1_800_000_000 },
    { name: 'csrf', value: 'v', domain: 'chatgpt.com', path: '/', secure: true, httpOnly: false, expires: -1 },
  ]);
  const lines = out.trim().split('\n');
  assert.match(lines[0], /^# Netscape HTTP Cookie File/);
  assert.ok(lines.some((l) => l.includes('password')), 'it says what it is');

  // httpOnly is carried by the #HttpOnly_ prefix, and a dotted domain sets the
  // include-subdomains flag TRUE — drop either and curl ignores the cookie.
  const sess = lines.find((l) => l.includes('\tsess\t'));
  assert.match(sess, /^#HttpOnly_\.chatgpt\.com\tTRUE\t\/\tTRUE\t1800000000\tsess\tsecret$/);
  // A session cookie (expires -1) is written 0, which is what "session" means
  // in this format.
  const csrf = lines.find((l) => l.includes('\tcsrf\t'));
  assert.match(csrf, /^chatgpt\.com\tFALSE\t\/\tTRUE\t0\tcsrf\tv$/);
});

test('the warning counts what left the browser and says it is a password', () => {
  const line = storageWarning({
    cookies: [{ name: 'a', httpOnly: true }, { name: 'b', httpOnly: false }],
    localStorage: { x: '1', y: '2' },
    sessionStorage: { z: '3' },
  });
  assert.match(line, /2 cookies \(1 httpOnly\)/);
  assert.match(line, /2 localStorage keys/);
  assert.match(line, /1 sessionStorage keys/);
  assert.match(line, /password/);

  // Cookies-only export has no storage to count, and must not invent it.
  const cookiesOnly = storageWarning({ cookies: [{ name: 'a', httpOnly: true }] });
  assert.match(cookiesOnly, /1 cookies \(1 httpOnly\)/);
  assert.ok(!cookiesOnly.includes('localStorage'));
});
