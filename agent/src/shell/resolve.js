import { spawnSync } from 'node:child_process';

/**
 * Locate a PowerShell binary once, at startup, so /health can report it and
 * a missing shell surfaces as a clear message rather than an ENOENT the first
 * time someone tries to run something.
 *
 * pwsh (PowerShell 7+) is preferred; powershell.exe (Windows PowerShell 5.1)
 * is the fallback.
 */
const CANDIDATES = ['pwsh', 'powershell.exe', 'powershell'];

export function resolvePowerShell({ candidates = CANDIDATES } = {}) {
  for (const bin of candidates) {
    try {
      const probe = spawnSync(bin, ['-NoProfile', '-NonInteractive', '-Command', '$PSVersionTable.PSVersion.Major'], {
        encoding: 'utf8',
        timeout: 5000,
        windowsHide: true,
      });
      if (probe.status === 0) {
        const major = Number.parseInt(String(probe.stdout).trim(), 10);
        return { bin, major: Number.isFinite(major) ? major : null };
      }
    } catch {
      // try the next candidate
    }
  }
  return null;
}
