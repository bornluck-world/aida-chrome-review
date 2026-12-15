import { deflateSync, inflateSync } from 'node:zlib';

import decodeJpeg from '../vendor/jpeg-js/decoder.cjs';

/**
 * A transparent background where the image model cannot draw one (D411).
 *
 * Gemini has no transparency switch. So it is asked for the subject on flat
 * pure green (`CUTOUT_PROMPT`), and the green is cut out here: a chroma key.
 * The picture comes back as JPEG from Antigravity and from a Google key (PNG
 * from Gemini 2.5 Flash Image, D646); both are decoded to RGBA, keyed, and
 * written as an RGBA PNG.
 *
 * A key, not a matte: fine edges (hair, glass, smoke) keep a faint fringe,
 * and a subject that is itself bright green loses those parts.
 */

const PNG_SIGNATURE = Buffer.from('89504e470d0a1a0a', 'hex');
/** Larger than any picture the backends make; past it nothing is decoded. */
const MAX_PIXELS = 40_000_000;

/** CRC-32 as PNG chunks use it. */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

/** An RGBA PNG from `{ width, height, data }`, rows unfiltered. */
export function encodePng({ width, height, data }) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0;
    data.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  return Buffer.concat([PNG_SIGNATURE, chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const paeth = (a, b, c) => {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
};

/**
 * A PNG to RGBA: 8-bit grey, grey+alpha, RGB or RGBA, not interlaced — what
 * the image models write. Anything else throws, and the picture is kept as it
 * came (`cutOut` says so).
 */
export function decodePng(bytes) {
  if (!bytes.subarray(0, 8).equals(PNG_SIGNATURE)) throw new Error('not a PNG');
  let at = 8;
  let width = 0;
  let height = 0;
  let depth = 0;
  let colour = 0;
  let interlace = 0;
  const idat = [];
  while (at + 8 <= bytes.length) {
    const length = bytes.readUInt32BE(at);
    const type = bytes.subarray(at + 4, at + 8).toString('latin1');
    const data = bytes.subarray(at + 8, at + 8 + length);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      [depth, colour] = [data[8], data[9]];
      interlace = data[12];
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
    at += 12 + length;
  }
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[colour];
  if (depth !== 8 || !channels || interlace !== 0) throw new Error(`PNG kind not handled (depth ${depth}, colour ${colour}, interlace ${interlace})`);
  if (!width || !height || width * height > MAX_PIXELS) throw new Error('PNG size not handled');
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x += 1) {
      const left = x >= channels ? pixels[y * stride + x - channels] : 0;
      const up = y > 0 ? pixels[(y - 1) * stride + x] : 0;
      const upLeft = y > 0 && x >= channels ? pixels[(y - 1) * stride + x - channels] : 0;
      const predicted = [0, left, up, (left + up) >> 1, paeth(left, up, upLeft)][filter];
      if (predicted === undefined) throw new Error(`PNG filter ${filter} not handled`);
      pixels[y * stride + x] = (line[x] + predicted) & 0xff;
    }
  }
  const data = Buffer.alloc(width * height * 4);
  for (let i = 0, j = 0; i < width * height; i += 1, j += channels) {
    const grey = channels <= 2;
    data[i * 4] = pixels[j];
    data[i * 4 + 1] = grey ? pixels[j] : pixels[j + 1];
    data[i * 4 + 2] = grey ? pixels[j] : pixels[j + 2];
    data[i * 4 + 3] = channels === 2 ? pixels[j + 1] : channels === 4 ? pixels[j + 3] : 255;
  }
  return { width, height, data };
}

/** How far past the larger of red and blue green must be to start fading, and to be gone. */
const SPILL_START = 40;
const SPILL_FULL = 110;

/**
 * Green keyed out of RGBA, in place: a pixel whose green leads red and blue
 * by `SPILL_FULL` is transparent, one between that and `SPILL_START` fades,
 * and what is kept loses its green spill (green held to the larger of red and
 * blue), which is what takes the green fringe off an edge.
 */
export function keyGreen(image) {
  const { data } = image;
  let cleared = 0;
  for (let i = 0; i < data.length; i += 4) {
    const [r, g, b] = [data[i], data[i + 1], data[i + 2]];
    const lead = g - Math.max(r, b);
    if (lead <= SPILL_START) continue;
    const alpha = lead >= SPILL_FULL ? 0 : Math.round(255 * (1 - (lead - SPILL_START) / (SPILL_FULL - SPILL_START)));
    data[i + 3] = Math.min(data[i + 3], alpha);
    data[i + 1] = Math.max(r, b);
    if (alpha === 0) cleared += 1;
  }
  return { ...image, cleared: cleared / (data.length / 4) };
}

/**
 * A picture with its green background cut out, as a PNG.
 *
 * Returns `{ data, mediaType: 'image/png', cleared }`, `cleared` the share of
 * pixels made transparent, or `{ failed }` with why — the caller keeps the
 * picture as it came and says so.
 */
export function cutOut(bytes, mediaType) {
  let image;
  try {
    if (mediaType === 'image/png') image = decodePng(bytes);
    else if (mediaType === 'image/jpeg') {
      image = decodeJpeg(bytes, { formatAsRGBA: true, maxResolutionInMP: MAX_PIXELS / 1e6, maxMemoryUsageInMB: 512 });
    } else return { failed: `a ${mediaType} picture is not cut out` };
  } catch (err) {
    return { failed: `the picture could not be read (${err.message})` };
  }
  const keyed = keyGreen({ width: image.width, height: image.height, data: Buffer.from(image.data) });
  if (keyed.cleared === 0) return { failed: 'no green background was found to cut out' };
  return { data: encodePng(keyed), mediaType: 'image/png', cleared: keyed.cleared };
}
