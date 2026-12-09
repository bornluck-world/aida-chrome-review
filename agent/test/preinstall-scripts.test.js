import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * D523: the pre-installation scripts install the Visual C++ runtime on
 * Windows (the local llama models need it) and Google's Antigravity CLI
 * (`agy`) on both — each only where it is missing, with `--dry-run` /
 * `-DryRun` changing nothing.
 */
const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const mac = read('../../pre-installation/install-mac.sh');
const win = read('../../pre-installation/install-windows.ps1');

/**
 * The bash these run in. On Windows, Git's own: the scripts' PATH here is
 * `/usr/bin:/bin`, which Windows cannot look bash up in, and the bash.exe that
 * System32 may hold is WSL's.
 */
const GIT_BASH = 'C:\\Program Files\\Git\\bin\\bash.exe';
const BASH = process.platform === 'win32' && existsSync(GIT_BASH) ? GIT_BASH : 'bash';
/** A path as that bash names it: `C:/x` is `/c/x` there, and GNU tar takes `C:` for a host. */
const posix = (path) => path.replace(/^([A-Za-z]):\//, (_, drive) => `/${drive.toLowerCase()}/`);

/** The macOS script's agy step, run in bash with its helpers stood in. */
function agyStep(t, { dryRun = false, installed = null, installer = null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'aida-preinstall-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const home = join(dir, 'home');
  const work = join(dir, 'work');
  mkdirSync(home);
  mkdirSync(work);
  if (installed) {
    mkdirSync(join(home, '.gemini', 'bin'), { recursive: true });
    writeFileSync(join(home, '.gemini', 'bin', 'agy'), '#!/bin/sh\n');
    chmodSync(join(home, '.gemini', 'bin', 'agy'), 0o755);
    writeFileSync(join(home, '.gemini', 'bin', 'agy.version.json'), JSON.stringify({ version: installed }));
  }
  const fetched = join(dir, 'fetched.txt');
  // What Google's installer would be: a file the stand-in fetch copies.
  const prepared = join(dir, 'installer.sh');
  if (installer !== null) writeFileSync(prepared, installer);
  const from = mac.indexOf('AGY_INSTALLER=');
  const to = mac.indexOf('\n# --- Cloudflare Tunnel client');
  assert.ok(from > 0 && to > from, 'the agy step is in install-mac.sh before the cloudflared step');
  const stubs = [
    'set -euo pipefail',
    `DRY_RUN=${dryRun ? 1 : 0}`,
    `WORK=${JSON.stringify(work)}`,
    'say()  { printf "==> %s\\n" "$*"; }',
    'ok()   { printf "ok %s\\n" "$*"; }',
    'warn() { printf "warn %s\\n" "$*"; }',
    `json() { "${process.execPath}" -e 'const d = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); console.log(eval(process.argv[2]))' "$1" "$2"; }`,
    // fetch: note the URL, and hand back the installer the test describes.
    `fetch() { printf '%s\\n' "$1" >> ${JSON.stringify(fetched)}; ${installer === null ? 'return 1' : `cp ${JSON.stringify(prepared)} "$2"`}; }`,
  ].join('\n');
  const out = execFileSync(BASH, ['-c', `${stubs}\n${mac.slice(from, to)}\necho "exit-ok"`], {
    encoding: 'utf8',
    env: { HOME: home, PATH: '/usr/bin:/bin' },
  });
  return { out, fetched: existsSync(fetched) ? readFileSync(fetched, 'utf8').trim().split('\n') : [], home };
}

test('install-mac.sh: agy found is only reported, with its version', (t) => {
  const { out, fetched } = agyStep(t, { installed: '1.5.21' });
  assert.match(out, /^==> Google Antigravity CLI \(agy\)$/m);
  assert.match(out, /^ok already installed: agy 1\.5\.21 {2}\(.*\/\.gemini\/bin\/agy\)$/m);
  assert.deepEqual(fetched, [], 'nothing downloaded');
});

test('install-mac.sh: --dry-run says the installer line and runs nothing', (t) => {
  const { out, fetched } = agyStep(t, { dryRun: true });
  assert.match(out, /^ {2}would run: curl -fsSL https:\/\/antigravity\.google\/cli\/install\.sh \| bash$/m);
  assert.deepEqual(fetched, []);
});

test("install-mac.sh: agy missing runs Google's installer, and a failure is said without stopping the script", (t) => {
  const made = agyStep(t, { installer: 'mkdir -p "$HOME/.gemini/bin"; printf "#!/bin/sh\\n" > "$HOME/.gemini/bin/agy"; chmod 755 "$HOME/.gemini/bin/agy"; printf \'{"version":"1.6.0"}\' > "$HOME/.gemini/bin/agy.version.json"\n' });
  assert.deepEqual(made.fetched, ['https://antigravity.google/cli/install.sh']);
  assert.match(made.out, /^ok agy 1\.6\.0 {2}\(/m);
  assert.match(made.out, /exit-ok/);

  const failed = agyStep(t, { installer: 'exit 3\n' });
  assert.match(failed.out, /^warn Google's agy installer failed\. Run it yourself: curl -fsSL https:\/\/antigravity\.google\/cli\/install\.sh \| bash$/m);
  assert.match(failed.out, /exit-ok/, 'the script goes on');

  const unreachable = agyStep(t, { installer: null });
  assert.match(unreachable.out, /^warn Google's agy installer failed/m);
  assert.match(unreachable.out, /exit-ok/);
});

test('install-mac.sh: the header and the summary name agy', () => {
  assert.match(mac, /^# Code, the Codex extension for VS Code, Google's Antigravity CLI \(agy\), and$/m);
  assert.match(mac, /^# {3}agy {6}Google's own installer, as Google publishes it/m);
  assert.match(mac, /if AGY="\$\(find_agy\)"; then printf ' {2}%-8s %s\\n' "agy" "\$\(agy_version "\$AGY"\)"; fi/);
  // --help prints the whole header, two lines longer again for cloudflared.
  assert.match(mac, /-h\|--help\) sed -n '2,28p' "\$0"/);
  const header = mac.split('\n').slice(1, 28).join('\n');
  assert.match(header, /--dry-run {2}say what it would do, change nothing/);
});

test('install-windows.ps1: the Visual C++ runtime, read from the registry, installed by winget only when missing', () => {
  const node = win.indexOf("Say 'Node.js'");
  const vc = win.indexOf("Say 'Visual C++ Redistributable (x64)'");
  const python = win.indexOf("Say 'Python'");
  assert.ok(node > 0 && vc > node && (python < 0 || vc < python) && vc < win.indexOf('# --- Python'), 'after Node.js, before Python');
  assert.match(win, /Get-ItemProperty -LiteralPath 'HKLM:\\SOFTWARE\\Microsoft\\VisualStudio\\14\.0\\VC\\Runtimes\\x64'/);
  assert.match(win, /if \(\$key -and \$key\.Installed -eq 1\) \{ return \[string\]\$key\.Version \}/);
  assert.match(win, /if \(\$vc\) \{ Ok "already installed: \$vc" \}\nelse \{\n\s+Install-WithWinget -Id 'Microsoft\.VCRedist\.2015\+\.x64'/);
  // -DryRun goes through Install-WithWinget, which only says what it would run.
  assert.match(win, /if \(\$DryRun\) \{ Write-Host " {2}would run: winget install --id \$Id --exact"; return \}/);
  assert.match(win, /VC\+\+ {5}Microsoft\.VCRedist\.2015\+\.x64/);
});

test("install-windows.ps1: agy found is only reported; missing, Google's line runs, and -DryRun only says it", () => {
  const step = win.slice(win.indexOf("$AgyInstaller = 'https://antigravity.google/cli/install.ps1'"), win.indexOf('# --- summary'));
  assert.ok(step.length > 100, 'the agy step is before the summary');
  assert.match(step, /Join-Path \$HOME '\.gemini\\bin\\agy\.exe'/);
  assert.match(step, /Join-Path \$env:LOCALAPPDATA 'agy\\bin\\agy\.exe'/);
  assert.match(step, /return \(Have 'agy'\)/);
  assert.match(step, /if \(\$agy\) \{ Ok "already installed: agy \$\(Get-AgyVersion \$agy\) {2}\(\$agy\)" \}\nelseif \(\$DryRun\) \{ Write-Host " {2}would run: irm \$AgyInstaller \| iex" \}/);
  assert.match(step, /try \{\n\s+Invoke-RestMethod \$AgyInstaller \| Invoke-Expression\n\s+Update-PathFromRegistry/);
  assert.match(step, /\} catch \{\n\s+Warn "Google's agy installer failed/, 'a failure is said, and the script goes on');
  assert.match(win, /if \(\$agy\) \{ Write-Host \("  \{0,-8\} \{1\}" -f 'agy', \(Get-AgyVersion \$agy\)\) \}/);
  assert.match(win, /agy {6}Google's own installer, as Google publishes it:\n\s+irm https:\/\/antigravity\.google\/cli\/install\.ps1 \| iex/);
});

/**
 * D616: cloudflared, which Manage → MCP's tunnels run (D613). macOS takes
 * Cloudflare's GitHub release, the .tgz for its architecture, checked against
 * the SHA-256 GitHub lists; Windows takes winget's Cloudflare.cloudflared.
 * Optional on both: a failure is said and the script goes on.
 */
function cloudflaredStep(t, { dryRun = false, installed = false, release = 'ok', tamper = false } = {}) {
  // Forward slashes: these paths are written into the bash script itself.
  const dir = mkdtempSync(join(tmpdir(), 'aida-preinstall-cf-')).replaceAll('\\', '/');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const work = `${dir}/work`;
  const bin = `${dir}/bin`;
  const brew = `${dir}/brew`;
  for (const d of [work, bin, brew]) mkdirSync(d);
  const fake = '#!/bin/sh\necho "cloudflared version 2026.12.0 (built 2026-12-01)"\n';
  if (installed) {
    writeFileSync(join(brew, 'cloudflared'), fake);
    chmodSync(join(brew, 'cloudflared'), 0o755);
  }
  // Cloudflare's .tgz: the one binary, at its top.
  const pack = `${dir}/pack`;
  mkdirSync(pack);
  writeFileSync(join(pack, 'cloudflared'), fake);
  execFileSync(BASH, ['-c', 'tar -czf cloudflared-darwin-arm64.tgz -C pack cloudflared'], { cwd: dir, env: { PATH: '/usr/bin:/bin' } });
  const tgz = `${dir}/cloudflared-darwin-arm64.tgz`;
  const sha = createHash('sha256').update(readFileSync(tgz)).digest('hex');
  const assets = [
    { name: 'cloudflared-darwin-amd64.tgz', browser_download_url: 'https://example.test/amd64.tgz', digest: `sha256:${'0'.repeat(64)}` },
    { name: 'cloudflared-darwin-arm64.tgz', browser_download_url: 'https://example.test/arm64.tgz', digest: `sha256:${tamper ? 'f'.repeat(64) : sha}` },
  ];
  writeFileSync(`${dir}/release.json`, JSON.stringify({ tag_name: '2026.12.0', assets }));
  const fetched = `${dir}/fetched.txt`;
  const from = mac.indexOf('CLOUDFLARED_RELEASE=');
  const to = mac.indexOf('\n# --- summary');
  assert.ok(from > 0 && to > from, 'the cloudflared step is in install-mac.sh before the summary');
  const stubs = [
    'set -euo pipefail',
    `DRY_RUN=${dryRun ? 1 : 0}`,
    `WORK=${JSON.stringify(posix(work))}`,
    `BIN=${JSON.stringify(posix(bin))}`,
    'say()  { printf "==> %s\\n" "$*"; }',
    'ok()   { printf "ok %s\\n" "$*"; }',
    'warn() { printf "warn %s\\n" "$*"; }',
    'die()  { printf "die %s\\n" "$*"; exit 1; }',
    'version_of() { "$@" --version 2>&1 | head -1; }',
    'uname() { echo arm64; }',
    'codesign() { printf "codesign %s\\n" "$*"; }',
    'sudo() { "$@"; }',
    'need_bin_dir() { :; }',
    'shasum() { sha256sum "$3"; }',
    mac.slice(mac.indexOf('verify_sha256() {'), mac.indexOf('need_bin_dir() {')),
    `json() { "${process.execPath}" -e 'const d = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); const out = eval(process.argv[2]); if (!out) process.exit(1); console.log(out)' "$1" "$2"; }`,
    `fetch() { printf '%s\\n' "$1" >> ${JSON.stringify(posix(fetched))}; case "$1" in`,
    `  *releases/latest) ${release === 'ok' ? `cp ${JSON.stringify(posix(`${dir}/release.json`))} "$2"` : 'return 1'} ;;`,
    `  *arm64.tgz) cp ${JSON.stringify(posix(tgz))} "$2" ;;`,
    '  *) return 1 ;; esac; }',
  ].join('\n');
  const script = `${stubs}\n${mac.slice(from, to).replaceAll('/opt/homebrew/bin/cloudflared', `${posix(brew)}/cloudflared`).replaceAll('/usr/local/bin/cloudflared', `${posix(bin)}/cloudflared`)}\necho "exit-ok"`;
  let out;
  try {
    out = execFileSync(BASH, ['-c', script], { encoding: 'utf8', env: { HOME: dir, PATH: '/usr/bin:/bin' }, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (err) {
    out = `${err.stdout}${err.stderr}`;
  }
  return { out, fetched: existsSync(fetched) ? readFileSync(fetched, 'utf8').trim().split('\n') : [], bin };
}

test('install-mac.sh: cloudflared found is only reported, with its version', (t) => {
  const { out, fetched } = cloudflaredStep(t, { installed: true });
  assert.match(out, /^==> Cloudflare Tunnel client \(cloudflared\)$/m);
  assert.match(out, /^ok already installed: cloudflared version 2026\.12\.0 \(built 2026-12-01\) {2}\(.*\/brew\/cloudflared\)$/m);
  assert.deepEqual(fetched, [], 'nothing downloaded');
});

test("install-mac.sh: cloudflared missing comes from Cloudflare's release, checked, signed, into /usr/local/bin", (t) => {
  const { out, fetched, bin } = cloudflaredStep(t);
  assert.deepEqual(fetched, ['https://api.github.com/repos/cloudflare/cloudflared/releases/latest', 'https://example.test/arm64.tgz']);
  assert.match(out, /^ok cloudflared-darwin-arm64\.tgz \(2026\.12\.0\)$/m);
  assert.match(out, /^ok checksum verified$/m);
  assert.match(out, /^codesign --verify .*\/cloudflared\/cloudflared$/m);
  assert.match(out, /^ok cloudflared version 2026\.12\.0/m);
  assert.ok(existsSync(join(bin, 'cloudflared')));
  assert.match(out, /exit-ok/);
});

test('install-mac.sh: cloudflared --dry-run reads the release and installs nothing', (t) => {
  const { out, fetched, bin } = cloudflaredStep(t, { dryRun: true });
  assert.deepEqual(fetched, ['https://api.github.com/repos/cloudflare/cloudflared/releases/latest']);
  assert.match(out, /^ {2}would install to .*\/bin\/cloudflared$/m);
  assert.ok(!existsSync(join(bin, 'cloudflared')));
});

test('install-mac.sh: cloudflared unreachable is said and the script goes on; a wrong checksum stops it', (t) => {
  const unreachable = cloudflaredStep(t, { release: 'down' });
  assert.match(unreachable.out, /^warn Cloudflare's release could not be read\. Install it yourself: brew install cloudflared$/m);
  assert.match(unreachable.out, /exit-ok/);

  const tampered = cloudflaredStep(t, { tamper: true });
  assert.match(tampered.out, /die Checksum mismatch for cloudflared-darwin-arm64\.tgz/);
  assert.doesNotMatch(tampered.out, /exit-ok/);
  assert.ok(!existsSync(join(tampered.bin, 'cloudflared')));
});

test('install-mac.sh: the header and the summary name cloudflared', () => {
  assert.match(mac, /^# Cloudflare's tunnel client \(cloudflared\)\.$/m);
  assert.match(mac, /^# {3}cloudflared {2}Cloudflare's GitHub release, the darwin \.tgz/m);
  assert.match(mac, /if CLOUDFLARED="\$\(find_cloudflared\)"; then printf ' {2}%-8s %s\\n' "cloudflared"/);
});

test('install-windows.ps1: cloudflared from winget, found where AIDA looks, and a failure only warns', () => {
  const step = win.slice(win.indexOf('function Find-Cloudflared'), win.indexOf('# --- summary'));
  assert.ok(step.length > 100 && win.indexOf("Say 'Google Antigravity CLI (agy)'") < win.indexOf('function Find-Cloudflared'), 'after agy, before the summary');
  assert.match(step, /\$found = Have 'cloudflared'/);
  assert.match(step, /Join-Path \$\{env:ProgramFiles\(x86\)\} 'cloudflared\\cloudflared\.exe'/);
  assert.match(step, /Join-Path \$env:ProgramFiles 'cloudflared\\cloudflared\.exe'/);
  assert.match(step, /Join-Path \$env:LOCALAPPDATA 'Microsoft\\WinGet\\Links\\cloudflared\.exe'/);
  assert.match(step, /Install-WithWinget -Id 'Cloudflare\.cloudflared' -Label 'cloudflared' -Optional/);
  assert.match(win, /param\(\[string\]\$Id, \[string\]\$Label, \[switch\]\$Optional\)/);
  assert.match(win, /if \(\$Optional\) \{ Warn "winget could not install \$Label \(exit \$code\)\. Run it yourself: winget install --id \$Id"; return \}\n\s+Die "winget could not install/);
  assert.match(win, /if \(\$cloudflared\) \{ Write-Host \("  \{0,-8\} \{1\}" -f 'cloudflared', \(Get-VersionLine \$cloudflared\)\) \}/);
  assert.match(win, /cloudflared {2}Cloudflare\.cloudflared/);
});

test('install-windows.ps1: no program has stderr redirected outside Invoke-Native, which keeps Stop from ending the script on it', () => {
  // Windows PowerShell 5.1 + 'Stop': a redirected stderr line is a terminating
  // error. code.cmd's crashpad warning stopped the run at the Codex step.
  const body = win.slice(win.indexOf('function Invoke-Native'));
  const fn = body.slice(0, body.indexOf('\n}\n') + 3);
  assert.match(fn, /\$ErrorActionPreference = 'Continue'/);
  const code = (text) => text.replace(/<#[\s\S]*?#>/g, '').split('\n').filter((line) => !/^\s*#/.test(line));
  const redirected = (text) => code(text).filter((line) => /\s2>/.test(line));
  assert.deepEqual(redirected(win.replace(fn, '')), []);
  // The check itself: the line that stopped the run would be caught.
  assert.equal(redirected(`} elseif ((& $code --list-extensions 2>$null) -contains $CodexExtension) {`).length, 1);
  assert.match(win, /\(Invoke-Native \$code @\('--list-extensions'\)\) -contains \$CodexExtension/);
  assert.match(win, /Invoke-Native \$code @\('--install-extension', \$CodexExtension, '--force'\) -Merge/);
});
