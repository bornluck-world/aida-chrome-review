import {
  cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { gunzipSync, inflateRawSync } from 'node:zlib';
import { randomUUID } from 'node:crypto';
import { loadSkills, SKILL_CHAR_BUDGET, SOURCE_FILE } from './index.js';

/**
 * Installing a skill from somewhere else: a GitHub URL, a folder on this
 * machine, or a zip.
 *
 * **Two steps, and the second installs exactly what the first showed.**
 * `stageSkills` fetches and unpacks into a scratch folder, finds every folder
 * holding a `SKILL.md`, and returns each one's text for the person to read.
 * `commitSkills` copies those staged folders into `skills/` — it never fetches
 * again, so a repository that moved on between the two cannot put something on
 * disk that nobody read.
 *
 * Whatever the source, the result is flat: each skill found becomes
 * `skills/<id>/`, with a `SOURCE_FILE` saying where it came from. It stays at
 * that version; there is no update, only remove and install again.
 *
 * An installed skill is **off until ticked** — `readSkill` ignores its `auto`
 * — and carries no handler: files beside its `SKILL.md` are only ever run by
 * the model through `run_shell`, under the same policy as any other command.
 */

export const LIMITS = {
  /** The download or upload, before unpacking. */
  archiveBytes: 25 * 1024 * 1024,
  /**
   * Everything unpacked, or a folder before it is copied (D538): a 25 MB zip
   * of zeros inflates to gigabytes, and a folder can be a whole disk.
   */
  unpackedBytes: 200 * 1024 * 1024,
  unpackedFiles: 20_000,
  /** One skill folder, unpacked. A skill is instructions and a few scripts. */
  skillBytes: 5 * 1024 * 1024,
  skillFiles: 500,
  /** How far below the source root a `SKILL.md` is looked for. */
  depth: 6,
  /** A preview not installed is thrown away after this long. */
  stagedMs: 15 * 60 * 1000,
};

const SKIP_DIRS = new Set(['.git', 'node_modules', '__pycache__', '.venv']);

export class InstallError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/* ---------- where it comes from ---------- */

/**
 * `owner`, `repo`, and optionally a ref and a folder, from a GitHub URL.
 *
 * Takes the repository page (`github.com/o/r`), its `.git` clone URL, and a
 * folder or file view (`github.com/o/r/tree/main/skills/pdf`). A ref with a
 * slash in it cannot be told apart from a folder in that last shape, so the
 * first segment is taken as the ref — which is right for every branch named
 * the usual way, and for every tag and commit.
 */
export function parseGitHubUrl(text) {
  let url;
  try {
    url = new URL(String(text).trim());
  } catch {
    return null;
  }
  if (!/^(www\.)?github\.com$/i.test(url.hostname)) return null;
  const parts = url.pathname.split('/').filter(Boolean);
  if (parts.length < 2) return null;
  const owner = parts[0];
  const repo = parts[1].replace(/\.git$/i, '');
  let ref = null;
  let path = '';
  if ((parts[2] === 'tree' || parts[2] === 'blob') && parts[3]) {
    ref = parts[3];
    path = parts.slice(4).join('/');
    // A `blob` link points at a file — most often the SKILL.md itself.
    if (parts[2] === 'blob') path = path.split('/').slice(0, -1).join('/');
  }
  if (!/^[\w.-]+$/.test(owner) || !/^[\w.-]+$/.test(repo)) return null;
  return { owner, repo, ref, path };
}

async function fetchGitHub({ owner, repo, ref }, fetchImpl) {
  // The API's tarball follows the default branch when no ref is given, which
  // is what a link to the repository page means.
  const url = `https://api.github.com/repos/${owner}/${repo}/tarball${ref ? `/${encodeURIComponent(ref)}` : ''}`;
  let res;
  try {
    res = await fetchImpl(url, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'aida-skill-install' } });
  } catch (err) {
    throw new InstallError('fetch_failed', `Could not reach GitHub: ${err.message}`);
  }
  if (res.status === 404) throw new InstallError('not_found', `GitHub has no ${owner}/${repo}${ref ? ` at ${ref}` : ''}, or it is private.`);
  if (!res.ok) throw new InstallError('fetch_failed', `GitHub answered ${res.status}.`);
  const declared = Number(res.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > LIMITS.archiveBytes) tooBig(declared);
  return readCapped(res);
}

/**
 * The body, read as it comes and refused the moment it passes the limit
 * (D538): a download that says no length was read whole before it was checked.
 */
async function readCapped(res) {
  const reader = res.body?.getReader?.();
  if (!reader) {
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length > LIMITS.archiveBytes) tooBig(bytes.length);
    return bytes;
  }
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > LIMITS.archiveBytes) {
      await reader.cancel().catch(() => {});
      throw new InstallError('too_large', `The archive is over ${mb(LIMITS.archiveBytes)}, the limit; it was not read further.`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.length)));
}

function unpackedTooBig() {
  throw new InstallError('too_large', `Unpacked, it is over ${mb(LIMITS.unpackedBytes)}, the limit.`);
}

/** A gzip, inflated no further than the unpacked limit (D538). */
export function gunzipCapped(buffer) {
  try {
    return gunzipSync(buffer, { maxOutputLength: LIMITS.unpackedBytes });
  } catch (err) {
    if (err?.code === 'ERR_BUFFER_TOO_LARGE' || err instanceof RangeError) unpackedTooBig();
    throw new InstallError('bad_archive', `The archive could not be unpacked: ${err?.message ?? err}`);
  }
}

function tooBig(bytes) {
  throw new InstallError('too_large', `The archive is ${mb(bytes)}; the limit is ${mb(LIMITS.archiveBytes)}.`);
}
const mb = (n) => `${(n / 1024 / 1024).toFixed(1)} MB`;

/**
 * A folder about to be copied, walked first and refused as soon as it passes
 * the unpacked limits (D538). The same folders are left out as the copy
 * leaves out, and a link is counted, never followed.
 */
export function folderWithin(path) {
  let bytes = 0;
  let files = 0;
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      if (SKIP_DIRS.has(name)) continue;
      const full = join(dir, name);
      const stat = lstatSync(full);
      if (stat.isDirectory()) { walk(full); continue; }
      files += 1;
      bytes += stat.isFile() ? stat.size : 0;
      if (files > LIMITS.unpackedFiles) throw new InstallError('too_large', `The folder has over ${LIMITS.unpackedFiles} files, the limit; nothing was copied.`);
      if (bytes > LIMITS.unpackedBytes) throw new InstallError('too_large', `The folder is over ${mb(LIMITS.unpackedBytes)}, the limit; nothing was copied.`);
    }
  };
  walk(path);
  return { bytes, files };
}

/* ---------- unpacking ---------- */

/**
 * The files in a tar, as `{ path, data }`. Directories are implied by paths;
 * links and devices are dropped, never followed.
 *
 * Enough of ustar and pax for what GitHub serves: the 100-byte name plus the
 * 155-byte prefix, and a pax `path` record for anything longer.
 */
export function untar(buffer) {
  const files = [];
  let offset = 0;
  let longName = null;
  while (offset + 512 <= buffer.length) {
    const header = buffer.subarray(offset, offset + 512);
    if (header.every((b) => b === 0)) break;
    const field = (start, length) => {
      const raw = header.subarray(start, start + length);
      const end = raw.indexOf(0);
      return raw.subarray(0, end === -1 ? length : end).toString('utf8');
    };
    const size = parseInt(field(124, 12).trim() || '0', 8);
    const type = field(156, 1) || '0';
    const prefix = field(345, 155);
    const name = longName ?? (prefix ? `${prefix}/${field(0, 100)}` : field(0, 100));
    longName = null;
    const data = buffer.subarray(offset + 512, offset + 512 + size);
    if (type === 'x') {
      const path = data.toString('utf8').match(/\d+ path=([^\n]*)\n/);
      if (path) longName = path[1];
    } else if (type === 'L') {
      longName = data.toString('utf8').replace(/\0+$/, '');
    } else if (type === '0' || type === '7') {
      files.push({ path: name, data: Buffer.from(data) });
    }
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}

/**
 * The files in a zip, as `{ path, data }`, read from its central directory.
 *
 * Stored and deflated entries — what every zip tool writes by default. Zip64
 * and encryption are refused by name rather than misread, and a symlink entry
 * is dropped like a directory.
 */
export function unzip(buffer) {
  let end = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 22 - 0xffff); i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  }
  if (end < 0) throw new InstallError('bad_archive', 'That is not a zip file.');
  const count = buffer.readUInt16LE(end + 10);
  let at = buffer.readUInt32LE(end + 16);
  if (count === 0xffff || at === 0xffffffff) throw new InstallError('bad_archive', 'Zip64 archives are not supported.');

  const files = [];
  // Everything inflated so far, against the unpacked limit (D538).
  let total = 0;
  if (count > LIMITS.unpackedFiles) throw new InstallError('too_large', `${count} files; the limit is ${LIMITS.unpackedFiles}.`);
  for (let n = 0; n < count; n += 1) {
    if (buffer.readUInt32LE(at) !== 0x02014b50) throw new InstallError('bad_archive', 'The zip directory is damaged.');
    const flags = buffer.readUInt16LE(at + 8);
    const method = buffer.readUInt16LE(at + 10);
    const compressed = buffer.readUInt32LE(at + 20);
    const nameLength = buffer.readUInt16LE(at + 28);
    const extraLength = buffer.readUInt16LE(at + 30);
    const commentLength = buffer.readUInt16LE(at + 32);
    const mode = buffer.readUInt32LE(at + 38) >>> 16;
    const local = buffer.readUInt32LE(at + 42);
    const name = buffer.subarray(at + 46, at + 46 + nameLength).toString('utf8');
    at += 46 + nameLength + extraLength + commentLength;

    if (name.endsWith('/')) continue;
    if ((mode & 0o170000) === 0o120000) continue;
    if (flags & 1) throw new InstallError('bad_archive', 'Encrypted zips are not supported.');
    const dataAt = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
    const raw = buffer.subarray(dataAt, dataAt + compressed);
    let data;
    const room = LIMITS.unpackedBytes - total;
    if (method === 0) data = Buffer.from(raw);
    else if (method === 8) {
      // Never past what is left of the limit, whatever the entry says it holds.
      try {
        data = inflateRawSync(raw, { maxOutputLength: Math.max(1, room) });
      } catch (err) {
        if (err?.code === 'ERR_BUFFER_TOO_LARGE' || err instanceof RangeError) unpackedTooBig();
        throw new InstallError('bad_archive', `"${name}" could not be unpacked: ${err?.message ?? err}`);
      }
    } else throw new InstallError('bad_archive', `"${name}" uses a compression this cannot read (${method}).`);
    total += data.length;
    if (total > LIMITS.unpackedBytes) unpackedTooBig();
    files.push({ path: name.replace(/\\/g, '/'), data });
  }
  return files;
}

/**
 * Write unpacked files under `root`, refusing any path that would land
 * outside it. `strip` drops leading folders — GitHub wraps a tarball in one
 * named after the commit.
 */
function writeFiles(files, root, { strip = 0 } = {}) {
  let written = 0;
  if (files.length > LIMITS.unpackedFiles) throw new InstallError('too_large', `${files.length} files; the limit is ${LIMITS.unpackedFiles}.`);
  for (const file of files) {
    const parts = file.path.split('/').filter((p) => p && p !== '.').slice(strip);
    if (parts.length === 0) continue;
    if (parts.some((p) => p === '..') || /^[a-zA-Z]:$/.test(parts[0])) {
      throw new InstallError('bad_archive', `"${file.path}" points outside the archive.`);
    }
    const target = resolve(root, ...parts);
    if (!target.startsWith(resolve(root) + sep)) {
      throw new InstallError('bad_archive', `"${file.path}" points outside the archive.`);
    }
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, file.data);
    written += 1;
  }
  return written;
}

/* ---------- finding and checking skills ---------- */

/** Every folder under `root` holding a `SKILL.md`. One found is not descended into. */
export function findSkillDirs(root, depth = LIMITS.depth) {
  const found = [];
  const walk = (dir, level) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    if (entries.some((e) => e.isFile() && e.name === 'SKILL.md')) {
      found.push(dir);
      return;
    }
    if (level >= depth) return;
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.isDirectory() && !SKIP_DIRS.has(entry.name)) walk(join(dir, entry.name), level + 1);
    }
  };
  walk(root, 0);
  return found;
}

/** A folder-safe id: lower case, `a-z0-9`, `-` and `_`, at most 64. */
export function skillId(text) {
  return String(text ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 64);
}

/** Size and file count of a folder, refusing links — a skill is files. */
function measure(dir) {
  let bytes = 0;
  let files = 0;
  const walk = (at) => {
    for (const name of readdirSync(at)) {
      const path = join(at, name);
      const stat = lstatSync(path);
      if (stat.isSymbolicLink()) throw new InstallError('bad_skill', `"${relative(dir, path)}" is a link; a skill is plain files.`);
      if (stat.isDirectory()) walk(path);
      else {
        bytes += stat.size;
        files += 1;
      }
    }
  };
  walk(dir);
  return { bytes, files };
}

/* ---------- the two steps ---------- */

const staged = new Map();

function sweep(now = Date.now()) {
  for (const [token, entry] of staged) {
    if (now - entry.at > LIMITS.stagedMs) {
      rmSync(entry.root, { recursive: true, force: true });
      staged.delete(token);
    }
  }
}

/**
 * Fetch and unpack a source, and say what is in it.
 *
 * `source` is one of `{ url }` (GitHub), `{ path }` (a folder or a `.zip` on
 * this machine) or `{ zip, name }` (a zip's bytes as base64, from an upload).
 * Returns a token for `commitSkills` and one entry per skill found, each with
 * its full text, or with `problem` saying why it cannot be installed.
 */
export async function stageSkills(source, { fetchImpl = globalThis.fetch, skills = new Map(), skillsDir = null } = {}) {
  sweep();
  const root = mkdtempSync(join(tmpdir(), 'aida-skill-'));
  try {
    let base = root;
    let label;
    let fallbackName = 'skill';

    if (typeof source?.url === 'string' && source.url.trim()) {
      const gh = parseGitHubUrl(source.url);
      if (!gh) throw new InstallError('bad_source', 'Only GitHub links are fetched: github.com/<owner>/<repo>, or a folder in one.');
      writeFiles(untar(gunzipCapped(await fetchGitHub(gh, fetchImpl))), root, { strip: 1 });
      base = gh.path ? join(root, ...gh.path.split('/')) : root;
      if (!existsSync(base)) throw new InstallError('not_found', `${gh.owner}/${gh.repo} has no folder ${gh.path}.`);
      label = { type: 'github', url: source.url.trim(), owner: gh.owner, repo: gh.repo, ref: gh.ref, path: gh.path || null };
      fallbackName = gh.path ? basename(gh.path) : gh.repo;
    } else if (typeof source?.path === 'string' && source.path.trim()) {
      const path = resolve(source.path.trim());
      let stat;
      try {
        stat = statSync(path);
      } catch {
        throw new InstallError('not_found', `Nothing at ${path}.`);
      }
      if (stat.isDirectory()) {
        // Measured before anything is copied (D538), and copied as measured.
        folderWithin(path);
        cpSync(path, root, { recursive: true, filter: (src) => !SKIP_DIRS.has(basename(src)) });
        label = { type: 'folder', path };
      } else if (/\.zip$/i.test(path)) {
        if (stat.size > LIMITS.archiveBytes) tooBig(stat.size);
        writeFiles(unzip(readFileSync(path)), root);
        label = { type: 'zip', path };
      } else {
        throw new InstallError('bad_source', 'A path must be a folder or a .zip file.');
      }
      fallbackName = basename(path).replace(/\.zip$/i, '');
    } else if (typeof source?.zip === 'string' && source.zip) {
      const bytes = Buffer.from(source.zip, 'base64');
      if (bytes.length > LIMITS.archiveBytes) tooBig(bytes.length);
      writeFiles(unzip(bytes), root);
      label = { type: 'zip', name: typeof source.name === 'string' ? source.name : null };
      fallbackName = typeof source.name === 'string' ? source.name.replace(/\.zip$/i, '') : 'skill';
    } else {
      throw new InstallError('bad_source', 'Give a GitHub link, a folder or zip path, or a zip file.');
    }

    const dirs = findSkillDirs(base);
    if (dirs.length === 0) throw new InstallError('no_skills', 'No SKILL.md was found in that source.');

    const taken = new Set();
    const found = dirs.map((dir) => {
      const own = dir === base ? fallbackName : basename(dir);
      const entry = { id: skillId(own), dir, problem: null };
      try {
        if (!entry.id) throw new InstallError('bad_skill', `"${own}" has no usable folder name.`);
        if (taken.has(entry.id)) throw new InstallError('bad_skill', `Two skills here are both "${entry.id}".`);
        taken.add(entry.id);
        const size = measure(dir);
        entry.bytes = size.bytes;
        entry.files = size.files;
        if (size.files > LIMITS.skillFiles) throw new InstallError('bad_skill', `${size.files} files; the limit is ${LIMITS.skillFiles}.`);
        if (size.bytes > LIMITS.skillBytes) throw new InstallError('bad_skill', `${mb(size.bytes)}; the limit is ${mb(LIMITS.skillBytes)}.`);
        // Read it the way it will be read once installed, so a folder the
        // loader would refuse is refused here, with the loader's reason.
        const probe = mkdtempSync(join(tmpdir(), 'aida-skill-probe-'));
        try {
          cpSync(dir, join(probe, entry.id), { recursive: true });
          writeFileSync(join(probe, entry.id, SOURCE_FILE), '{}');
          const { skills: read, broken } = loadSkills([{ dir: probe, kind: 'skill' }]);
          if (broken.has(entry.id)) throw new InstallError('bad_skill', broken.get(entry.id));
          const skill = read.get(entry.id);
          // The text as it will reach the model. `{{SKILL_DIR}}` was filled
          // with the probe's folder; shown with the one it will live in.
          const probeDir = join(probe, entry.id);
          const body = skillsDir ? skill.body.replaceAll(probeDir, join(skillsDir, entry.id)) : skill.body;
          Object.assign(entry, {
            name: skill.name,
            description: skill.description,
            body,
            surfaces: skill.surfaces,
            tools: skill.tools,
          });
          if (body.length > SKILL_CHAR_BUDGET) {
            throw new InstallError('bad_skill', `${body.length} characters; the limit is ${SKILL_CHAR_BUDGET}.`);
          }
        } finally {
          rmSync(probe, { recursive: true, force: true });
        }
        const existing = skills.get(entry.id);
        if (existing) {
          throw new InstallError('exists', existing.kind === 'capability'
            ? `"${entry.id}" is one of AIDA's capabilities.`
            : `"${entry.id}" is already installed; remove it first to replace it.`);
        }
      } catch (err) {
        entry.problem = err.message;
      }
      return entry;
    });

    const token = randomUUID();
    staged.set(token, { root, at: Date.now(), source: label, found });
    return {
      token,
      source: label,
      skills: found.map(({ dir, ...rest }) => rest),
    };
  } catch (err) {
    rmSync(root, { recursive: true, force: true });
    if (err instanceof InstallError) throw err;
    if (/incorrect header check|unexpected end of file/i.test(err.message)) {
      throw new InstallError('bad_archive', 'The download was not a readable archive.');
    }
    throw err;
  }
}

/**
 * Install what a preview showed: every skill in it with no problem, or the
 * ones named in `ids`. Copies, never fetches. The token is spent either way.
 */
export function commitSkills(token, { skillsDir, skills = new Map(), ids = null, now = new Date() } = {}) {
  sweep();
  const entry = staged.get(token);
  if (!entry) throw new InstallError('expired', 'That preview has expired; preview it again.');
  staged.delete(token);
  try {
    const wanted = entry.found.filter((s) => !s.problem && (!ids || ids.includes(s.id)));
    if (wanted.length === 0) throw new InstallError('no_skills', 'Nothing in that preview can be installed.');
    mkdirSync(skillsDir, { recursive: true });
    const installed = [];
    for (const skill of wanted) {
      const target = join(skillsDir, skill.id);
      // Checked again here: something may have taken the name since the preview.
      if (existsSync(target) || skills.has(skill.id)) {
        throw new InstallError('exists', `"${skill.id}" is already there; remove it first to replace it.`);
      }
    }
    for (const skill of wanted) {
      const target = join(skillsDir, skill.id);
      cpSync(skill.dir, target, { recursive: true });
      writeFileSync(join(target, SOURCE_FILE), `${JSON.stringify({
        ...entry.source,
        ...(skill.dir !== entry.root ? { folder: relative(entry.root, skill.dir).split(sep).join('/') } : {}),
        installedAt: now.toISOString(),
      }, null, 2)}\n`);
      installed.push(skill.id);
    }
    return installed;
  } finally {
    rmSync(entry.root, { recursive: true, force: true });
  }
}

/** Remove an installed skill. A shipped one — with no `SOURCE_FILE` — is refused. */
export function removeSkill(id, { skills = new Map() } = {}) {
  const skill = skills.get(id);
  if (!skill) throw new InstallError('not_found', `No skill "${id}".`);
  if (!skill.installed || !skill.dir || !existsSync(join(skill.dir, SOURCE_FILE))) {
    throw new InstallError('not_installed', `"${id}" ships with AIDA and cannot be removed here.`);
  }
  rmSync(skill.dir, { recursive: true, force: true });
}
