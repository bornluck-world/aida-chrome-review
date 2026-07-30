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
foreach ($processId in $pids) {
    $process = Get-Process -Id $processId -ErrorAction SilentlyContinue
    if (-not $process) { continue }
    Info "stopping $($process.ProcessName) (PID $processId)"

    # The launcher runs the agent inside its own visible PowerShell window, and
    # that window survives node exiting - by design, so a crash stays readable.
    # Here the exit is intentional, so the window is closed too rather than
    # left sitting at its "press Enter to close" prompt.
    #
    # Identified by the parent's *command line*, not its window title:
    # MainWindowTitle reads empty across sessions, so a title test silently
    # never matches. The launcher hands the child -EncodedCommand (see the
    # quoting note in start-aida.ps1), and decoding it is exact - an
    # interactive shell someone ran `node agent/src/index.js` from has no
    # encoded command, and must not be closed underneath them.
    $parentId = (Get-CimInstance Win32_Process -Filter "ProcessId = $processId" -ErrorAction SilentlyContinue).ParentProcessId
    $parentIsLauncher = $false
    if ($parentId) {
        $parentCmd = (Get-CimInstance Win32_Process -Filter "ProcessId = $parentId" -ErrorAction SilentlyContinue).CommandLine
        if ($parentCmd -match '-EncodedCommand\s+([A-Za-z0-9+/=]+)') {
            try {
                $decoded = [Text.Encoding]::Unicode.GetString([Convert]::FromBase64String($Matches[1]))
                $parentIsLauncher = $decoded -like '*AIDA agent*'
            } catch {
                $parentIsLauncher = $false
            }
        }
    }

    Stop-Process -Id $processId -Force -ErrorAction SilentlyContinue

    if ($parentIsLauncher) {
        Info "closing its console window (PID $parentId)"
        Stop-Process -Id $parentId -Force -ErrorAction SilentlyContinue
    }
}

# --------------------------------------------------------------- 4. verify
Start-Sleep -Milliseconds 600
$still = @(Get-NetTCPConnection -LocalPort $AgentPort -State Listen -ErrorAction SilentlyContinue)
if ($still) {
    Write-Error "port $AgentPort is still held by PID $(($still.OwningProcess | Select-Object -Unique) -join ', ')"
    exit 1
}

Ok "agent stopped; port $AgentPort is free"
Write-Host "  Chrome was left running - close the AIDA browsers yourself if you want them down." -ForegroundColor DarkGray
