<#
.SYNOPSIS
    One-command AIDA startup: agent on 8787, Chrome with CDP, the AIDA
    extension loaded, every web-chat site opened and its permission granted.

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
      1. agent first, so the extension has something to pair with the moment
         its worker starts
      2. Chrome next
      3. `Extensions.loadUnpacked` after launch, because `--load-extension`
         was removed from Chrome and is now *silently ignored* - no error, the
         extension simply never appears
      4. site tabs before grants, since the options page grants a permission
         per site and the probe needs a tab to find

.PARAMETER Port
    Chrome remote-debugging port. Default 9222.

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

.PARAMETER SkipGrants
    Open the site tabs but do not attempt permission grants.

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File start-aida.ps1 -ProfileName "Profile 1"

.EXAMPLE
    # second browser, keep the first alive
    powershell -ExecutionPolicy Bypass -File start-aida.ps1 -Port 9223 -Slot claude -NoKill -NoAgent
#>

param(
    [int]$Port = 9222,
    [int]$AgentPort = 8787,
    [string]$ProfileName = "",
    [string]$Slot = "",
    [switch]$NoKill,
    [switch]$NoAgent,
    [switch]$SkipGrants
)

$ErrorActionPreference = 'Stop'
$Root = $PSScriptRoot
$Cdp  = Join-Path $PSScriptRoot 'cdp'
$Sites = @('chatgpt', 'gemini', 'deepseek', 'kimi', 'grok', 'perplexity', 'claude')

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
Write-Host "    agent :8787  chrome :$Port  root $Root" -ForegroundColor DarkGray

# ---------------------------------------------------------------- 1. agent
Step 1 "Starting the agent on port $AgentPort..."
if ($NoAgent) {
    Info "-NoAgent set; assuming one is already running."
} elseif (Test-Endpoint "http://127.0.0.1:$AgentPort/health" 1 0) {
    Info "Already listening on $AgentPort - leaving it alone."
} else {
    # Visible window, and it stays open after a crash so the error is readable.
    #
    # Built with -f rather than interpolation: the inner command has its own
    # $variables and quotes.
    $agentTemplate = @'
$host.UI.RawUI.WindowTitle = "AIDA agent :{0}";
Set-Location "{1}";
Write-Host "AIDA agent - leave this window open" -ForegroundColor Cyan;
node agent/src/index.js;
Write-Host "";
Write-Host "agent exited" -ForegroundColor Red;
Read-Host "press Enter to close"
'@
    $agentCmd = $agentTemplate -f $AgentPort, $Root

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
        '-Port', $Port, '-Url', 'https://chatgpt.com/'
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

# ----------------------------------------------------------- 4. site tabs
Step 4 "Opening a tab per web-chat site..."
$openScript = @'
import { CdpSession } from './cdp.mjs';
const port = process.env.CHROME_PORT ?? '9222';
const urls = process.argv.slice(2);
const ver = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
const b = await CdpSession.connect(ver.webSocketDebuggerUrl);
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
for (const url of urls) {
  const host = new URL(url).host.replace(/^www\./, '');
  if (list.some((t) => t.type === 'page' && t.url.includes(host))) { console.log(`  have  ${host}`); continue; }
  await b.send('Target.createTarget', { url });
  console.log(`  open  ${host}`);
  await new Promise((r) => setTimeout(r, 900));
}
process.exit(0);
'@
$openPath = Join-Path $Cdp 'open-sites.tmp.mjs'
Set-Content -Path $openPath -Value $openScript -Encoding UTF8
try {
    & node $openPath `
        'https://chatgpt.com/' 'https://gemini.google.com/app' 'https://chat.deepseek.com/' `
        'https://www.kimi.com/' 'https://grok.com/' 'https://www.perplexity.ai/' 'https://claude.ai/new'
} finally {
    Remove-Item $openPath -ErrorAction SilentlyContinue
}
Info "give the tabs a moment to finish loading"
Start-Sleep -Seconds 6

# -------------------------------------------------------------- 5. grants
Step 5 "Granting each site's optional host permission..."
if ($SkipGrants) {
    Info "-SkipGrants set."
} else {
    foreach ($site in $Sites) {
        $out = & node (Join-Path $Cdp 'grant-site.mjs') $site 2>&1 | Out-String
        $out = $out.Trim()
        if ($out -match '"granted":true' -or $out -match 'already granted') { Ok "$site granted" }
        else { Warn2 "$site NOT granted - $out" }
    }
    Write-Host ""
    Warn2 "Chrome raises a native permission bubble that CDP cannot click."
    Warn2 "Any site left ungranted needs one manual Allow on the options page."
}

# -------------------------------------------------------------- 6. verify
Step 6 "Checking what AIDA can actually reach..."
try {
    $tokenPath = Join-Path $env:USERPROFILE '.aida\token'
    $health = Invoke-RestMethod "http://127.0.0.1:$AgentPort/health" -TimeoutSec 5
    Info ("browsers attached: " + (($health.browsers -join ', ')))
    if (Test-Path $tokenPath) {
        $token = (Get-Content $tokenPath -Raw).Trim()
        $sites = Invoke-RestMethod "http://127.0.0.1:$AgentPort/relay/sites" -TimeoutSec 90 `
                    -Headers @{ Authorization = "Bearer $token" }
        foreach ($s in $sites.sites) {
            $label = "{0,-11}" -f $s.id
            # READY is a weaker claim than it looks: it means the composer was
            # found, not that the site will answer.
            if ($s.ready) { Ok    "$label READY" }
            else          { Warn2 "$label $($s.reason)" }
        }
    } else {
        Warn2 "no ~/.aida/token yet - pair the extension, then re-run step 6 with: npm run chrome:targets"
    }
} catch {
    Warn2 "could not query the agent: $($_.Exception.Message)"
}

Write-Host "`n=== ready ===" -ForegroundColor Green
Write-Host "  agent    http://127.0.0.1:$AgentPort/health   (its window stays open)" -ForegroundColor Gray
Write-Host "  chrome   http://127.0.0.1:$Port/json/version" -ForegroundColor Gray
if ($extId) { Write-Host "  options  chrome-extension://$extId/options/index.html" -ForegroundColor Gray }
Write-Host "  READY means the composer was found - not that the site will answer." -ForegroundColor DarkGray
