import test from 'node:test';
import assert from 'node:assert/strict';
import { contentProblem, flatten, hasImage, contentChars, base64Bytes, MAX_IMAGES_PER_MESSAGE } from '../src/providers/content.js';

const png = (bytes = 32) => Buffer.alloc(bytes, 7).toString('base64');
const image = (over = {}) => ({ type: 'image', mediaType: 'image/png', data: png(), ...over });

test('a plain string is still a message', () => {
  // Most turns have no picture in them, and the shape they always had must
  // keep working unchanged.
  assert.equal(contentProblem('hello'), null);
  assert.equal(contentProblem(''), 'content must not be empty');
  assert.equal(flatten('hello'), 'hello');
  assert.equal(hasImage('hello'), false);
});

test('a picture and its question are one message', () => {
  const content = [image(), { type: 'text', text: 'what does this say?' }];
  assert.equal(contentProblem(content), null);
  assert.equal(hasImage(content), true);
});

test('a malformed image is refused here, not by the vendor', () => {
  // Sent onward it comes back as an opaque 400 about the whole request, minutes
  // and one billed call later.
  assert.match(contentProblem([image({ mediaType: 'image/tiff' })]), /mediaType must be one of/);
  assert.match(contentProblem([image({ data: 'data:image/png;base64,AAAA' })]), /without a data: prefix/);
  assert.match(contentProblem([image({ data: '' })]), /needs base64/);
  assert.match(contentProblem([{ type: 'video', data: png() }]), /must be \{type:"text"\}/);
  assert.equal(contentProblem([]), 'content must be a string or a non-empty array of parts');
  // Nothing said at all is not a message.
  assert.equal(contentProblem([{ type: 'text', text: '' }]), 'content must say something');
});

test('the caps are on the decoded size, and on how many', () => {
  // base64 is 4/3 of the real number, and a limit nobody can compute in their
  // head is a limit that gets ignored.
  assert.equal(base64Bytes(Buffer.alloc(3000).toString('base64')), 3000);
  const many = Array.from({ length: MAX_IMAGES_PER_MESSAGE + 1 }, () => image());
  assert.match(contentProblem(many), /at most 4 images/);
  const huge = image({ data: Buffer.alloc(6 * 1024 * 1024).toString('base64') });
  assert.match(contentProblem([huge]), /at most 5MB/);
});

test('flattening leaves a mark where the picture was', () => {
  // Dropping it silently leaves "what does this say" referring to nothing,
  // which reads as the user being incoherent rather than as something removed.
  const text = flatten([image(), { type: 'text', text: 'what does this say?' }]);
  assert.match(text, /\[an image was attached here\]/);
  assert.match(text, /what does this say\?/);
  assert.ok(!text.includes(png()), 'the base64 must never reach a transcript');
});

test('an image costs its bytes against the size limit, not its length', () => {
  // Counting the base64 string as characters would let four images through a
  // limit meant for text, or block a conversation for carrying one.
  const bytes = contentChars([image({ data: Buffer.alloc(9_000).toString('base64') })]);
  assert.ok(Math.abs(bytes - 9_000) < 8, `expected about 9000, got ${bytes}`);
  assert.equal(contentChars('hello'), 5);
});
