import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { imageDimensions } from '../src/chat/image-dims.js';
import { encodePng } from '../src/chat/cutout.js';
import { makeImage } from '../src/chat/images.js';
import { showFiles } from '../src/chat/show.js';

/**
 * A picture's width and height from its header (D417): what a picture card
 * shows beside its ratio, and what the model is told it made or showed.
 */

const png = (width, height) => encodePng({ width, height, data: Buffer.alloc(width * height * 4, 255) });

/** A 16×8 baseline JPEG (the one image-generation.test.js decodes). */
const JPEG = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wCEAAIBAQEBAQIBAQECAgICAgQDAgICAgUEBAMEBgUGBgYFBgYGBwkIBgcJBwYGCAsICQoKCgoKBggLDAsKDAkKCgoBAgICAgICBQMDBQoHBgcKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCv/AABEIAAgAEAMBEQACEQEDEQH/xAGiAAABBQEBAQEBAQAAAAAAAAAAAQIDBAUGBwgJCgsQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+gEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoLEQACAQIEBAMEBwUEBAABAncAAQIDEQQFITEGEkFRB2FxEyIygQgUQpGhscEJIzNS8BVictEKFiQ04SXxFxgZGiYnKCkqNTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqCg4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2dri4+Tl5ufo6ery8/T19vf4+fr/2gAMAwEAAhEDEQA/APWK/wArz/FM+A6/tA/7KD//2Q==', 'base64');

/** The same JPEG with a 20 KB EXIF block before its frame header, as a camera writes. */
function jpegWithExif() {
  const exif = Buffer.alloc(20_000, 0x41);
  const app1 = Buffer.concat([Buffer.from([0xff, 0xe1]), Buffer.from([(exif.length + 2) >> 8, (exif.length + 2) & 0xff]), exif]);
  return Buffer.concat([JPEG.subarray(0, 2), app1, JPEG.subarray(2)]);
}

function webp(chunk, body) {
  const data = Buffer.concat([Buffer.from(chunk, 'latin1'), Buffer.alloc(4), body]);
  return Buffer.concat([Buffer.from('RIFF', 'latin1'), Buffer.alloc(4), Buffer.from('WEBP', 'latin1'), data, Buffer.alloc(8)]);
}

test('width and height from PNG, JPEG, GIF and each WebP kind; null for anything else (D417)', () => {
  assert.deepEqual(imageDimensions(png(1536, 1024)), { width: 1536, height: 1024 });
  assert.deepEqual(imageDimensions(JPEG), { width: 16, height: 8 });
  assert.deepEqual(imageDimensions(jpegWithExif()), { width: 16, height: 8 }, 'past a large EXIF block');
  const gif = Buffer.concat([Buffer.from('GIF89a', 'latin1'), Buffer.from([0x40, 0x01, 0xf0, 0x00]), Buffer.alloc(8)]);
  assert.deepEqual(imageDimensions(gif), { width: 320, height: 240 });
  // VP8X: width−1 and height−1, 24 bits each, after 4 bytes of flags.
  const vp8x = webp('VP8X', Buffer.concat([Buffer.alloc(4), Buffer.from([0xff, 0x07, 0x00]), Buffer.from([0x37, 0x04, 0x00])]));
  assert.deepEqual(imageDimensions(vp8x), { width: 2048, height: 1080 });
  // VP8: a 3-byte frame tag and the start code, then 14-bit width and height.
  const vp8 = webp('VP8 ', Buffer.concat([Buffer.from([0, 0, 0, 0x9d, 0x01, 0x2a]), Buffer.from([0x00, 0x04, 0x00, 0x03])]));
  assert.deepEqual(imageDimensions(vp8), { width: 1024, height: 768 });
  // VP8L: a signature byte, then width−1 and height−1 in 14 bits each.
  const bits = (800 - 1) | ((600 - 1) << 14);
  const vp8l = webp('VP8L', Buffer.concat([Buffer.from([0x2f]), Buffer.from([bits & 0xff, (bits >> 8) & 0xff, (bits >> 16) & 0xff, (bits >> 24) & 0xff])]));
  assert.deepEqual(imageDimensions(vp8l), { width: 800, height: 600 });
  assert.equal(imageDimensions(Buffer.from('not a picture at all, just words')), null);
  assert.equal(imageDimensions(JPEG.subarray(0, 100)), null, 'cut before the frame header');
  assert.equal(imageDimensions(null), null);
});

test('a made picture keeps its width and height, and the model is told them (D417)', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'aida-dims-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const provider = { type: 'codex-key', generateImage: async () => ({ data: png(24, 16), mediaType: 'image/png', model: 'gpt-image-2' }) };
  const { payload, image } = await makeImage({ provider, input: { prompt: 'a box' }, home });
  assert.equal(payload.status, 'created');
  assert.deepEqual([payload.width, payload.height], [24, 16]);
  assert.deepEqual([image.width, image.height], [24, 16]);
});

test('show_files says a picture\'s width and height, reading further into a JPEG whose header is late (D417)', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'aida-dims-show-'));
  const home = join(dir, 'home');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'wide.png'), png(64, 27));
  writeFileSync(join(dir, 'camera.jpg'), jpegWithExif());
  writeFileSync(join(dir, 'notes.txt'), 'words');
  const r = await showFiles({ input: { paths: [join(dir, 'wide.png'), join(dir, 'camera.jpg'), join(dir, 'notes.txt')] }, home });
  assert.deepEqual(r.payload.files.map((f) => [f.name, f.width, f.height]), [['wide.png', 64, 27], ['camera.jpg', 16, 8], ['notes.txt', undefined, undefined]]);
  assert.deepEqual([r.shown.files[0].width, r.shown.files[0].height], [64, 27], 'on the record the card is drawn from');
  assert.equal('width' in r.shown.files[2], false);
});
