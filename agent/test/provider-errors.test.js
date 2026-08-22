import test from 'node:test';
import assert from 'node:assert/strict';
import { describeHttpError, retryableStatus } from '../src/providers/base.js';

/**
 * Turning whatever a failing endpoint returned into one line a person can read.
 *
 * Providers answer errors in JSON. The things standing *in front of* providers
 * answer in HTML, and that is the case this exists for: a Cloudflare page cut
 * to its first three hundred characters is `<!DOCTYPE html><html lang="en-US">
 * <head><title>` and nothing else, which is what the transcript used to show
 * where the reason should have been.
 */

test('a vendor says what went wrong in JSON, and that is what is shown', () => {
  assert.equal(
    describeHttpError(500, '{"error":{"message":"upstream exploded"}}', 'application/json'),
    'HTTP 500: upstream exploded',
  );
  // Three shapes, because there is no agreement: nested, flat, and a bare
  // string under `error`.
  assert.equal(describeHttpError(400, '{"message":"bad model"}', 'application/json'), 'HTTP 400: bad model');
  assert.equal(describeHttpError(429, '{"error":"slow down"}', 'application/json'), 'HTTP 429: slow down');
});

test('JSON is sniffed as well as declared', () => {
  // A gateway that sends JSON under `text/plain` is common enough, and the
  // parse either works or it does not.
  assert.equal(describeHttpError(502, '{"error":{"message":"no upstream"}}', 'text/plain'), 'HTTP 502: no upstream');
  // And something that only looks like it falls through to being read as prose
  // rather than throwing.
  assert.equal(describeHttpError(502, '{not json at all', 'application/json'), 'HTTP 502: {not json at all');
});

test('a Cloudflare page is read from its title', () => {
  // Where Cloudflare puts the whole answer. This is the shape the change was
  // written for.
  const page = '<!DOCTYPE html><html lang="en-US"><head><meta charset="UTF-8">'
    + '<title>api.example.com | 522: Connection timed out</title>'
    + '<style>body{margin:0;font-family:system-ui}</style></head>'
    + '<body><h1>Error 522</h1><p>Ray ID: 8f2c</p></body></html>';
  const said = describeHttpError(522, page, 'text/html; charset=UTF-8');
  assert.equal(said, 'api.example.com | 522: Connection timed out');
  assert.ok(!said.includes('<'), 'no markup reaches the reader');
  // No `HTTP 522:` in front of it: the title already carries the number, and
  // saying it twice reads as a bug in the panel rather than an error from the
  // provider.
  assert.ok(!said.startsWith('HTTP'));
});

test('a page with no title is stripped rather than dumped', () => {
  const said = describeHttpError(
    503,
    '<html><body><style>.a{color:red}</style><h1>Service Unavailable</h1>'
    + '<p>The server is temporarily unable to handle the request.</p>'
    + '<script>console.log(1)</script></body></html>',
    'text/html',
  );
  assert.match(said, /Service Unavailable/);
  assert.match(said, /temporarily unable/);
  // `<script>` and `<style>` go whole rather than being reduced to their
  // contents, or the "message" is a page's stylesheet.
  assert.ok(!said.includes('color:red'), 'no CSS');
  assert.ok(!said.includes('console.log'), 'no script');
  assert.ok(!said.includes('<'), 'no markup');
});

test('entities in a title are read as the characters they stand for', () => {
  assert.equal(
    describeHttpError(403, '<html><head><title>Access denied &amp; logged</title></head></html>', 'text/html'),
    'HTTP 403: Access denied & logged',
  );
});

test('a body with nothing usable still says which error it was', () => {
  // The one fact the response definitely carried. A message that omits it
  // leaves the reader guessing.
  assert.equal(describeHttpError(504, '', 'text/html'), 'HTTP 504');
  assert.equal(describeHttpError(500, null, ''), 'HTTP 500');
  assert.equal(describeHttpError(520, '   ', ''), 'HTTP 520');
});

test('the line is capped, because a gateway can be very talkative', () => {
  const said = describeHttpError(500, `{"error":{"message":"${'x'.repeat(5_000)}"}}`, 'application/json');
  assert.ok(said.length <= 300, `got ${said.length}`);
});

test('a multi-line body becomes one line', () => {
  // This goes on a single row of an 11px line in a 345px panel.
  const said = describeHttpError(500, 'first line\n\n  second line\n\tthird', 'text/plain');
  assert.equal(said, 'HTTP 500: first line second line third');
});

test('every 4xx and 5xx is worth asking again, and nothing else is', () => {
  /*
   * The decision this file's callers rest on, and it is a decision rather than
   * an oversight. The narrow version — gateway and transport errors only —
   * needs a list of the statuses that "cannot change", and that list is wrong
   * at both ends: a 403 is permanent from a vendor and a passing challenge
   * from Cloudflare, a 404 is permanent for a bad model id and a routing blip
   * on a gateway mid-deploy. One rule, kept cheap by a short ladder.
   */
  for (const status of [400, 401, 403, 404, 408, 409, 429, 500, 502, 503, 504, 520, 522, 524, 530]) {
    assert.equal(retryableStatus(status), true, `${status} should be retryable`);
  }
  for (const status of [200, 201, 204, 301, 302, 304, 600]) {
    assert.equal(retryableStatus(status), false, `${status} should not be`);
  }
});
