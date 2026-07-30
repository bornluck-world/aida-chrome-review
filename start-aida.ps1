<#
.SYNOPSIS
    One-command AIDA startup: agent on 8787, Chrome with CDP, the AIDA
    extension loaded, and no web-chat sites opened until the user chooses one.

.DESCRIPTION
    Does the whole sequence that otherwise takes six commands in the right
    order, and fails loudly at the step that broke rather than leaving a
    half-started stack.

    The agent runs in its own **visible** PowerShell window on purpose. Its log
    is the only place several failures show up at all - a peer stalling, a
    submit falling through to the Enter fallback, a bridge that never
    reattached - and a hidden window means finding that out minutes later via
    a turn timeout.

    Ordering is not arbitrary:
      1. install npm dependencies on first run
      2. agent first, so the extension has something to pair with the moment
         its worker starts
      3. Chrome next
      4. `Extensions.loadUnpacked` after launch, because `--load-extension`
         was removed from Chrome and is now *silently ignored* - no error, the
         extension simply never appears

    Web-chat tabs are intentionally lazy. Open the AIDA side panel, select
    Models, then click a model name to open only that site.

.PARAMETER Port
    Chrome remote-debugging port. Default 19222.

.PARAMETER AgentPort
    Agent HTTP port. Default 8787.

.PARAMETER ProfileName
    Chrome profile to sync, e.g. 'Profile 1' or a display name. Prompts if omitted.

.PARAMETER Slot
    Profile-copy suffix, so a second browser gets its own directory.

.PARAMETER NoKill
    Leave other Chrome instances running. **Without this, launching kills every
    Chrome process on the machine, not just debug ones.**

.PARAMETER NoAgent
    Skip starting the agent (one is already running).

.PARAMETER EnableRelay
    Enable relay runs for the agent started by this launcher. The two standard
    browser launchers pass this switch; manual agent startup remains off by
    default.

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File start-aida-main.ps1

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File start-aida-claude.ps1
#>

param(
    [int]$Port = 19222,
    [int]$AgentPort = 8787,
    [string]$ProfileName = "",
    [string]$Slot = "",
    [switch]$NoKill,
    [switch]$NoAgent,
    [switch]$EnableRelay
)

$ErrorActionPreference = 'Stop'
$Root = $PSScriptRoot
$Cdp  = Join-Path $PSScriptRoot 'cdp'

function Step($n, $text) { Write-Host "`n[$n] $text" -ForegroundColor Yellow }
function Ok($text)       { Write-Host "      $text" -ForegroundColor Green }
function Info($text)     { Write-Host "      $text" -ForegroundColor Cyan }
function Warn2($text)    { Write-Host "      $text" -ForegroundColor Magenta }

function Test-Endpoint([string]$url, [int]$tries = 20, [int]$delayMs = 500) {
    for ($i = 0; $i -lt $tries; $i++) {
        try { Invoke-RestMethod -Uri $url -TimeoutSec 3 -ErrorAction Stop | Out-Null; return $true } catch {}
        Start-Sleep -Milliseconds $delayMs
    }
    return $false
}

Write-Host "=== AIDA startup ===" -ForegroundColor White
Write-Host "    agent :$AgentPort  chrome :$Port  root $Root" -ForegroundColor DarkGray

# ---------------------------------------------------------- 0. dependencies
Step 0 "Checking npm dependencies..."
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Write-Error "Node.js 20 or newer is required, but 'node' was not found."
    exit 1
}
$npmCommand = Get-Command npm.cmd -ErrorAction SilentlyContinue
if (-not $npmCommand) {
    Write-Error "npm is required, but 'npm.cmd' was not found."
    exit 1
}

$requiredPackages = @(
    (Join-Path $Root 'node_modules\express\package.json'),
    (Join-Path $Root 'node_modules\@anthropic-ai\sdk\package.json'),
    (Join-Path $Root 'node_modules\@modelcontextprotocol\sdk\package.json')
)
$dependenciesReady = -not ($requiredPackages | Where-Object { -not (Test-Path -LiteralPath $_) })
if ($dependenciesReady) {
    Info "dependencies already installed."
} else {
    Info "first run detected - running npm install..."
    Push-Location $Root
    try {
        # Use npm.cmd explicitly. PowerShell otherwise prefers npm.ps1, which
        # is blocked on machines with the default restricted execution policy
        # even though Node and npm are installed correctly.
        & $npmCommand.Source install
        if ($LASTEXITCODE -ne 0) {
            Write-Error "npm install failed with exit code $LASTEXITCODE"
            exit 1
        }
    } finally {
        Pop-Location
    }
    if ($requiredPackages | Where-Object { -not (Test-Path -LiteralPath $_) }) {
        Write-Error "npm install completed but required agent packages are still missing."
        exit 1
    }
    Ok "dependencies installed"
}

# ---------------------------------------------------------------- 1. agent
Step 1 "Starting the agent on port $AgentPort..."
if ($NoAgent) {
    Info "-NoAgent set; assuming one is already running."
} elseif (Test-Endpoint "http://127.0.0.1:$AgentPort/health" 1 0) {
    $existingHealth = Invoke-RestMethod "http://127.0.0.1:$AgentPort/health" -TimeoutSec 3
    if ($EnableRelay -and -not $existingHealth.relayEnabled) {
        Write-Error "The existing agent has relay disabled. Close its PowerShell window, then run this launcher again."
        exit 1
    }
    Info "Already listening on $AgentPort - leaving it alone."
} else {
    # Visible window, and it stays open after a crash so the error is readable.
    #
    # Built with -f rather than interpolation: the inner command has its own
    # $variables and quotes.
    $relayEnv = if ($EnableRelay) { '$env:AIDA_RELAY_ENABLED = "true";' } else { '' }
    $agentTemplate = @'
$host.UI.RawUI.WindowTitle = "AIDA agent :{0}";
Set-Location "{1}";
$env:AIDA_PORT = "{0}";
{2}
Write-Host "AIDA agent - leave this window open" -ForegroundColor Cyan;
node agent/src/index.js;
Write-Host "";
Write-Host "agent exited" -ForegroundColor Red;
Read-Host "press Enter to close"
'@
    $agentCmd = $agentTemplate -f $AgentPort, $Root, $relayEnv

    # Handed over base64 rather than as -Command text.
    #
    # `Start-Process -ArgumentList` flattens its array into one command line and
    # **eats the embedded double quotes**, so the child saw
    # `$host.UI.RawUI.WindowTitle = AIDA agent :8787` and failed with "The term
    # 'AIDA' is not recognized". That was survivable for the title line and
    # would not have been for `Set-Location` on any path containing a space.
    #
    # It also hid: the failure is non-terminating, so `node` on the next line
    # still started and the health check still passed. Only the window showed
    # it. -EncodedCommand takes the string verbatim, with no quoting rules in
    # between, so nothing here depends on how the argument is re-parsed.
    $encoded = [Convert]::ToBase64String([System.Text.Encoding]::Unicode.GetBytes($agentCmd))
    Start-Process powershell -ArgumentList '-NoExit', '-NoProfile', '-EncodedCommand', $encoded | Out-Null
    if (Test-Endpoint "http://127.0.0.1:$AgentPort/health") { Ok "agent is up" }
    else { Write-Error "agent did not answer /health on $AgentPort - check its window"; exit 1 }
}

# --------------------------------------------------------------- 2. chrome
Step 2 "Launching Chrome with CDP on port $Port..."
if (Test-Endpoint "http://127.0.0.1:$Port/json/version" 1 0) {
    Info "CDP already live on $Port - reusing it."
} else {
    $launch = @(
        '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $Cdp 'start-chrome-cdp.ps1'),
        '-Port', $Port, '-Url', 'chrome://newtab/'
    )
    if ($ProfileName) { $launch += @('-Profile', $ProfileName) }
    if ($Slot)        { $launch += @('-Slot', $Slot) }
    if ($NoKill)      { $launch += '-NoKill' }
    & powershell @launch
    if (-not (Test-Endpoint "http://127.0.0.1:$Port/json/version")) {
        Write-Error "Chrome did not expose CDP on $Port"; exit 1
    }
    Ok "CDP online"
}

# ------------------------------------------------------------ 3. extension
Step 3 "Loading the AIDA extension (--load-extension no longer works)..."
$env:CHROME_PORT = "$Port"
$loadOut = & node (Join-Path $Cdp 'load-extension.mjs') 2>&1 | Out-String
Write-Host $loadOut.TrimEnd() -ForegroundColor DarkGray
if ($loadOut -match 'chrome-extension://([a-p]{32})') {
    $extId = $Matches[1]
    Ok "extension id $extId"
} else {
    # Already-loaded is the common case on a warm profile, not a failure.
    Warn2 "could not read an extension id - it may already be loaded; continuing"
    $extId = $null
}

Start-Sleep -Seconds 2

# -------------------------------------------------------------- 4. verify
Step 4 "Checking the agent and browser connection..."
try {
    $health = Invoke-RestMethod "http://127.0.0.1:$AgentPort/health" -TimeoutSec 5
    Info ("browsers attached: " + (($health.browsers -join ', ')))
    Info ("relay runs: " + $(if ($health.relayEnabled) { 'enabled' } else { 'disabled' }))
} catch {
    Warn2 "could not query the agent: $($_.Exception.Message)"
}

Write-Host "`n=== ready ===" -ForegroundColor Green
Write-Host "  agent    http://127.0.0.1:$AgentPort/health   (its window stays open)" -ForegroundColor Gray
Write-Host "  chrome   http://127.0.0.1:$Port/json/version" -ForegroundColor Gray
if ($extId) { Write-Host "  options  chrome-extension://$extId/options/index.html" -ForegroundColor Gray }
Write-Host "  Sites stay closed until Models -> click a model name." -ForegroundColor DarkGray
