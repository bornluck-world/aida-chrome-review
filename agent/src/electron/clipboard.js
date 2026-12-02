import { spawn } from 'node:child_process';

/**
 * This PC's clipboard, as text, for the viewer's bottom bar (D555).
 *
 * The viewer shows an app on this PC to a browser on another. DevTools'
 * screencast sends Ctrl+C and Ctrl+V to the app as key presses, so they copy
 * to and paste from *this* PC's clipboard, which the other PC cannot see. The
 * bar shows that clipboard's text and sets it, so what is typed or pasted
 * there on the other PC is what Ctrl+V pastes in the app.
 *
 * Text only. `read` answers `{ ok: true, text }`, `text` null when the
 * clipboard holds no text (a picture, files, nothing); `write` sets it.
 * Neither throws: `{ ok: false, error, detail }`.
 *
 * - Windows: PowerShell's `Get-Clipboard -Raw` / `Set-Clipboard`. The text
 *   crosses as base64 both ways, so no console code page can mangle it
 *   (Chinese, Thai, emoji), and it is never part of the script. No P/Invoke
 *   (D135).
 * - macOS: `pbpaste` / `pbcopy`, in UTF-8.
 * - Linux: `wl-paste` / `wl-copy` under Wayland, else `xclip`.
 */

/** The most text the bar sends or shows, in UTF-8 bytes. */
export const CLIPBOARD_MAX_BYTES = 1024 * 1024;
const RUN_MS = 10_000;

const WIN_READ = `
$ErrorActionPreference = 'Stop'
$t = Get-Clipboard -Raw
if ($null -eq $t) { [Console]::Out.Write('none') }
else { [Console]::Out.Write('text:' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$t))) }
`;
const WIN_WRITE = `
$ErrorActionPreference = 'Stop'
$t = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()))
Set-Clipboard -Value $t
[Console]::Out.Write('set')
`;

/** A program run with no shell: `{ code, stdout, stderr }`, or `{ error }` when it could not start. */
export function runProgram(cmd, args, { input = null, env = process.env, timeout = RUN_MS } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(cmd, args, { env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (err) {
      resolve({ error: err.code ?? err.message });
      return;
    }
    const out = [];
    const err = [];
    let done = false;
    const finish = (result) => { if (!done) { done = true; clearTimeout(timer); resolve(result); } };
    const timer = setTimeout(() => { child.kill(); finish({ error: 'timeout' }); }, timeout);
    child.stdout.on('data', (d) => out.push(d));
    child.stderr.on('data', (d) => err.push(d));
    child.on('error', (e) => finish({ error: e.code ?? e.message }));
    child.on('close', (code) => finish({ code, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') }));
    child.stdin.on('error', () => {});
    child.stdin.end(input ?? '');
  });
}

const powershell = (script, run, input) => run('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-Command', script], { input });
const utf8Env = () => ({ ...process.env, LANG: process.env.LANG?.includes('UTF-8') ? process.env.LANG : 'en_US.UTF-8' });
const failed = (got, what) => ({
  ok: false,
  error: 'clipboard_failed',
  detail: got.error ? `${what} could not run (${got.error}).` : `${what} failed${got.stderr?.trim() ? `: ${got.stderr.trim().split('\n')[0].slice(0, 200)}` : '.'}`,
});
const unsupported = (platform) => ({ ok: false, error: 'not_supported', detail: `No clipboard program for ${platform} was found on this PC.` });

/** The clipboard's text, or null when it holds none. */
export async function readClipboard({ platform = process.platform, run = runProgram } = {}) {
  if (platform === 'win32') {
    const got = await powershell(WIN_READ, run);
    if (got.error || got.code !== 0) return failed(got, 'Get-Clipboard');
    const out = got.stdout.trim();
    if (out === 'none') return { ok: true, text: null };
    if (!out.startsWith('text:')) return { ok: false, error: 'clipboard_failed', detail: 'Get-Clipboard answered something unexpected.' };
    return { ok: true, text: Buffer.from(out.slice(5), 'base64').toString('utf8') };
  }
  if (platform === 'darwin') {
    const got = await run('pbpaste', [], { env: utf8Env() });
    if (got.error || got.code !== 0) return failed(got, 'pbpaste');
    return { ok: true, text: got.stdout === '' ? null : got.stdout };
  }
  for (const [cmd, args] of [['wl-paste', ['--no-newline', '--type', 'text/plain']], ['xclip', ['-selection', 'clipboard', '-o']]]) {
    const got = await run(cmd, args, { env: utf8Env() });
    if (got.error === 'ENOENT') continue;
    // Both say "no text" by failing: an empty clipboard, or one holding a picture.
    if (got.error || got.code !== 0) return { ok: true, text: null };
    return { ok: true, text: got.stdout === '' ? null : got.stdout };
  }
  return unsupported(platform);
}

/** Set the clipboard to `text`. */
export async function writeClipboard(text, { platform = process.platform, run = runProgram } = {}) {
  if (platform === 'win32') {
    const got = await powershell(WIN_WRITE, run, Buffer.from(text, 'utf8').toString('base64'));
    if (got.error || got.code !== 0 || got.stdout.trim() !== 'set') return failed(got, 'Set-Clipboard');
    return { ok: true };
  }
  if (platform === 'darwin') {
    const got = await run('pbcopy', [], { input: text, env: utf8Env() });
    return got.error || got.code !== 0 ? failed(got, 'pbcopy') : { ok: true };
  }
  for (const [cmd, args] of [['wl-copy', ['--type', 'text/plain']], ['xclip', ['-selection', 'clipboard', '-i']]]) {
    const got = await run(cmd, args, { input: text, env: utf8Env() });
    if (got.error === 'ENOENT') continue;
    return got.error || got.code !== 0 ? failed(got, cmd) : { ok: true };
  }
  return unsupported(platform);
}

/**
 * One reading shared by every open viewer: at most one every `freshMs`, and
 * one at a time. A write is what the next reading answers, without asking.
 */
export const SHARED_MS = 1_500;

export function sharedClipboard({ read = readClipboard, write = writeClipboard, freshMs = SHARED_MS, now = Date.now } = {}) {
  let last = null; // { at, result }
  let pending = null;
  return {
    async read({ fresh = false } = {}) {
      if (!fresh && last && now() - last.at < freshMs) return last.result;
      if (pending) return pending;
      pending = (async () => {
        try {
          const result = await read();
          last = { at: now(), result };
          return result;
        } finally {
          pending = null;
        }
      })();
      return pending;
    },
    async write(text) {
      const result = await write(text);
      if (result.ok) last = { at: now(), result: { ok: true, text } };
      return result;
    },
  };
}
