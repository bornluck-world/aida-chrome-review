<#
.SYNOPSIS
    Stop the AIDA agent listening on a port (default 8787).

.DESCRIPTION
    The counterpart to start-aida-19222.ps1 / start-aida-19223.ps1.

    **It identifies the process before killing it.** A port number is not proof
    of identity: 8787 is unremarkable, and if something else has taken it, a
    launcher that "stops whatever is listening" kills an unrelated program with
    no way to tell afterwards. So this asks /health first and refuses unless the
    answer is AIDA's own banner. -Force skips the check for the case the check
    cannot cover: a wedged agent that holds the port but no longer answers.

    Chrome is deliberately left alone. The AIDA browsers hold the user's tabs
    and signed-in sessions, and "stop the agent" is not consent to close them.
    Close them yourself, or run: npm run chrome:targets to see what is open.

.PARAMETER AgentPort
    Port to stop. Default 8787.

.PARAMETER Force
    Stop the listener without confirming it is AIDA. For an agent that has hung
    and stopped answering /health.

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File stop-aida.ps1

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File stop-aida.ps1 -AgentPort 8788 -Force
#>

param(
    [int]$AgentPort = 8787,
    [switch]$Force
)

$ErrorActionPreference = 'Stop'

function Ok($text)   { Write-Host "      $text" -ForegroundColor Green }
function Info($text) { Write-Host "      $text" -ForegroundColor Cyan }
function Warn2($text){ Write-Host "      $text" -ForegroundColor Magenta }

Write-Host "=== AIDA stop ===" -ForegroundColor White
Write-Host "    agent :$AgentPort" -ForegroundColor DarkGray

# ------------------------------------------------------------- 1. identify
$health = $null
try {
    $health = Invoke-RestMethod "http://127.0.0.1:$AgentPort/health" -TimeoutSec 3
} catch {
    $health = $null
}

if ($health -and $health.name -ne 'aida-agent') {
    # Someone else's server. Killing it because it sits on a port AIDA likes
    # would be indistinguishable, from the outside, from AIDA breaking things.
    Write-Error "Port $AgentPort is serving '$($health.name)', not aida-agent. Refusing to stop it."
    exit 1
}
if ($health) {
    Info "found aida-agent $($health.version)"
    if ($health.browsers) { Info ("browsers attached: " + ($health.browsers -join ', ')) }
} elseif (-not $Force) {
    Info "nothing answered /health on $AgentPort"
}

# -------------------------------------------------------------- 2. listener
$listeners = @(Get-NetTCPConnection -LocalPort $AgentPort -State Listen -ErrorAction SilentlyContinue)
if (-not $listeners) {
    Ok "nothing is listening on $AgentPort - already stopped"
    exit 0
}
$pids = @($listeners.OwningProcess | Select-Object -Unique)

if (-not $health -and -not $Force) {
    # Holds the port, does not answer. Usually a wedged agent, but this script
    # cannot tell that from an unrelated process, so it says so instead of
    # guessing.
    Warn2 "PID $($pids -join ', ') holds $AgentPort but does not answer /health."
    Warn2 "Re-run with -Force if you are sure it is AIDA."
    exit 1
}

# --------------------------------------------------------------- 3. stop it
#
# The launcher builds a tree three deep, and every level of it matters:
#
#   powershell.exe -NoExit -EncodedCommand "...AIDA agent :8787..."  <- window
#     node agent/src/supervisor.js                                   <- watchdog
#       node agent/src/index.js                                      <- listener
#
# This used to stop the listener and look at its *parent* for the window. Both
# halves were wrong. The parent is the supervisor, so the window - the
# grandparent - was never found and sat at its -NoExit prompt afterwards. And
# the supervisor reads a force-kill as a crash: Stop-Process is a
# TerminateProcess, which reaches Node as a non-zero exit code with no signal,
# and only SIGINT/SIGTERM mean "stopped". So it put the agent straight back
# after its 500ms backoff while the check below slept 600ms and announced the
# port free.
#
# Order is the fix: the watchdog first, then the thing it was watching, then
# the window.

function Get-Ancestry([int]$processId) {
    $chain = @()
    $seen = @{}
    $current = $processId
    # Bounded by what has been seen rather than by trusting the tree: Windows
    # reuses pids, so a ParentProcessId can point back into the chain, and this
    # must not spin.
    while ($current -and -not $seen.ContainsKey($current)) {
        $seen[$current] = $true
        $proc = Get-CimInstance Win32_Process -Filter "ProcessId = $current" -ErrorAction SilentlyContinue
        if (-not $proc) { break }
        $chain += $proc
        $current = [int]$proc.ParentProcessId
    }
    return $chain
}

function Test-LauncherWindow($proc) {
    # Identified by the *command line*, not the window title: MainWindowTitle
    # reads empty across sessions, so a title test silently never matches. The
    # launcher hands the window -EncodedCommand (see the quoting note in
    # start-aida.ps1), and decoding it is exact - an interactive shell someone
    # ran `node agent/src/index.js` from has no encoded command, and must not
    # be closed underneath them.
    if (-not $proc -or -not $proc.CommandLine) { return $false }
    if ($proc.CommandLine -notmatch '-EncodedCommand\s+([A-Za-z0-9+/=]+)') { return $false }
    try {
        $decoded = [Text.Encoding]::Unicode.GetString([Convert]::FromBase64String($Matches[1]))
        return $decoded -like '*AIDA agent*'
    } catch {
        return $false
    }
}

foreach ($processId in $pids) {
    $process = Get-Process -Id $processId -ErrorAction SilentlyContinue
    if (-not $process) { continue }

    $chain = Get-Ancestry $processId
    $supervisor = $chain | Where-Object {
        $_.ProcessId -ne $processId -and $_.CommandLine -match 'supervisor\.js'
    } | Select-Object -First 1
    $window = $chain | Where-Object { Test-LauncherWindow $_ } | Select-Object -First 1

    # Before the agent, or it is restarted out from under the next line.
    if ($supervisor) {
        Info "stopping its supervisor (PID $($supervisor.ProcessId))"
        Stop-Process -Id $supervisor.ProcessId -Force -ErrorAction SilentlyContinue
    }

    Info "stopping $($process.ProcessName) (PID $processId)"
    Stop-Process -Id $processId -Force -ErrorAction SilentlyContinue

    # The launcher runs the agent inside its own visible window, and that window
    # survives node exiting - by design, so a crash stays readable. Here the
    # exit is intentional, so the window goes with it rather than being left at
    # a prompt that looks like the agent is still up.
    if ($window) {
        Info "closing its console window (PID $($window.ProcessId))"
        Stop-Process -Id $window.ProcessId -Force -ErrorAction SilentlyContinue
    }
}

# --------------------------------------------------------------- 4. verify
#
# Polled, and it has to see the port free *twice*. A single 600ms sleep was
# shorter than the supervisor's restart, so the old version could report
# success into the gap while the agent was on its way back up.
$still = $null
$free = 0
for ($i = 0; $i -lt 20; $i++) {
    Start-Sleep -Milliseconds 250
    $still = @(Get-NetTCPConnection -LocalPort $AgentPort -State Listen -ErrorAction SilentlyContinue)
    if ($still) { $free = 0 } else { $free++ }
    if ($free -ge 2) { break }
}
if ($still) {
    Write-Error "port $AgentPort is still held by PID $(($still.OwningProcess | Select-Object -Unique) -join ', ')"
    exit 1
}

Ok "agent stopped; port $AgentPort is free"
Write-Host "  Chrome was left running - close the AIDA browsers yourself if you want them down." -ForegroundColor DarkGray
