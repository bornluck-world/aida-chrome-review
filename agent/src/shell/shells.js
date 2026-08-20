/**
 * What a shell is, to AIDA.
 *
 * Everything above this file — the job registry, the runner, the tool, Flow —
 * used to say `powershell` and mean "the shell". That was true on Windows and
 * false everywhere else: on a machine with no `pwsh`, `resolvePowerShell()`
 * returns null and the whole privileged half of the product is dead, with
 * `/health` reporting `powershell: null` and the chat tool quietly absent.
 *
 * So a shell becomes a described thing rather than an assumption, in the same
 * shape the provider adapters already take ([D3](../../../PLAN.md), D72, D132):
 * a house contract that nobody's dialect owns, with one descriptor per shell.
 * A third shell is a new entry here and nothing else — which is the test of
 * whether this layer is paying for itself.
 *
 * **A descriptor answers five questions**, and they are the five things that
 * differed between PowerShell and bash once the assumption was pulled out:
 *
 *   1. which binaries to look for, and how to ask one its version
 *   2. what has to be said to the shell *before* the user's command, so that
 *      captured output is readable (encoding, colour, wrapping)
 *   3. how to invoke a command inline, and how to invoke a saved script
 *   4. what a saved script is called and what has to be at the top of it
 *   5. how a process tree is killed
 *
 * Nothing here knows about policy, approval, or jobs. A descriptor is a
 * statement about a shell, not about what AIDA will let it do.
 */

/**
 * Make PowerShell emit UTF-8.
 *
 * .NET defaults `Console.OutputEncoding` to the machine's ANSI/OEM code page
 * when stdout is **redirected**, which is always the case here — so PowerShell
 * encodes its output for a console nobody is looking at. Measured on both hosts
 * before this existed: `中文字 · café · 🚀` came back as `??? � caf� � ??`.
 *
 * Note the two failure modes are not the same. `café` survived as mangled bytes
 * and could in principle be re-decoded; `中文字` came back as literal `?` — the
 * encoder replaced what it could not represent, destroying the characters
 * before Node ever saw them. That is why this has to be fixed *in the child*
 * and cannot be patched by decoding differently on our side.
 *
 * `$OutputEncoding` is the separate setting governing what PowerShell sends
 * *to* native commands, and it is what makes `cmd /c echo …` round-trip too.
 *
 * Wrapped in try/catch because assigning `[Console]::OutputEncoding` can throw
 * when there is no console handle at all, and a shell that cannot set its
 * encoding must still run the command.
 */
const PS_UTF8_PREAMBLE =
  'try { $OutputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false) } catch { }';

/**
 * Everything a PowerShell whose output AIDA *captures* needs set.
 *
 * Beyond encoding, two things make captured output unreadable:
 *
 * `ANSI` keeps PowerShell 7's colour on. It would be simpler to turn it off
 * here with `PlainText`, and that is what this did first — but colour is
 * genuinely useful in the panel, which can render it, and once suppressed at
 * the source it cannot be recovered. So it is captured and stripped at the
 * edges that cannot use it: the `aida_result` the model reads, and the spilled
 * output file. Guarded because `$PSStyle` does not exist before 7.2, where
 * there is no colour to ask for anyway.
 *
 * The buffer width stops `Format-Table` wrapping at the 120 columns PowerShell
 * assumes when there is no console. A wide table wrapped its trailing columns
 * onto a second header block — `pageMenuOpened` split into `pageMenuOp` and
 * `ened` — which is worse than a long line, because the panel and the model
 * both wrap soft anyway. This is not applied to the visible host, whose console
 * is a real window someone is looking at.
 */
const PS_CAPTURE_PREAMBLE = [
  PS_UTF8_PREAMBLE,
  "try { if ($PSStyle) { $PSStyle.OutputRendering = 'ANSI' } } catch { }",
  'try { $Host.UI.RawUI.BufferSize = [Management.Automation.Host.Size]::new(500, 50) } catch { }',
].join('\n');

/** Single-quoted PowerShell literal — the only safe way to embed a path. */
const psPath = (value) => `'${String(value).replaceAll("'", "''")}'`;

/**
 * A UTF-8 BOM, and only PowerShell gets one.
 *
 * Windows PowerShell 5.1 reads a BOM-less file as the machine's ANSI code page,
 * so a script with any non-ASCII in it runs mangled. The BOM is what makes one
 * file readable to both 5.1 and modern PowerShell.
 *
 * **A shell script must never have one.** A BOM before `#!` means the kernel
 * does not see a shebang at all, and the file stops being directly runnable —
 * which is the whole point of keeping it ([D141](../../../SUMMARIZE.md#d141)).
 */
const BOM = '﻿';

/**
 * Bash needs no encoding preamble, and that asymmetry is worth stating rather
 * than leaving as an empty string somebody later "fixes".
 *
 * Bash does not transcode: it passes bytes from the command through to the
 * pipe unchanged, so UTF-8 arrives as UTF-8 with nothing asked for. The
 * runner's `StringDecoder` already handles a multi-byte character split across
 * two chunks, which is the only encoding problem left on this side.
 *
 * Colour is the reverse of PowerShell's problem. PowerShell colours by default
 * and had to be *stopped* from dropping it; nearly every Unix tool checks
 * `isatty` and drops colour on its own when writing to a pipe. There is no
 * general switch for that — it is per tool, `ls --color=always` and its
 * hundred cousins — so the two documented "force it anyway" variables are set
 * in the environment instead and everything else stays plain. That is honest
 * rather than complete: `CLICOLOR_FORCE` reaches BSD userland and `FORCE_COLOR`
 * reaches most Node tooling, and a tool that honours neither writes plain text
 * to a panel that renders plain text correctly.
 *
 * `COLUMNS` is the `BufferSize` line's counterpart, for the same reason: with
 * no terminal a tool guesses 80 and folds a wide table into an unreadable
 * second block. Set wide, and soft wrapping does the rest.
 */
const BASH_CAPTURE_ENV = {
  CLICOLOR_FORCE: '1',
  FORCE_COLOR: '1',
  COLUMNS: '500',
};

/**
 * @typedef {Object} ShellDescriptor
 * @property {string} id           stable identifier — the wire value, and the config value
 * @property {string} label        how it is written in prose and in the panel
 * @property {string[]} candidates binaries to probe, best first
 * @property {string[]} probeArgs  arguments that make it print its major version
 * @property {(stdout: string) => number|null} parseVersion
 * @property {string} scriptExtension
 * @property {(command: string) => string} scriptContents  what is written to that file
 * @property {number|null} scriptMode  file mode, or null to leave it to the umask
 * @property {(command: string) => string[]} commandArgs   argv to run a command inline
 * @property {(scriptPath: string) => string[]} scriptArgs argv to run a saved script
 * @property {Record<string,string>} captureEnv  environment additions for a captured run
 * @property {boolean} visibleConsole  whether a visible-window runner exists for it
 */

/** @type {ShellDescriptor} */
const powershell = {
  id: 'powershell',
  label: 'PowerShell',
  candidates: ['pwsh', 'powershell.exe', 'powershell'],
  probeArgs: ['-NoProfile', '-NonInteractive', '-Command', '$PSVersionTable.PSVersion.Major'],
  parseVersion(stdout) {
    const major = Number.parseInt(String(stdout).trim(), 10);
    return Number.isFinite(major) ? major : null;
  },
  scriptExtension: '.ps1',
  scriptContents: (command) => `${BOM}${command}`,
  scriptMode: null,

  /**
   * `-NoProfile` keeps the user's profile scripts out of the execution path.
   * `-NonInteractive` makes a prompt fail fast instead of hanging forever.
   */
  commandArgs: (command) => [
    '-NoProfile',
    '-NonInteractive',
    '-Command',
    `${PS_CAPTURE_PREAMBLE}\n${command}`,
  ],

  /**
   * Run a materialized script with the encoding preamble in front of it.
   *
   * `-File` cannot be used once a preamble is needed, and the preamble cannot
   * go *inside* the script: `param()`, `#Requires` and `[CmdletBinding()]` must
   * be the first statement in a file, so prepending would break any script that
   * uses them — and the file is meant to be exactly what the user approved.
   *
   * `exit $LASTEXITCODE` restores what `-File` does for a script that calls
   * `exit N`; without it an explicit exit code is flattened to 1. The one place
   * this differs from `-File` is a script whose last statement is a *native*
   * command that failed: `-File` reports 0 and this reports the native code.
   * That is the more useful answer — Flow derives ok/error from the exit code,
   * and a step whose last command failed is not a step that succeeded.
   */
  scriptArgs: (scriptPath) => [
    '-NoLogo',
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-Command',
    `${PS_CAPTURE_PREAMBLE}\n& ${psPath(scriptPath)}\nexit $LASTEXITCODE`,
  ],

  captureEnv: {},
  visibleConsole: true,
};

/** @type {ShellDescriptor} */
const bash = {
  id: 'bash',
  label: 'Bash',
  // `bash` first so a newer one on PATH wins over the system copy — macOS still
  // ships bash 3.2 at /bin/bash for licensing reasons, and Homebrew's 5.x is on
  // PATH ahead of it when installed.
  candidates: ['bash', '/bin/bash', '/usr/bin/bash', '/usr/local/bin/bash', '/opt/homebrew/bin/bash'],
  probeArgs: ['--noprofile', '--norc', '-c', 'printf %s "${BASH_VERSINFO[0]}"'],
  parseVersion(stdout) {
    const major = Number.parseInt(String(stdout).trim(), 10);
    return Number.isFinite(major) ? major : null;
  },
  scriptExtension: '.sh',

  /**
   * A shebang and no BOM.
   *
   * The shebang is not what runs the file — the invocation below names `bash`
   * explicitly, so the line is inert to AIDA. It is there for the person
   * reading the directory afterwards, which is the reason these files are kept
   * at all ([D141](../../../SUMMARIZE.md#d141)): a saved call should be runnable
   * as it stands, not only re-runnable by retyping it.
   *
   * `env bash` rather than a hardcoded `/bin/bash` for the same reason the
   * candidate list starts with a bare `bash`: on macOS the fixed path is 3.2.
   */
  scriptContents: (command) => (command.startsWith('#!') ? command : `#!/usr/bin/env bash\n${command}`),
  // Executable, so the file the user is invited to inspect is also one they can
  // run. Deliberately not group- or world-writable: it holds a command that was
  // approved to run on this machine.
  scriptMode: 0o755,

  /**
   * `--noprofile --norc` is `-NoProfile`: the user's `.bashrc` and
   * `.bash_profile` stay out of the execution path, so what runs is the command
   * and not the command plus whatever their dotfiles do. It also removes a
   * whole class of "works in my terminal, not in AIDA" — an alias defined in
   * `.bashrc` is not available here, deliberately, because a command that
   * depends on one is not reproducible.
   *
   * There is no `-NonInteractive` to pass and none is needed: `bash -c` is
   * already non-interactive, and the runner gives the child no stdin at all
   * (`stdio: ['ignore', …]`), so anything that tries to read a prompt gets EOF
   * immediately rather than hanging forever. That is the same guarantee,
   * arrived at from the other end.
   */
  commandArgs: (command) => ['--noprofile', '--norc', '-c', command],

  // No preamble wrapper: a saved script is handed over as a path and runs as
  // itself, which means the file that runs is byte-for-byte the file that was
  // approved. PowerShell cannot have that, and it is worth noticing which of
  // the two is the compromise.
  scriptArgs: (scriptPath) => ['--noprofile', '--norc', scriptPath],

  captureEnv: BASH_CAPTURE_ENV,

  // No visible-console runner. The Windows one is `Start-Process -WindowStyle
  // Normal` plus a `Read-Host` to hold the window open; the honest equivalent
  // here would be driving Terminal.app or an X terminal, which is a different
  // feature with its own failure modes rather than a flag on this one. A bash
  // job ignores `visible` instead of pretending, and `visibleFor()` below is
  // what callers ask so the difference stays legible.
  visibleConsole: false,
};

/** Every shell AIDA knows how to drive, in the order a machine is probed. */
export const SHELLS = { powershell, bash };

/** Ids only — for validation, enums, and anything that must not import a whole descriptor. */
export const SHELL_IDS = Object.keys(SHELLS);

export function shellById(id) {
  return SHELLS[id] ?? null;
}

/**
 * Which shell a machine should reach for when nobody said.
 *
 * Platform, not preference: on Windows PowerShell is the shell that is
 * definitely there and the one every existing skill, prompt and `.ps1` in this
 * repository is written for. Everywhere else it is bash, which is the shell
 * that is definitely there.
 *
 * This is only a *preference order*. What actually resolves is decided by what
 * is installed — a Windows machine with no PowerShell and a git-bash on PATH
 * gets bash, and says so.
 */
export function preferredShellOrder(platform = process.platform) {
  return platform === 'win32' ? ['powershell', 'bash'] : ['bash', 'powershell'];
}

/**
 * Whether a visible console is possible for this job, as opposed to requested.
 *
 * Kept as a function rather than read off the descriptor at each call site
 * because it is two conditions, not one: the shell must have a visible runner
 * *and* the platform must be the one it was written for. A bash job with
 * `visible: true` is not an error — the setting is a default that applies to
 * every job — it simply runs hidden, which is what it would have done anyway.
 */
export function visibleFor(shell, requested, platform = process.platform) {
  return Boolean(requested) && Boolean(shell?.visibleConsole) && platform === 'win32';
}

export { PS_CAPTURE_PREAMBLE, PS_UTF8_PREAMBLE, psPath };
