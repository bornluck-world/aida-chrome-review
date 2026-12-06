import { spawn } from 'node:child_process';

import { findAgy } from './find.js';
import { proxyEnv } from '../net/outgoing.js';

/**
 * One short `agy` command — `agy models`, `agy -p /usage`, `agy conversations
 * compact` — run to its end and read (D512).
 *
 * Never through a shell: arguments go to the program as they are, so nothing
 * in them is a shell's to read. (Git Bash, measured, turned `/usage` into
 * `C:/Program Files/Git/usage` and sent it to the model as a prompt.) A turn
 * is not run here: that streams, and lives in `run.js`.
 */

const DEFAULT_TIMEOUT_MS = 60_000;

/** An error with a `code` the routes answer by. */
export function agyError(code, message, extra = {}) {
  const err = new Error(message);
  err.code = code;
  Object.assign(err, extra);
  return err;
}

/** The program and leading arguments for `bin`: a `.js` or `.mjs` runs on this Node. */
export function commandFor(bin) {
  return /\.m?js$/i.test(bin) ? { file: process.execPath, pre: [bin] } : { file: bin, pre: [] };
}

/**
 * Run `agy <args>`. Answers `{ code, stdout, stderr, bin }`; throws
 * `agy_not_found` with no `agy`, and `agy_timeout` past `timeoutMs`.
 */
export function runAgy(args, { config = {}, timeoutMs = DEFAULT_TIMEOUT_MS, cwd = undefined, env = undefined, find = findAgy } = {}) {
  const found = find({ config });
  if (!found) {
    return Promise.reject(agyError('agy_not_found', 'Google Antigravity CLI (agy) is not installed on this machine.'));
  }
  const { file, pre } = commandFor(found.path);
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(file, [...pre, ...args], {
        cwd,
        // Outgoing's proxy (D588), when on: agy reads HTTP(S)_PROXY.
        env: proxyEnv('agy', env ?? process.env),
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      reject(agyError('agy_failed', `agy could not be started: ${err.message}`));
      return;
    }
    const out = [];
    const errs = [];
    child.stdout.on('data', (d) => out.push(d));
    child.stderr.on('data', (d) => errs.push(d));
    const timer = setTimeout(() => {
      child.kill();
      reject(agyError('agy_timeout', `agy ${args[0] ?? ''} did not answer within ${Math.round(timeoutMs / 1000)} s.`));
    }, timeoutMs);
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(agyError('agy_failed', `agy could not be started: ${err.message}`));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({
        code,
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: Buffer.concat(errs).toString('utf8'),
        bin: found,
      });
    });
  });
}

/**
 * Whether `agy`'s answer says nobody is signed in. Its words, measured and
 * documented: a non-interactive run "exits non-zero with an `authentication
 * required` error"; the docs' other phrasings are kept beside it.
 */
export function saysSignedOut(text) {
  return /authentication required|not (?:logged|signed) in|please (?:log|sign) in|unauthenticated/i.test(String(text ?? ''));
}
