<#
.SYNOPSIS
    Start or resume AIDA's second browser on CDP port 19223.

.DESCRIPTION
    Uses the persistent cdp/profiles/isolated-claude profile. Sign-ins,
    extension storage, pairing, and the browser name survive Chrome restarts.
#>

param(
    [string]$ProfileName = 'Isolated',
    [int]$AgentPort = 8787
)

$ErrorActionPreference = 'Stop'
& (Join-Path $PSScriptRoot 'cdp\start-aida.ps1') `
    -Port 19223 `
    -AgentPort $AgentPort `
    -ProfileName $ProfileName `
    -Slot 'claude' `
    -NoKill `
    -EnableRelay
exit $LASTEXITCODE
