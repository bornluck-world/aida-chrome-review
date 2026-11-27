import { execFile } from 'node:child_process';

/**
 * Restoring an app's minimized window from the PC itself (D509).
 *
 * An Electron app answers neither `Browser.getWindowForTarget` nor
 * `Browser.setWindowBounds`, and `Page.bringToFront` does not restore a
 * minimized window (Antigravity 1.107.0). The agent is on the same PC, so it
 * asks Windows instead: the process listening on the debug port is the app's
 * main process, which owns its windows; of those, the one whose title is the
 * page's is restored and brought to the front.
 *
 * Windows only. The port and the title come from the agent (the port added,
 * the title from the app's own list), and reach PowerShell in the
 * environment, never in the script.
 */

/** The process listening on `127.0.0.1:<port>` (or any address), from `netstat`. */
export function listenerOf(port, { run = execFile } = {}) {
  return new Promise((resolve) => {
    run('netstat.exe', ['-ano', '-p', 'TCP'], { windowsHide: true, timeout: 10_000 }, (err, stdout) => {
      if (err) return resolve(null);
      resolve(pidFromNetstat(String(stdout), port));
    });
  });
}

/** `TCP  127.0.0.1:29222  0.0.0.0:0  LISTENING  1234` → 1234. */
export function pidFromNetstat(text, port) {
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*TCP\s+(\S+):(\d+)\s+\S+\s+LISTENING\s+(\d+)\s*$/i.exec(line);
    if (m && Number(m[2]) === port && Number(m[3]) > 0) return Number(m[3]);
  }
  return null;
}

/**
 * The window chosen among a process's: its title the page's, else one
 * containing it (an app may add its name), else the only one, else the
 * only minimized one. `windows`: `[{ handle, title, minimized }]`.
 */
export function pickWindow(windows, title) {
  const named = windows.filter((w) => w.title);
  const want = String(title ?? '').trim();
  if (want) {
    const exact = named.filter((w) => w.title === want);
    if (exact.length === 1) return exact[0];
    const near = named.filter((w) => w.title.includes(want) || want.includes(w.title));
    if (near.length === 1) return near[0];
  }
  if (named.length === 1) return named[0];
  const down = named.filter((w) => w.minimized);
  return down.length === 1 ? down[0] : null;
}

const SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class AidaWindows {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern void SwitchToThisWindow(IntPtr h, bool altTab);
  public static List<string> Of(uint want) {
    var found = new List<string>();
    EnumWindows((h, l) => {
      uint pid; GetWindowThreadProcessId(h, out pid);
      if (pid != want || !IsWindowVisible(h)) return true;
      var s = new StringBuilder(512); GetWindowText(h, s, 512);
      found.Add(h.ToInt64() + "\\t" + (IsIconic(h) ? "1" : "0") + "\\t" + s.ToString());
      return true;
    }, IntPtr.Zero);
    return found;
  }
}
'@
$pidWanted = [uint32]$env:AIDA_WINDOW_PID
if ($env:AIDA_WINDOW_HANDLE) {
  $h = [IntPtr][int64]$env:AIDA_WINDOW_HANDLE
  if ([AidaWindows]::IsIconic($h)) { [void][AidaWindows]::ShowWindowAsync($h, 9) }
  if (-not [AidaWindows]::SetForegroundWindow($h)) { [AidaWindows]::SwitchToThisWindow($h, $true) }
  Start-Sleep -Milliseconds 300
  Write-Output ("restored" + [char]9 + ([AidaWindows]::IsIconic($h)))
} else {
  [AidaWindows]::Of($pidWanted) | ForEach-Object { Write-Output $_ }
}
`;

function powershell(env, { run = execFile } = {}) {
  return new Promise((resolve, reject) => {
    run('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', SCRIPT], {
      env: { ...process.env, ...env }, windowsHide: true, timeout: 30_000,
    }, (err, stdout) => (err ? reject(new Error(`Windows could not be asked: ${err.message}`)) : resolve(String(stdout))));
  });
}

/** A process's visible top-level windows: `[{ handle, title, minimized }]`. */
export async function windowsOf(pid, options) {
  const out = await powershell({ AIDA_WINDOW_PID: String(pid), AIDA_WINDOW_HANDLE: '' }, options);
  return out.split(/\r?\n/).map((line) => /^(\d+)\t([01])\t(.*)$/.exec(line)).filter(Boolean)
    .map(([, handle, minimized, title]) => ({ handle, minimized: minimized === '1', title: title.trim() }));
}

/**
 * Restore and bring forward the window of the app on `port` titled `title`.
 * Resolves `{ ok, detail?, title?, wasMinimized?, minimized? }`.
 */
export async function restoreWindow({ port, title }, { platform = process.platform, run } = {}) {
  if (platform !== 'win32') return { ok: false, error: 'not_supported', detail: 'Restoring a window from here works on Windows only.' };
  const pid = await listenerOf(port, { run });
  if (!pid) return { ok: false, error: 'no_process', detail: `No program is listening on port ${port}.` };
  const windows = await windowsOf(pid, { run });
  const win = pickWindow(windows, title);
  if (!win) {
    return { ok: false, error: 'no_window', detail: windows.length ? `None of its ${windows.length} windows is titled "${title}".` : 'It has no window open.' };
  }
  const out = await powershell({ AIDA_WINDOW_PID: String(pid), AIDA_WINDOW_HANDLE: win.handle }, { run });
  const still = /restored\tTrue/i.test(out);
  return { ok: !still, title: win.title, wasMinimized: win.minimized, minimized: still, ...(still ? { error: 'still_minimized', detail: 'Windows left it minimized.' } : {}) };
}
