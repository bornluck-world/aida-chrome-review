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

.PARAMETER Headless
    Run Chrome with no window, for background work. Off by default, and not
    offered by the two double-clickable launchers - those stay headed, because
    a first-time user needs to see the browser they are signing in to.

    Sign in to the profile headed once before using this: 2FA and CAPTCHAs need
    a window. The profile persists, so it is a one-time cost.

.PARAMETER Instance
    Bridge name for this browser. Defaults to the CDP port with a 'c' after it -
    19222 becomes '19222c' - so the two standard launchers name themselves and
    the second browser no longer has to be renamed by hand.

    Pass one to override it, e.g. '19223h' for a headless second browser.

    The name routes relay turns, and the panel's own CDP port is written beside
    it, so Page, Tabs, Selector and Screenshot act on this browser rather than
    on whichever one the agent defaults to. Failing to set it is fatal.

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File start-aida-19222.ps1

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File start-aida-19223.ps1

.EXAMPLE
    # A hidden second browser, watched from the first one's side panel.
    powershell -ExecutionPolicy Bypass -File cdp\start-aida.ps1 `
        -Port 19223 -Slot 19223c -Headless -Instance 19223h -NoKill -EnableRelay
#>

param(
    [int]$Port = 19222,
    [int]$AgentPort = 8787,
    [string]$ProfileName = "",
    [string]$Slot = "",
    [switch]$NoKill,
    [switch]$NoAgent,
    [switch]$EnableRelay,
    [switch]$Headless,
    [string]$Instance = ""
)

$ErrorActionPreference = 'Stop'
# This script lives in cdp/, so the repo root is one level up. The two
# entry-point launchers stay at the root because that is where you run them
# from; the shared implementation sits with the other CDP tooling it drives.
$Cdp  = $PSScriptRoot
$Root = Split-Path -Parent $PSScriptRoot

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

<#
    Run one of the cdp/*.mjs helpers and hand back everything it printed,
    together with the exit code it meant.

    `2>&1` is what these three calls need - the helpers say the useful half on
    stderr - and it is also what makes them fatal. In Windows PowerShell 5.1 a
    native command's stderr, redirected this way, arrives as an ErrorRecord,
    and `$ErrorActionPreference = 'Stop'` above promotes it to a *terminating*
    error. So the script died on the line, before `$LASTEXITCODE` was ever
    looked at, and printed the helper's own message as the fatal one.

    That is not a hypothetical: `load-extension.mjs` writes its
    `Extensions.loadUnpacked failed - asking the extension to reload itself`
    note on stderr and then succeeds by the other route. The launcher reported
    a failure for a reload that had worked, and none of the careful handling
    below - the exit-code check, the message naming what actually went wrong -
    could run, because the throw happened first.

    So the preference is dropped for the length of the call and put straight
    back, and the exit code is returned to be judged rather than inferred from
    whether anything reached stderr.
#>
function Invoke-Node([string]$script, [string[]]$nodeArgs = @()) {
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        # Unwrapped back to plain text on the way through. Left as ErrorRecords
        # they print with the whole 5.1 apparatus around them - `node.exe :`,
        # a caret pointing at this file, CategoryInfo, FullyQualifiedErrorId -
        # which makes one explanatory line from a helper look like a stack
        # trace from the launcher. The regexes below read this string too, and
        # they should be reading what the helper said.
        $text = & node $script @nodeArgs 2>&1 |
            ForEach-Object { if ($_ -is [System.Management.Automation.ErrorRecord]) { $_.Exception.Message } else { $_ } } |
            Out-String
        return [pscustomobject]@{ Output = $text; ExitCode = $LASTEXITCODE }
    } finally {
        $ErrorActionPreference = $previous
    }
}

<#
    The agent's heap (D521): at least $MinHeapMb. Node sizes its own limit from
    the machine's memory - about 4 GB with 16 GB of RAM, 2 GB with 8 - so only
    a smaller default is raised, and a machine that gives more keeps it. A
    limit already in NODE_OPTIONS is the person's own and is left as it is.
    Through NODE_OPTIONS rather than a flag on `node`, because the supervisor
    starts the agent as a second Node, which inherits the environment and not
    the flags.

    Answers the NODE_OPTIONS to start the agent with ($null: leave it as it
    is) and what was decided.
#>
$MinHeapMb = 4096
function Get-AgentNodeOptions([int]$heapMb, [string]$current) {
    if ($current -match '--max[-_]old[-_]space[-_]size') {
        return [pscustomobject]@{ Options = $null; Said = 'heap limit: NODE_OPTIONS sets it - kept' }
    }
    if ($heapMb -lt $MinHeapMb) {
        $options = ("$current --max-old-space-size=$MinHeapMb").Trim()
        return [pscustomobject]@{ Options = $options; Said = "heap limit raised to $MinHeapMb MB (default was $heapMb MB)" }
    }
    return [pscustomobject]@{ Options = $null; Said = "heap limit $heapMb MB (default kept)" }
}

<# Echo a helper's captured output the way the inline pipelines used to. #>
function Write-NodeOutput([string]$text) {
    foreach ($line in ($text -split "`r?`n")) {
        if ($line.Trim()) { Write-Host "  $line" -ForegroundColor DarkGray }
    }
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

# Every runtime dependency, checked at the *root* node_modules: npm workspaces
# hoist the agent's packages there, so this is where they land even though they
# are declared in agent/package.json.
#
# Each one added to agent/package.json must be added here too. The list is a
# proxy for "npm install has run", and a dependency missing from it makes a
# stale checkout look ready: the three original packages are still on disk
# after a pull, install is skipped, and the first thing to need the new one
# fails with a module-not-found several steps from the cause.
$requiredPackages = @(
    (Join-Path $Root 'node_modules\express\package.json'),
    (Join-Path $Root 'node_modules\@anthropic-ai\sdk\package.json'),
    (Join-Path $Root 'node_modules\@modelcontextprotocol\sdk\package.json'),
    (Join-Path $Root 'node_modules\node-llama-cpp\package.json'),
    (Join-Path $Root 'node_modules\ws\package.json'),
    (Join-Path $Root 'node_modules\undici\package.json')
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
    # `supervisor.js`, not `index.js`: llama.cpp can abort the process outright,
    # and this is the launcher every AIDA session actually goes through — a
    # supervisor that only `npm start` reaches would never have run here.
    #
    # Built with -f rather than interpolation: the inner command has its own
    # $variables and quotes.
    $relayEnv = if ($EnableRelay) { '$env:AIDA_RELAY_ENABLED = "true";' } else { '' }
    # The heap (D521), read from the same node the agent runs on. Single
    # quotes in the window's command, doubled, so nothing in NODE_OPTIONS is
    # read as PowerShell.
    $heapMb = 0
    $heapRead = Invoke-Node '-e' @("process.stdout.write(String(Math.round(require('v8').getHeapStatistics().heap_size_limit/1048576)))")
    [void][int]::TryParse(($heapRead.Output).Trim(), [ref]$heapMb)
    $heap = Get-AgentNodeOptions $heapMb $env:NODE_OPTIONS
    Info $heap.Said
    $heapEnv = if ($heap.Options) { '$env:NODE_OPTIONS = ''' + $heap.Options.Replace("'", "''") + ''';' } else { '' }
    $agentTemplate = @'
$host.UI.RawUI.WindowTitle = "AIDA agent :{0}";
Set-Location "{1}";
$env:AIDA_PORT = "{0}";
{2}
{3}
Write-Host "AIDA agent - leave this window open" -ForegroundColor Cyan;
node agent/src/supervisor.js;
Write-Host "";
Write-Host "agent exited" -ForegroundColor Red;
Read-Host "press Enter to close"
'@
    $agentCmd = $agentTemplate -f $AgentPort, $Root, $relayEnv, $heapEnv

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
    if ($Headless)    { $launch += '-Headless' }
    & powershell @launch
    if (-not (Test-Endpoint "http://127.0.0.1:$Port/json/version")) {
        Write-Error "Chrome did not expose CDP on $Port"; exit 1
    }
    Ok "CDP online"
}

# ------------------------------------------------------------ 3. extension
# Unconditional, every launch. `Extensions.loadUnpacked` against an
# already-loaded path is a real reload (verified: the service worker's
# targetId changes and its globals are discarded), so a warm browser picks up
# code changes without being restarted - and a cold one needs this anyway,
# because loadUnpacked does not survive a browser restart.
Step 3 "Reloading the AIDA extension (--load-extension no longer works)..."
$env:CHROME_PORT = "$Port"
$load = Invoke-Node (Join-Path $Cdp 'load-extension.mjs')
$loadOut = $load.Output
$loadFailed = $load.ExitCode -ne 0
Write-Host $loadOut.TrimEnd() -ForegroundColor DarkGray
if ($loadOut -match 'chrome-extension://([a-p]{32})') { $extId = $Matches[1] } else { $extId = $null }
$verb = if ($loadOut -match 'extension (loaded|reloaded):') { $Matches[1] } else { 'loaded' }

if ($loadFailed) {
    # Worth stopping for. The old code warned and continued, which meant the
    # previous build stayed live and every later symptom pointed somewhere
    # else entirely.
    Write-Error "the extension did not reload - Chrome is running whatever was loaded before, not the code on disk"
    exit 1
}
Ok "extension $verb ($extId)"

# Tell the extension its name and whether it has a window.
#
# Every launch, headed included, and that is the point: profiles are reused, so
# one headless run would leave the flag set and the panel would keep calling a
# visible browser hidden. The mode is always written; the name only when asked
# for, so the options page stays the place you set it by hand.
#
# The name is derived from the port when nothing else was asked for: 19222 ->
# '19222c', 19223 -> '19223c', where c is chrome. It used to be left unset and
# the extension's built-in default filled in - which is right for exactly one
# browser and wrong for the second, so browser B had to be renamed by hand on
# the Setup page and generally was not. Two browsers answering to one name is
# the collision this field exists to prevent.
#
# It is also no longer only a label. The panel writes its own CDP port beside
# the name, and Page, Tabs, Selector and Screenshot read the browser on that
# port - so an unnamed or misnamed browser is one whose Chat tab drives someone
# else's Chrome.
#
# Which is why a failure here is now fatal, headed included. It used to be
# fatal only with an explicit -Instance, on the reasoning that naming is a
# nicety; it is not one any more.
#
# `--id` is passed because step 3 already knows it. Without it the helper takes
# the first extension service worker in the profile, and a seeded profile has
# several - browser B's carries React DevTools, which has an options page of
# its own and none of AIDA's storage. The name went there, polled for 30s, and
# failed naming a review prompt that did not exist.
if (-not $Instance) { $Instance = "${Port}c" }
$nameArgs = @($Instance)
$nameArgs += $(if ($Headless) { '--headless' } else { '--headed' })
if ($extId) { $nameArgs += @('--id', $extId) }

$named = Invoke-Node (Join-Path $Cdp 'set-instance.mjs') $nameArgs
Write-NodeOutput $named.Output
$nameFailed = ($named.ExitCode -ne 0)

# Land on Setup rather than a blank new tab. Chrome has to be started before
# the extension exists, so the id is only knowable here - which is why this is
# a separate step and not a `-Url` on the launch above. Never fatal: the
# environment is already up, and a convenience tab is not worth failing it.
#
# Opened *before* the naming check aborts, and that ordering is the fix rather
# than an accident: naming failed here once and the launcher exited at the
# check below, so the setup page - the one place the name can be set by hand,
# which is exactly what the error tells you to do - was never opened. One
# failure presented as two.
#
# Skipped headless: there is no window to show it in, and the tab would sit
# there as a target for the rest of the session for nobody to read.
if (-not $Headless) {
    Write-NodeOutput (Invoke-Node (Join-Path $Cdp 'open-options.mjs') @($extId)).Output
}

if ($nameFailed) {
    Write-Error "could not name this browser '$Instance'. It would attach under the extension's default name - colliding with the other browser if one is running - and its Chat tab would read whichever Chrome the agent defaults to rather than this one. Set the Browser name on the Setup page that just opened, then run this launcher again."
    exit 1
}

# -------------------------------------------------------------- 4. verify
Step 4 "Checking the agent and browser connection..."
# Poll rather than sleep-then-look. A reloaded worker reattaches its bridge a
# second or two later, and a fixed pause reported "browsers attached:" with an
# empty list often enough to look like a real failure.
$health = $null
for ($i = 0; $i -lt 20; $i++) {
    try { $health = Invoke-RestMethod "http://127.0.0.1:$AgentPort/health" -TimeoutSec 5 } catch { break }
    if ($health.browsers -and $health.browsers.Count -gt 0) { break }
    Start-Sleep -Milliseconds 500
}
if ($health) {
    $names = @($health.browsers)
    if ($names.Count -gt 0) { Info ("browsers attached: " + ($names -join ', ')) }
    else { Warn2 "no browser attached yet - the worker may be blocked by Chrome's Keep/Remove review prompt" }
    Info ("relay runs: " + $(if ($health.relayEnabled) { 'enabled' } else { 'disabled' }))
    # D15: requests are addressed by name, so two browsers both called
    # 'default' silently replace each other on the bridge.
    if ($names -contains 'default') {
        Warn2 "this browser is named 'default' - set a distinct Browser name on the options page before running a two-browser relay"
    }
} else {
    Warn2 "could not query the agent on $AgentPort"
}

Write-Host "`n=== ready ===" -ForegroundColor Green
Write-Host "  agent    http://127.0.0.1:$AgentPort/health   (its window stays open)" -ForegroundColor Gray
Write-Host "  chrome   http://127.0.0.1:$Port/json/version" -ForegroundColor Gray
if ($extId) { Write-Host "  options  chrome-extension://$extId/options/index.html" -ForegroundColor Gray }
Write-Host "  Sites stay closed until Models -> click a model name." -ForegroundColor DarkGray
