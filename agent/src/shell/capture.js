import { closeSync, mkdirSync, openSync, readSync, statSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';
import { StringDecoder } from 'node:string_decoder';

/**
 * A command's output, kept whole (D389).
 *
 * Output used to stop at 256 KB: the rest was dropped and a foreground command
 * was killed for printing it. Now nothing is dropped and nothing is killed for
 * talking. The first `shownBytes` (256 KB) is what the card shows and the model
 * is handed, as before; once a command passes it, everything it printed — those
 * first bytes too — goes to a log file, `.aida/run-logs/<run>.log`, and on past
 * 1 GB into `<run>.2.log`, `<run>.3.log`, with no ceiling. A command that never
 * passes 256 KB writes no file at all.
 *
 * Bytes go to the log as they came, stdout and stderr in the order they
 * arrived; only the shown part is decoded.
 */

/** Under the agent's home: `.aida/run-logs/<run>.log`. */
export const RUN_LOGS_DIR = 'run-logs';
export const SHOWN_BYTES = 256 * 1024;
export const LOG_PART_BYTES = 1024 ** 3;
/** How often a command past the shown part reports how much it has printed. */
export const SIZE_EVERY_MS = 1_000;

/** `<run>.log`, then `<run>.2.log`, `<run>.3.log`, … */
export function logPartPath(logPath, n) {
  return n === 1 ? logPath : logPath.replace(/\.log$/, `.${n}.log`);
}

/**
 * `emit(event)` gets `stdout`/`stderr` text up to the shown part, one
 * `truncated` when it is passed (`{ limit, log }`), an `output_size` at most
 * once a second after that, and `log_failed` if the log cannot be written.
 */
export function createCapture({ emit, shownBytes = SHOWN_BYTES, logPath = null, partBytes = LOG_PART_BYTES, now = Date.now }) {
  const decoders = { stdout: new StringDecoder('utf8'), stderr: new StringDecoder('utf8') };
  let total = 0;
  let shown = 0;
  let over = false;
  let lastSizeAt = 0;
  let fd = null;
  let partFill = 0;
  let logError = null;
  const parts = [];
  // The shown part's raw bytes, held until the command passes it: they open
  // the log then, so the file is the whole output from its first byte.
  const head = [];

  const openPart = () => {
    const path = logPartPath(logPath, parts.length + 1);
    mkdirSync(dirname(path), { recursive: true });
    fd = openSync(path, 'w', 0o600);
    parts.push(path);
    partFill = 0;
  };

  const toLog = (buf) => {
    if (!logPath || logError) return;
    try {
      let at = 0;
      while (at < buf.length) {
        if (fd === null || partFill >= partBytes) {
          if (fd !== null) closeSync(fd);
          openPart();
        }
        const n = Math.min(buf.length - at, partBytes - partFill);
        let written = 0;
        while (written < n) written += writeSync(fd, buf, at + written, n - written);
        at += n;
        partFill += n;
      }
    } catch (err) {
      // Disk full, a folder that cannot be made: said once, and the command
      // goes on; the shown part is still whole.
      logError = err.message;
      emit({ type: 'log_failed', message: err.message });
    }
  };

  function write(chunk, stream = 'stdout') {
    if (!chunk?.length) return;
    total += chunk.length;
    if (over) {
      toLog(chunk);
      const at = now();
      if (at - lastSizeAt >= SIZE_EVERY_MS) {
        lastSizeAt = at;
        emit({ type: 'output_size', bytes: total });
      }
      return;
    }
    const room = shownBytes - shown;
    const kept = chunk.length > room ? chunk.subarray(0, room) : chunk;
    shown += kept.length;
    if (logPath) head.push(Buffer.from(kept));
    const text = (decoders[stream] ?? decoders.stdout).write(kept);
    if (text) emit({ type: stream === 'stderr' ? 'stderr' : 'stdout', text });
    if (kept.length < chunk.length) {
      over = true;
      for (const piece of head.splice(0)) toLog(piece);
      toLog(chunk.subarray(kept.length));
      lastSizeAt = now();
      emit({ type: 'truncated', limit: shownBytes, ...(parts.length ? { log: parts[0] } : {}) });
    }
  }

  function close() {
    if (fd !== null) {
      try { closeSync(fd); } catch { /* already gone */ }
      fd = null;
    }
  }

  /** For the `exit` event: whether it passed the shown part, how much it printed, and where all of it is. */
  function summary() {
    return {
      truncated: over,
      bytes: total,
      ...(parts.length ? { log: { path: parts[0], parts: parts.length, bytes: total } } : {}),
      ...(logError ? { logError } : {}),
    };
  }

  return { write, close, summary };
}

/**
 * What a file has gained past `offset`, read at that position rather than by
 * reading the whole file again — a file a window writes to can grow to any
 * size now (D389). At most `max` bytes a call; the next poll reads on.
 */
export function readNew(path, offset, max = 8 * 1024 * 1024) {
  let size;
  try {
    size = statSync(path).size;
  } catch {
    return null;
  }
  if (size <= offset) return null;
  const length = Math.min(size - offset, max);
  const buf = Buffer.alloc(length);
  let fd;
  try {
    fd = openSync(path, 'r');
    let read = 0;
    while (read < length) {
      const n = readSync(fd, buf, read, length - read, offset + read);
      if (n === 0) break;
      read += n;
    }
    return read < length ? buf.subarray(0, read) : buf;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
