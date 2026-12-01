import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';

/**
 * Where Google's Antigravity CLI (`agy`) is on this machine (D512).
 *
 * `agy` installs itself in more than one place and keeps itself current in
 * one of them: on the PC it was measured on, `~/.gemini/bin/agy.exe` (1.5.21,
 * with `agy.version.json` beside it, written by its auto-updater) and an older
 * `%LOCALAPPDATA%\agy\bin\agy.exe` (no version file); neither on `PATH`. So
 * every known place is looked at, and the newest wins:
 *
 *   1. `config.agy.path`, when set — the person's own choice, taken as it is;
 *   2. `~/.gemini/bin/agy(.exe)`;
 *   3. `%LOCALAPPDATA%\agy\bin\agy.exe` (Windows);
 *   4. each folder on `PATH`.
 *
 * Newest: a stated version beats none, a higher one beats a lower, and the
 * later file wins a tie. A path ending `.js` or `.mjs` is run with the agent's
 * own Node (`cli.js`), which is how the tests stand a fake `agy` in.
 */

const EXE = (platform) => (platform === 'win32' ? 'agy.exe' : 'agy');

/** The version `agy`'s updater wrote beside the binary, or null. */
export function versionOf(bin) {
  try {
    const raw = JSON.parse(readFileSync(join(dirname(bin), 'agy.version.json'), 'utf8'));
    return typeof raw?.version === 'string' && /^\d+(\.\d+)*$/.test(raw.version) ? raw.version : null;
  } catch {
    return null;
  }
}

/** `1.5.21` against `1.4.7`: positive when `a` is newer. Null sorts last. */
export function compareVersions(a, b) {
  if (a === b) return 0;
  if (!a) return -1;
  if (!b) return 1;
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

/** Every place `agy` may be, in the order above, without duplicates. */
export function candidates({ config = {}, env = process.env, platform = process.platform, userHome = homedir() } = {}) {
  const exe = EXE(platform);
  const out = [];
  const stated = config.agy?.path;
  if (typeof stated === 'string' && stated.trim()) out.push({ path: stated.trim(), source: 'config' });
  out.push({ path: join(userHome, '.gemini', 'bin', exe), source: 'gemini' });
  if (platform === 'win32' && env.LOCALAPPDATA) {
    out.push({ path: join(env.LOCALAPPDATA, 'agy', 'bin', exe), source: 'localappdata' });
  }
  for (const dir of String(env.PATH ?? env.Path ?? '').split(delimiter)) {
    if (dir.trim()) out.push({ path: join(dir.trim(), exe), source: 'path' });
  }
  const seen = new Set();
  return out.filter(({ path }) => {
    const key = platform === 'win32' ? path.toLowerCase() : path;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * The `agy` to run: `{ path, version, source }`, or null when there is none.
 *
 * A path set in config is used whatever the others are: it is a choice, not a
 * candidate. Otherwise the newest of those that exist.
 */
export function findAgy(opts = {}) {
  const found = [];
  for (const c of candidates(opts)) {
    let mtime = 0;
    try {
      const st = statSync(c.path);
      if (!st.isFile()) continue;
      mtime = st.mtimeMs;
    } catch {
      continue;
    }
    const hit = { path: c.path, source: c.source, version: versionOf(c.path), mtime };
    if (c.source === 'config') return strip(hit);
    found.push(hit);
  }
  if (!found.length) return null;
  found.sort((a, b) => compareVersions(b.version, a.version) || b.mtime - a.mtime);
  return strip(found[0]);
}

const strip = ({ path, source, version }) => ({ path, source, version });
