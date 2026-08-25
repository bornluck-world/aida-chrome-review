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
 * **System, never display.** Keeping the machine up is what an unattended run
 * needs; keeping the screen lit all night is a far more intrusive thing to do
 * to somebody's hardware, and `power.js` made the same call for the same
 * reason.
 */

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
export const WINDOWS_SCRIPT = [
  '$ErrorActionPreference = "Stop"',
  // ES_CONTINUOUS (0x80000000) | ES_SYSTEM_REQUIRED (0x00000001). Continuous
  // makes it stick until this thread says otherwise or the process exits.
  'Add-Type -Name Awake -Namespace Aida -MemberDefinition \'[DllImport("kernel32.dll", SetLastError=true)] public static extern uint SetThreadExecutionState(uint esFlags);\'',
  'if ([Aida.Awake]::SetThreadExecutionState(2147483649) -eq 0) { exit 1 }',
  'Write-Output "held"',
  // Held for as long as this process lives. The parent kills it to release.
  'while ($true) { Start-Sleep -Seconds 3600 }',
].join('; ');

function mechanismFor(platform) {
  if (platform === 'darwin') {
    // `-s` prevents system sleep on AC power, which is the case a long run is.
    return { command: 'caffeinate', args: ['-s'], name: 'caffeinate' };
  }
  if (platform === 'linux') {
    return {
      command: 'systemd-inhibit',
      args: ['--what=idle:sleep', '--who=AIDA', '--why=A chat turn is running', '--mode=block', 'sleep', 'infinity'],
      name: 'systemd-inhibit',
    };
  }
  if (platform === 'win32') {
    return {
      command: 'powershell',
      args: ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_SCRIPT],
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
  const holders = new Set();
  let child = null;
  let unavailable = null;

  function start() {
    const mechanism = mechanismFor(platform);
    if (!mechanism) {
      unavailable = `no keep-awake mechanism is known for ${platform}`;
      return;
    }
    try {
      child = spawnFn(mechanism.command, mechanism.args, { stdio: 'ignore', windowsHide: true });
      child.on('error', (err) => {
        // The binary is missing, or Defender refused the script. Either way the
        // honest answer is that the machine is not being held, said once.
        unavailable = `${mechanism.name}: ${err.message}`;
        child = null;
        log.warn('keep_awake_unavailable', { platform, mechanism: mechanism.name, message: err.message });
      });
      child.on('exit', (code) => {
        // Only surprising if somebody still wants it — releasing kills it.
        if (holders.size > 0 && code !== 0) {
          unavailable = `${mechanism.name} exited with ${code}`;
          log.warn('keep_awake_lost', { platform, mechanism: mechanism.name, code });
        }
        child = null;
      });
      child.unref?.();
      unavailable = null;
      log.info('keep_awake_held', { platform, mechanism: mechanism.name });
    } catch (err) {
      unavailable = `${mechanism.name}: ${err.message}`;
      log.warn('keep_awake_unavailable', { platform, mechanism: mechanism.name, message: err.message });
    }
  }

  /** Ask for the machine to stay up. Idempotent per holder. */
  function hold(who) {
    holders.add(who);
    if (!child) start();
    return status();
  }

  /** Give it up. The machine is only released when the last holder does. */
  function release(who) {
    holders.delete(who);
    if (holders.size === 0 && child) {
      child.kill();
      child = null;
      log.info('keep_awake_released', { platform });
    }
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
    if (child) return { held: true, holders: holders.size, mechanism: mechanismFor(platform)?.name ?? null };
    return { held: false, holders: holders.size, why: unavailable ?? (holders.size ? 'not started' : 'nobody asked') };
  }

  return { hold, release, status };
}
