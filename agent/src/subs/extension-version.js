import { readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

const FALLBACK = { codex: '0.153.0', claude: '2.1.261' };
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

export function codexUserAgent(version = extensionVersion('codex')) {
  const os = { win32: 'windows', darwin: 'macos' }[process.platform] || process.platform;
  const arch = { x64: 'x86_64', arm64: 'aarch64' }[process.arch] || process.arch;
  return `codex/${version} (${os}-${arch})`;
}

export function claudeUserAgent({ auth = false } = {}) {
  const version = extensionVersion('claude');
  return auth ? `claude-code/${version}` : `claude-cli/${version} (external, sdk-cli)`;
}

