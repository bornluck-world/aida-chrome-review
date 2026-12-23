import { readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir, release } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

// The newest client captured on the wire (docs/user-agent-findings.md). Codex's
// is also the `client_version` the models list is asked with, and the backend
// picks its catalog by it: an old floor here is an old catalog on every
// machine without the extension installed (D316).
const FALLBACK = { codex: '0.180.0-alpha.5.1', claude: '2.1.357' };
const IDS = { codex: 'openai.chatgpt', claude: 'anthropic.claude-code' };
const cache = new Map();
const validVersion = (v) => typeof v === 'string' && /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(v);
const compare = (a, b) => {
  const x = a.split(/[.-]/).slice(0, 3).map(Number);
  const y = b.split(/[.-]/).slice(0, 3).map(Number);
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2] || Number(!a.includes('-')) - Number(!b.includes('-'));
};

/**
 * Every usable local install of one provider's extension, newest first.
 *
 * Split out of `extensionVersion` because the version is not the only thing
 * worth reading off a local install: the Claude extension also bundles the
 * OAuth client the sign-in has to present itself as, and that scrape needs the
 * same "which install counts" rules — obsolete entries skipped, a mismatched
 * `targetPlatform` skipped, publisher checked case-insensitively. Two copies of
 * those rules would drift, and the one that drifted would read a version out of
 * one install and a client id out of another.
 */
export function extensionInstalls(provider, {
  home = homedir(), env = process.env, platform = process.platform, arch = process.arch,
  roots = env.VSCODE_EXTENSIONS ? [env.VSCODE_EXTENSIONS] : [
    ...(env.VSCODE_PORTABLE ? [join(env.VSCODE_PORTABLE, 'extensions')] : []),
    join(home, '.vscode', 'extensions'), join(home, '.vscode-insiders', 'extensions'),
    join(home, '.vscode-server', 'extensions'), join(home, '.vscode-server-insiders', 'extensions'),
  ],
} = {}) {
  if (!IDS[provider]) throw new Error(`Unknown extension provider: ${provider}`);
  const candidates = [];
  for (const root of roots) {
    try {
      let obsolete = {};
      try { obsolete = JSON.parse(readFileSync(join(root, '.obsolete'), 'utf8')); } catch {}
      for (const entry of readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory() || !entry.name.startsWith(`${IDS[provider]}-`) || obsolete[entry.name]) continue;
        try {
          const path = join(root, entry.name);
          const pkg = JSON.parse(readFileSync(join(path, 'package.json'), 'utf8'));
          if (`${pkg.publisher}.${pkg.name}`.toLowerCase() !== IDS[provider] || !validVersion(pkg.version)) continue;
          const target = pkg.__metadata?.targetPlatform;
          if (target && target !== 'undefined' && target !== 'universal' && target !== `${platform}-${arch}`) continue;
          candidates.push({ path, version: pkg.version });
        } catch { /* Incomplete extension update: try another install. */ }
      }
    } catch { /* VS Code need not be installed. */ }
  }
  candidates.sort((a, b) => compare(b.version, a.version));
  return candidates;
}

/** Read local VS Code installs, not marketplace versions. Re-scan so updates are
 * picked up without restarting AIDA; only binary --version results are cached.
 * Codex's marketplace version is NOT the bundled protocol client's version.
 */
export function extensionVersion(provider, {
  platform = process.platform, arch = process.arch, run = execFileSync, ...scan
} = {}) {
  for (const candidate of extensionInstalls(provider, { platform, arch, ...scan })) {
    if (provider === 'claude') return candidate.version;
    const os = { win32: 'windows', darwin: 'macos', linux: 'linux' }[platform];
    const cpu = { x64: 'x86_64', arm64: 'aarch64' }[arch];
    if (!os || !cpu) continue;
    const binary = join(candidate.path, 'bin', `${os}-${cpu}`, platform === 'win32' ? 'codex.exe' : 'codex');
    try {
      const stat = statSync(binary);
      const key = `${binary}:${stat.mtimeMs}:${stat.size}`;
      if (run === execFileSync && cache.has(key)) return cache.get(key);
      const output = String(run(binary, ['--version'], { encoding: 'utf8', timeout: 3000, windowsHide: true, maxBuffer: 4096 }));
      const version = output.trim().match(/^codex(?:-cli)?\s+(\d+\.\d+\.\d+(?:-[\w.-]+)?)$/)?.[1];
      if (!validVersion(version)) continue;
      if (run === execFileSync) { cache.clear(); cache.set(key, version); }
      return version;
    } catch { /* Missing/unusable bundled client: retain compatibility fallback. */ }
  }
  return FALLBACK[provider];
}

/** VS Code identity observed in live responses traffic. Missing metadata is omitted. */
export function vscodeVersion({ env = process.env, platform = process.platform, paths } = {}) {
  const candidates = paths ?? [
    env.VSCODE_APP_ROOT && join(env.VSCODE_APP_ROOT, 'package.json'),
    platform === 'win32' && env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Programs', 'Microsoft VS Code', 'resources', 'app', 'package.json'),
    platform === 'win32' && env.ProgramFiles && join(env.ProgramFiles, 'Microsoft VS Code', 'resources', 'app', 'package.json'),
    platform === 'darwin' && '/Applications/Visual Studio Code.app/Contents/Resources/app/package.json',
    platform === 'darwin' && join(homedir(), 'Applications/Visual Studio Code.app/Contents/Resources/app/package.json'),
    platform === 'linux' && '/usr/share/code/resources/app/package.json',
    platform === 'linux' && '/usr/lib/code/resources/app/package.json',
  ].filter(Boolean);
  if (!paths && platform === 'win32') {
    for (const root of [env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Programs', 'Microsoft VS Code'), env.ProgramFiles && join(env.ProgramFiles, 'Microsoft VS Code')].filter(Boolean)) {
      try {
        const dirs = readdirSync(root, { withFileTypes: true }).filter(e => e.isDirectory() && /^[a-f0-9]{8,40}$/i.test(e.name));
        dirs.sort((a, b) => statSync(join(root, b.name)).mtimeMs - statSync(join(root, a.name)).mtimeMs);
        for (const dir of dirs) candidates.push(join(root, dir.name, 'resources', 'app', 'package.json'));
      } catch {}
    }
  }
  for (const path of candidates) {
    try { const v = JSON.parse(readFileSync(path, 'utf8')).version; if (validVersion(v)) return v; } catch {}
  }
  return null;
}

/**
 * The OS version Codex names: on a Mac the macOS version (`15.7.9`), not the
 * Darwin kernel's that `os.release()` gives (`24.6.0`) — captured 2026-11-26
 * (D494). Elsewhere `os.release()`, which is what Windows was captured with.
 */
export function osVersion({ platform = process.platform, read = readFileSync } = {}) {
  if (platform === 'darwin') {
    try {
      const plist = read('/System/Library/CoreServices/SystemVersion.plist', 'utf8');
      const found = /<key>ProductVersion<\/key>\s*<string>(\d+(?:\.\d+){0,2})<\/string>/.exec(plist);
      if (found) return found[1];
    } catch {}
  }
  return release();
}

/**
 * The Codex client's identity, as the bundled CLI writes it.
 *
 * The segment after the platform is the terminal the CLI thinks it runs in.
 * Launched by the VS Code extension it has said `unknown` since 0.155 (captures
 * of 2026-09-24 and 2026-10-06); 0.153 said `vscode/<editor version>`. So it is
 * `unknown` unless an editor version is passed, which only the older shape's
 * test does (D275).
 */
export function codexUserAgent(version = extensionVersion('codex'), {
  platform = process.platform, arch = process.arch, osRelease = osVersion({ platform }),
  editorVersion = null, extensionPackageVersion = extensionInstalls('codex')[0]?.version,
  includeExtension = true,
} = {}) {
  const os = { win32: 'Windows', darwin: 'Mac OS', linux: 'Linux' }[platform] || platform;
  const cpu = { x64: 'x86_64', arm64: 'aarch64' }[arch] || arch;
  const terminal = editorVersion ? `vscode/${editorVersion}` : 'unknown';
  const extension = includeExtension && extensionPackageVersion ? ` (VS Code; ${extensionPackageVersion})` : '';
  return `codex_vscode/${version} (${os} ${osRelease}; ${cpu}) ${terminal}${extension}`;
}

export function claudeUserAgent({ auth = false, config = {}, ...scan } = {}) {
  const installs = extensionInstalls('claude', scan);
  if (!installs.length) {
    // Preserve the whole captured identity, not just its version. Refresh must
    // not overwrite a configured fallback with an obsolete compiled client.
    const field = auth ? 'authUserAgent' : 'userAgent';
    const stated = config.subs?.claude?.[field];
    if (typeof stated === 'string' && /^[\x20-\x7E]+$/.test(stated.trim())) return stated.trim();
    return auth ? 'axios/1.15.2'
      : 'claude-cli/2.1.357 (external, claude-vscode, agent-sdk/0.3.357)';
  }
  const version = installs[0].version;
  // The profile request goes out through the bundle's axios, whose own default
  // header names axios and its version — not the client. Read the version from
  // the bundle: the minified name it is kept under changes with every build,
  // so it is found through the header line that uses it (D275).
  if (auth) {
    for (const candidate of installs) {
      if (candidate.version !== version) continue;
      try {
        const source = readFileSync(join(candidate.path, 'extension.js'), 'utf8');
        const name = source.match(/"axios\/"\+([\w$]+)/)?.[1];
        const escaped = name?.replace(/\$/g, '\\$');
        const axios = name && source.match(new RegExp(`[^\\w$]${escaped}="(\\d+\\.\\d+\\.\\d+)"`))?.[1];
        if (axios) return `axios/${axios}`;
        const literal = source.match(/["']axios\/(\d+\.\d+\.\d+)["']/)?.[1];
        if (literal) return `axios/${literal}`;
      } catch { /* Unreadable bundle: the captured version below. */ }
    }
    return 'axios/1.15.2';
  }
  let sdk = '';
  for (const candidate of installs) {
    if (candidate.version !== version) continue;
    try {
      const source = readFileSync(join(candidate.path, 'extension.js'), 'utf8');
      const match = source.match(/CLAUDE_AGENT_SDK_VERSION\s*=\s*["'](\d+\.\d+\.\d+)["']/);
      if (match) { sdk = `, agent-sdk/${match[1]}`; break; }
    } catch { /* No SDK metadata: do not invent a version. */ }
  }
  return `claude-cli/${version} (external, claude-vscode${sdk})`;
}

