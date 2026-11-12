import { createReadStream } from 'node:fs';
import { open } from 'node:fs/promises';
import { extname } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { crc32, createDeflateRaw } from 'node:zlib';

/**
 * A zip file, written as it is read (D390), on Node's own zlib.
 *
 * Streamed to the file one entry at a time, so memory stays flat whatever the
 * size: each entry's header is written with its sizes blank, its bytes are
 * read, deflated and written after it, and the header is filled in once they
 * are known. The output is a file, so going back costs nothing, and no data
 * descriptor is needed — which keeps the archive readable by everything that
 * reads zips.
 *
 * **ZIP64** where the classic fields run out: an entry that could pass 4 GB
 * reserves it in its local header, and the central directory and its end use
 * the ZIP64 records once any offset, size or the entry count needs them. A
 * file that grows past 4 GB while it is read, after its header said it would
 * not, fails the pack rather than writing a zip that lies.
 *
 * Names are UTF-8 (flag bit 11), with `/` between folders, and each entry
 * keeps its Unix mode and modified time.
 */

const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const END = 0x06054b50;
const END64 = 0x06064b50;
const LOCATOR64 = 0x07064b50;
const UTF8 = 0x0800;
const MAX32 = 0xffffffff;
const MAX16 = 0xffff;
const MADE_BY = (3 << 8) | 45; // Unix, spec 4.5

/**
 * An entry whose file is at least this large reserves ZIP64 in its header:
 * deflate can grow incompressible bytes a little, so the line sits below 4 GB.
 */
export const ZIP64_ENTRY_AT = 0xf0000000;

/** Already compressed: stored as they are, since deflating them again only costs time. */
const STORED_EXTENSIONS = new Set([
  'zip', 'gz', 'tgz', 'bz2', 'xz', 'zst', '7z', 'rar', 'jar', 'apk', 'whl', 'docx', 'xlsx', 'pptx', 'odt',
  'jpg', 'jpeg', 'png', 'gif', 'webp', 'heic', 'avif', 'mp3', 'm4a', 'aac', 'ogg', 'opus', 'flac',
  'mp4', 'm4v', 'mov', 'mkv', 'webm', 'avi',
]);

/** Deflate (8), or store (0) for what is compressed already. */
export function methodFor(name) {
  return STORED_EXTENSIONS.has(extname(name).slice(1).toLowerCase()) ? 0 : 8;
}

/** MS-DOS time and date, as a zip header holds them; before 1980 is 1980. */
export function dosTime(ms) {
  const d = new Date(Number.isFinite(ms) ? ms : Date.now());
  if (d.getFullYear() < 1980) return { time: 0, date: (0 << 9) | (1 << 5) | 1 };
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((Math.min(d.getFullYear(), 2107) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

function u64(buf, value, at) {
  buf.writeBigUInt64LE(BigInt(value), at);
}

/**
 * Write a zip of `entries` to `path`, which must not exist yet.
 *
 * Each entry is `{ kind: 'dir', name, mtime, mode }` or
 * `{ kind: 'file', name, path, size, mtime, mode }`; names are relative and
 * use `/`. A file that cannot be opened when its turn comes (gone, or
 * refused) is left out and reported, not fatal.
 *
 * `onBytes(n)` is told each run of bytes read, and `onEntry()` each file
 * finished. `forceZip64` writes every
 * ZIP64 record whatever the sizes, which is how the tests reach them without
 * writing 4 GB.
 *
 * Resolves to `{ bytes, entries, missing: [{ path, reason }] }`.
 */
export async function writeZip({ path, entries, signal, onBytes = () => {}, onEntry = () => {}, forceZip64 = false }) {
  const out = await open(path, 'wx', 0o600);
  let at = 0;
  const write = async (buf) => {
    let done = 0;
    while (done < buf.length) {
      const { bytesWritten } = await out.write(buf, done, buf.length - done, at + done);
      done += bytesWritten;
    }
    at += buf.length;
  };
  const writeAt = async (buf, position) => {
    let done = 0;
    while (done < buf.length) {
      const { bytesWritten } = await out.write(buf, done, buf.length - done, position + done);
      done += bytesWritten;
    }
  };

  const central = [];
  const missing = [];
  try {
    for (const entry of entries) {
      signal?.throwIfAborted();
      const isDir = entry.kind === 'dir';
      const name = Buffer.from(isDir && !entry.name.endsWith('/') ? `${entry.name}/` : entry.name, 'utf8');
      if (name.length > MAX16) {
        missing.push({ path: entry.path ?? entry.name, reason: 'its name is too long for a zip' });
        continue;
      }
      let source = null;
      if (!isDir) {
        try {
          source = await open(entry.path, 'r');
        } catch (err) {
          missing.push({ path: entry.path, reason: `could not be read: ${err?.code ?? err?.message ?? 'unknown error'}` });
          continue;
        }
      }
      const method = isDir ? 0 : methodFor(entry.name);
      const zip64 = forceZip64 || (!isDir && entry.size >= ZIP64_ENTRY_AT);
      const { time, date } = dosTime(entry.mtime);
      const offset = at;

      const extra = zip64 ? Buffer.alloc(20) : Buffer.alloc(0);
      if (zip64) {
        extra.writeUInt16LE(0x0001, 0);
        extra.writeUInt16LE(16, 2);
      }
      const head = Buffer.alloc(30);
      head.writeUInt32LE(LOCAL, 0);
      head.writeUInt16LE(zip64 ? 45 : 20, 4);
      head.writeUInt16LE(UTF8, 6);
      head.writeUInt16LE(method, 8);
      head.writeUInt16LE(time, 10);
      head.writeUInt16LE(date, 12);
      head.writeUInt16LE(name.length, 26);
      head.writeUInt16LE(extra.length, 28);
      await write(Buffer.concat([head, name, extra]));

      let crc = 0;
      let size = 0;
      const dataAt = at;
      if (source) {
        try {
          const read = createReadStream(null, { fd: source, autoClose: false, highWaterMark: 1 << 20 });
          async function* counted(stream) {
            for await (const chunk of stream) {
              crc = crc32(chunk, crc);
              size += chunk.length;
              onBytes(chunk.length);
              yield chunk;
            }
          }
          const sink = async (stream) => {
            for await (const chunk of stream) await write(chunk);
          };
          if (method === 8) await pipeline(read, counted, createDeflateRaw(), sink, { signal });
          else await pipeline(read, counted, sink, { signal });
        } finally {
          await source.close();
        }
      }
      const compressed = at - dataAt;
      if (!zip64 && (size >= MAX32 || compressed >= MAX32)) {
        throw Object.assign(new Error(`${entry.path} grew past 4 GB while it was packed`), { code: 'grew' });
      }

      // Back to the header: the CRC and the sizes, now known.
      const sums = Buffer.alloc(12);
      sums.writeUInt32LE(crc >>> 0, 0);
      sums.writeUInt32LE(zip64 ? MAX32 : compressed, 4);
      sums.writeUInt32LE(zip64 ? MAX32 : size, 8);
      await writeAt(sums, offset + 14);
      if (zip64) {
        const sizes = Buffer.alloc(16);
        u64(sizes, size, 0);
        u64(sizes, compressed, 8);
        await writeAt(sizes, offset + 30 + name.length + 4);
      }

      central.push({
        name, method, time, date, crc: crc >>> 0, size, compressed, offset, zip64Entry: zip64,
        attr: isDir
          ? (((entry.mode ?? 0o40755) & 0xffff) << 16 | 0x10) >>> 0
          : (((entry.mode ?? 0o100644) & 0xffff) << 16) >>> 0,
      });
      if (!isDir) onEntry();
    }

    // The central directory.
    const cdAt = at;
    for (const e of central) {
      const big = forceZip64 || e.zip64Entry || e.size >= MAX32 || e.compressed >= MAX32 || e.offset >= MAX32;
      const extra = big ? Buffer.alloc(4 + 24) : Buffer.alloc(0);
      if (big) {
        extra.writeUInt16LE(0x0001, 0);
        extra.writeUInt16LE(24, 2);
        u64(extra, e.size, 4);
        u64(extra, e.compressed, 12);
        u64(extra, e.offset, 20);
      }
      const head = Buffer.alloc(46);
      head.writeUInt32LE(CENTRAL, 0);
      head.writeUInt16LE(MADE_BY, 4);
      head.writeUInt16LE(big ? 45 : 20, 6);
      head.writeUInt16LE(UTF8, 8);
      head.writeUInt16LE(e.method, 10);
      head.writeUInt16LE(e.time, 12);
      head.writeUInt16LE(e.date, 14);
      head.writeUInt32LE(e.crc, 16);
      head.writeUInt32LE(big ? MAX32 : e.compressed, 20);
      head.writeUInt32LE(big ? MAX32 : e.size, 24);
      head.writeUInt16LE(e.name.length, 28);
      head.writeUInt16LE(extra.length, 30);
      head.writeUInt32LE(e.attr, 38);
      head.writeUInt32LE(big ? MAX32 : e.offset, 42);
      await write(Buffer.concat([head, e.name, extra]));
    }
    const cdSize = at - cdAt;

    const big = forceZip64 || central.length >= MAX16 || cdAt >= MAX32 || cdSize >= MAX32;
    if (big) {
      const end64At = at;
      const end64 = Buffer.alloc(56);
      end64.writeUInt32LE(END64, 0);
      u64(end64, 44, 4);
      end64.writeUInt16LE(MADE_BY, 12);
      end64.writeUInt16LE(45, 14);
      u64(end64, central.length, 24);
      u64(end64, central.length, 32);
      u64(end64, cdSize, 40);
      u64(end64, cdAt, 48);
      const locator = Buffer.alloc(20);
      locator.writeUInt32LE(LOCATOR64, 0);
      u64(locator, end64At, 8);
      locator.writeUInt32LE(1, 16);
      await write(Buffer.concat([end64, locator]));
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(END, 0);
    end.writeUInt16LE(big ? MAX16 : central.length, 8);
    end.writeUInt16LE(big ? MAX16 : central.length, 10);
    end.writeUInt32LE(big ? MAX32 : cdSize, 12);
    end.writeUInt32LE(big ? MAX32 : cdAt, 16);
    await write(end);
  } finally {
    await out.close();
  }
  return { bytes: at, entries: central.length, missing };
}
