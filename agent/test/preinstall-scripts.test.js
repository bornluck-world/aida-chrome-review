import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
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
  const to = mac.indexOf('\n# --- summary');
  assert.ok(from > 0 && to > from, 'the agy step is in install-mac.sh before the summary');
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
  const out = execFileSync('bash', ['-c', `${stubs}\n${mac.slice(from, to)}\necho "exit-ok"`], {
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
  assert.match(mac, /^# Code, the Codex extension for VS Code, and Google's Antigravity CLI \(agy\)\.$/m);
  assert.match(mac, /^# {3}agy {6}Google's own installer, as Google publishes it/m);
  assert.match(mac, /if AGY="\$\(find_agy\)"; then printf ' {2}%-8s %s\\n' "agy" "\$\(agy_version "\$AGY"\)"; fi/);
  // --help prints the whole header, now three lines longer.
  const header = mac.split('\n').slice(1, 26).join('\n');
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
