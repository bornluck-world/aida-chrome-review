<#
.SYNOPSIS
    Start or resume AIDA's main browser on CDP port 19222.

.DESCRIPTION
    Uses the persistent cdp/profiles/isolated-main profile. Sign-ins, extension
    storage, pairing, and the browser name survive Chrome restarts.
#>

param(
    [string]$ProfileName = 'Isolated',
    [int]$AgentPort = 8787,
    # Passed straight through to Chrome. proxy/capture.mjs uses this to add
    # --proxy-server and --ignore-certificate-errors for a capture.
    [string]$ChromeArgs = ''
)

$ErrorActionPreference = 'Stop'
& (Join-Path $PSScriptRoot 'cdp\start-aida.ps1') `
    -Port 19222 `
    -AgentPort $AgentPort `
    -ProfileName $ProfileName `
    -Slot '19222c' `
    -ChromeArgs $ChromeArgs `
    -NoKill `
    -EnableRelay
exit $LASTEXITCODE
