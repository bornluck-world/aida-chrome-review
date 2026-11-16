/**
 * A picture's width and height from its first bytes (D417): PNG, JPEG, WebP
 * and GIF, read from their headers without decoding anything. `null` when the
 * bytes are none of these, or end before the size is said — a JPEG says it in
 * its frame header, which can sit after a large EXIF block.
 */
export function imageDimensions(bytes) {
  const b = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes ?? []);
  const ok = (width, height) => (width > 0 && height > 0 ? { width, height } : null);
  // PNG: the IHDR chunk comes first, width and height big-endian.
  if (b.length >= 24 && b.readUInt32BE(0) === 0x89504e47 && b.toString('latin1', 12, 16) === 'IHDR') {
    return ok(b.readUInt32BE(16), b.readUInt32BE(20));
  }
  // GIF: the logical screen, little-endian.
  if (b.length >= 10 && b.toString('latin1', 0, 4) === 'GIF8') return ok(b.readUInt16LE(6), b.readUInt16LE(8));
  // WebP: three chunk kinds, each saying it its own way.
  if (b.length >= 30 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') {
    const chunk = b.toString('latin1', 12, 16);
    if (chunk === 'VP8X') return ok(1 + b.readUIntLE(24, 3), 1 + b.readUIntLE(27, 3));
    if (chunk === 'VP8 ') return ok(b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff);
    if (chunk === 'VP8L') {
      const bits = b.readUInt32LE(21);
      return ok((bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1);
    }
    return null;
  }
  // JPEG: walk the markers to the first frame header (SOF0–SOF15, less the
  // three that are not frames: DHT C4, JPG C8, DAC CC).
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    let at = 2;
    while (at + 9 < b.length) {
      if (b[at] !== 0xff) { at += 1; continue; }
      const marker = b[at + 1];
      if (marker === 0xff) { at += 1; continue; }
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { at += 2; continue; }
      const length = b.readUInt16BE(at + 2);
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return ok(b.readUInt16BE(at + 7), b.readUInt16BE(at + 5));
      }
      if (marker === 0xd9 || marker === 0xda) return null;
      at += 2 + length;
    }
  }
  return null;
}
