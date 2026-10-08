import { spawn } from 'node:child_process';

import { log } from '../logger.js';

/**
 * Keep the machine awake from the agent, without a browser.
 *
 * The hold used to be `chrome.power`, asked for over the bridge
 * ([D57](../../../SUMMARIZE.md#d57)) and from the chat port's keepalive
 * ([D146](../../../SUMMARIZE.md#d146)). That was right while every run needed a
 * browser attached. It stopped being enough the moment a turn could outlive
 * Chrome: the run carries on, the machine sleeps under it, and the only record
 * is a turn that stopped at 3am for no stated reason.
 *
 * So this is the agent's own. One child process per hold, because on all three
 * platforms the mechanism is *held by a living process* rather than set as a
 * flag — which is the property that makes it safe: kill the agent, lose the
 * child, and the machine is free again. Nothing can leak a permanent hold.
 *
 * **Two levels: `system` and `display`** (D302). Each holder asks for one, and
 * the machine is held at the strongest anyone wants. A running turn — a chat
 * turn, a scheduled one, an API one — and a scheduled command waiting on its
 * approval want the screen on; anything else wants only the machine up. A
 * turn parked on an approval nobody is reading drops to `system`: a screen
 * lit all night for a question nobody is there to answer is the intrusion
 * this used to refuse outright.
 */

export const LEVELS = ['system', 'display'];

/**
 * How the hold is taken, per platform.
 *
 * macOS and Linux have a purpose-built binary each and cost nothing to explain.
 * Windows does not: there is no non-P/Invoke way to reach
 * `SetThreadExecutionState`, and P/Invoke in a PowerShell script is exactly the
 * shape [D135](../../../SUMMARIZE.md#d135) had to strip out of `capture.ps1`
 * after Defender matched it as `HackTool:PowerShell/EmpireGetScreenshot.B`.
 *
 * That was a *screenshot* signature and this is not a screenshot, so it may
 * well pass — but "may well" is not the standard this repo holds itself to.
 * The Windows arm is therefore treated as unproven until it has been run on a
 * machine with Defender on, and `unavailable` is a first-class answer with a
 * reason attached rather than a silent failure.
 */
// ES_CONTINUOUS (0x80000000) | ES_SYSTEM_REQUIRED (0x00000001), and for
// `display` ES_DISPLAY_REQUIRED (0x00000002) as well.
const WINDOWS_FLAGS = { system: 2147483649, display: 2147483651 };

export function windowsScript(level = 'system') {
  return [
    '$ErrorActionPreference = "Stop"',
    // Continuous makes it stick until this thread says otherwise or the process exits.
    'Add-Type -Name Awake -Namespace Aida -MemberDefinition \'[DllImport("kernel32.dll", SetLastError=true)] public static extern uint SetThreadExecutionState(uint esFlags);\'',
    `if ([Aida.Awake]::SetThreadExecutionState(${WINDOWS_FLAGS[level]}) -eq 0) { exit 1 }`,
    'Write-Output "held"',
    // Held for as long as this process lives. The parent kills it to release.
    'while ($true) { Start-Sleep -Seconds 3600 }',
  ].join('; ');
}

export const WINDOWS_SCRIPT = windowsScript('system');

export function mechanismFor(platform, level = 'system') {
  const display = level === 'display';
  if (platform === 'darwin') {
    // `-s` prevents system sleep on AC power, which is the case a long run is;
    // `-d` keeps the display from sleeping too.
    return { command: 'caffeinate', args: display ? ['-d', '-s'] : ['-s'], name: 'caffeinate' };
  }
  if (platform === 'linux') {
    // `idle` is what blanks the screen as well as what idles the machine, so
    // both levels inhibit it; the reason says which was asked for.
    return {
      command: 'systemd-inhibit',
      args: ['--what=idle:sleep', '--who=AIDA', `--why=${display ? 'AIDA is running, screen kept on' : 'A chat turn is running'}`, '--mode=block', 'sleep', 'infinity'],
      name: 'systemd-inhibit',
    };
  }
  if (platform === 'win32') {
    return {
      command: 'powershell',
      args: ['-NoProfile', '-NonInteractive', '-Command', windowsScript(level)],
      name: 'SetThreadExecutionState',
    };
  }
  return null;
}

/**
 * @param {object} [options]
 * @param {NodeJS.Platform} [options.platform]
 * @param {typeof spawn} [options.spawnFn] injected so the contract can be
 *   driven in a test without keeping the developer's laptop awake.
 */
export function createKeepAwake({ platform = process.platform, spawnFn = spawn } = {}) {
  /**
   * Who wants the machine up, by name.
   *
   * Counted rather than a boolean because two turns — or a turn and a Flow run
   * — may want it at once, and the first one to finish must not release it out
   * from under the other. A Set of names rather than a number so a holder that
   * asks twice is still one holder, which is what makes `hold` safe to call
   * from a loop that refreshes.
   */
  const holders = new Map(); // who → 'system' | 'display'
  let child = null;
  let childLevel = null;
  let unavailable = null;

  /** The strongest level anyone holding wants. */
  const wanted = () => ([...holders.values()].includes('display') ? 'display' : 'system');

  function stop() {
    if (!child) return;
    const old = child;
    // Cleared first, so the old child's exit is not read as a hold lost.
    child = null;
    childLevel = null;
    old.kill();
  }

  function start(level) {
    const mechanism = mechanismFor(platform, level);
    if (!mechanism) {
      unavailable = `no keep-awake mechanism is known for ${platform}`;
      return;
    }
    try {
      const me = spawnFn(mechanism.command, mechanism.args, { stdio: 'ignore', windowsHide: true });
      child = me;
      childLevel = level;
      me.on('error', (err) => {
        if (child !== me) return;
        // The binary is missing, or Defender refused the script. Either way the
        // honest answer is that the machine is not being held, said once.
        unavailable = `${mechanism.name}: ${err.message}`;
        child = null;
        childLevel = null;
        log.warn('keep_awake_unavailable', { platform, mechanism: mechanism.name, message: err.message });
      });
      me.on('exit', (code) => {
        // Replaced or released: not this child's hold any more.
        if (child !== me) return;
        // Only surprising if somebody still wants it — releasing kills it.
        if (holders.size > 0 && code !== 0) {
          unavailable = `${mechanism.name} exited with ${code}`;
          log.warn('keep_awake_lost', { platform, mechanism: mechanism.name, code });
        }
        child = null;
        childLevel = null;
      });
      me.unref?.();
      unavailable = null;
      log.info('keep_awake_held', { platform, mechanism: mechanism.name, level });
    } catch (err) {
      unavailable = `${mechanism.name}: ${err.message}`;
      log.warn('keep_awake_unavailable', { platform, mechanism: mechanism.name, message: err.message });
    }
  }

  /** Hold at the level wanted now, starting over when that level changed. */
  function settle() {
    if (holders.size === 0) {
      if (child) {
        stop();
        log.info('keep_awake_released', { platform });
      }
      return;
    }
    const level = wanted();
    if (child && childLevel === level) return;
    stop();
    start(level);
  }

  /**
   * Ask for the machine to stay up, at `system` or `display`. Idempotent per
   * holder; asking again with another level changes that holder's level.
   */
  function hold(who, level = 'system') {
    holders.set(who, level === 'display' ? 'display' : 'system');
    settle();
    return status();
  }

  /** Give it up. The machine is only released when the last holder does. */
  function release(who) {
    holders.delete(who);
    settle();
    return status();
  }

  /**
   * Held or not, and why not.
   *
   * The reason is the point. A run that stopped overnight with `unavailable`
   * on its record is answerable; one that stopped with nothing said is the
   * silent failure this whole file exists to avoid.
   */
  function status() {
    if (child) return { held: true, level: childLevel, holders: holders.size, mechanism: mechanismFor(platform)?.name ?? null };
    return { held: false, holders: holders.size, why: unavailable ?? (holders.size ? 'not started' : 'nobody asked') };
  }

  return { hold, release, status };
}
