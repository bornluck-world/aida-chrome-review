<#
.SYNOPSIS
    Launches Chrome in remote debugging (CDP) mode by syncing the selected profile to cdp/profiles/default, cdp/profiles/Profile 1, etc.

.PARAMETER Profile
    Profile directory name (e.g. 'Default', 'Profile 1', 'Profile 2', 'Isolated').
    If omitted and interactive, prompts user to select from available profiles.

.PARAMETER Port
    The remote debugging port to use. Default is 9222.

.PARAMETER Url
    Optional URL to open on launch. Default is 'chrome://extensions'.

.PARAMETER NoExtension
    If set, skips auto-loading the AIDA extension.
#>

param (
    # Accepts either a folder name ('Profile 3') or the display name shown in
    # Chrome ('ZteBornluck'). Display names are what people actually recognise,
    # and folder numbering differs on every machine.
    [string]$ProfileName = "ZteBornluck",
    [int]$Port = 9222,
    [string]$Url = "chrome://extensions",
    [switch]$NoExtension,
    # Leave existing Chrome instances alone. Required when running a second
    # instance on another port — otherwise launching it kills the first.
    [switch]$NoKill,
    # Suffix for the profile copy, so parallel instances don't share a
    # user-data-dir. Chrome refuses to start two instances on the same one.
    [string]$Slot = ""
)

$ChromeUserData = "$env:LOCALAPPDATA\Google\Chrome\User Data"
$BaseProfileDir = Join-Path -Path $PSScriptRoot -ChildPath "profiles"

if (-not (Test-Path $BaseProfileDir)) {
    New-Item -ItemType Directory -Path $BaseProfileDir -Force | Out-Null
}

# Discover profiles & friendly names from Local State
$DiscoveredProfiles = @()
$ProfileNames = @{}
$LocalStatePath = Join-Path -Path $ChromeUserData -ChildPath "Local State"

if (Test-Path $LocalStatePath) {
    try {
        $localStateJson = Get-Content $LocalStatePath -Raw | ConvertFrom-Json
        $infoCache = $localStateJson.profile.info_cache
        if ($infoCache) {
            $infoCache.psobject.properties | ForEach-Object {
                $folder = $_.Name
                $displayName = $_.Value.name
                if ($folder -eq 'Default' -or $folder -like 'Profile *') {
                    $DiscoveredProfiles += $folder
                    $ProfileNames[$folder] = $displayName
                }
            }
        }
    } catch {}
}

if (-not $DiscoveredProfiles -and (Test-Path $ChromeUserData)) {
    $DiscoveredProfiles = Get-ChildItem -Path $ChromeUserData | 
        Where-Object { $_.PSIsContainer -and ($_.Name -eq 'Default' -or $_.Name -like 'Profile *') } | 
        Select-Object -ExpandProperty Name
}

if (-not $DiscoveredProfiles) {
    $DiscoveredProfiles = @("Default")
}

# Helper to map folder name to cdp/profiles subfolder name
function Get-SubFolderName([string]$pFolder) {
    if ($pFolder -eq "Default") {
        return "default"
    } else {
        return $pFolder
    }
}

# If no profile specified, prompt user or default
if (-not $ProfileName) {
    if ([Environment]::UserInteractive) {
        Write-Host "`n=== Select Chrome Profile ===" -ForegroundColor Cyan
        for ($i = 0; $i -lt $DiscoveredProfiles.Count; $i++) {
            $pFolder = $DiscoveredProfiles[$i]
            $friendly = if ($ProfileNames[$pFolder]) { " ($($ProfileNames[$pFolder]))" } else { "" }
            $subFolder = Get-SubFolderName $pFolder
            Write-Host " [$($i+1)] $pFolder$friendly -> cdp/profiles/$subFolder" -ForegroundColor White
        }
        $isolatedIdx = $DiscoveredProfiles.Count + 1
        Write-Host " [$isolatedIdx] Isolated Clean Profile -> cdp/profiles/isolated" -ForegroundColor White
        
        $selection = Read-Host "`nEnter profile number (1-$isolatedIdx) [Default: 1]"
        $idx = $selection -as [int]
        if (-not $selection -or $idx -eq 1) {
            $ProfileName = $DiscoveredProfiles[0]
        } elseif ($idx -ge 1 -and $idx -le $DiscoveredProfiles.Count) {
            $ProfileName = $DiscoveredProfiles[$idx - 1]
        } elseif ($idx -eq $isolatedIdx) {
            $ProfileName = "Isolated"
        } else {
            $ProfileName = $DiscoveredProfiles[0]
        }
    } else {
        $ProfileName = "Default"
    }
}

# Resolve a display name ('ZteBornluck') to its folder ('Profile 3').
# Folder numbering is assigned in creation order and differs per machine, so
# the display name is the only stable way to name a profile in a script.
if ($ProfileName -ne "Isolated" -and $DiscoveredProfiles -notcontains $ProfileName) {
    $match = $ProfileNames.GetEnumerator() | Where-Object { $_.Value -eq $ProfileName } | Select-Object -First 1
    if ($match) {
        Write-Host "Resolved profile '$ProfileName' -> folder '$($match.Key)'" -ForegroundColor Cyan
        $ProfileName = $match.Key
    } else {
        $known = ($ProfileNames.Values | Sort-Object) -join ', '
        Write-Error "No Chrome profile named '$ProfileName'. Available: $known"
        exit 1
    }
}

# Determine subfolder name
if ($ProfileName -eq "Isolated") {
    $SubFolder = "isolated"
} else {
    $SubFolder = Get-SubFolderName $ProfileName
}

if ($Slot) { $SubFolder = "$SubFolder-$Slot" }
$TargetProfileDir = Join-Path -Path $BaseProfileDir -ChildPath $SubFolder
if (-not (Test-Path $TargetProfileDir)) {
    New-Item -ItemType Directory -Path $TargetProfileDir -Force | Out-Null
}

Write-Host "`n[1/4] Stopping any running Chrome processes..." -ForegroundColor Yellow
if ($NoKill) {
    Write-Host "      (-NoKill) leaving existing Chrome instances running" -ForegroundColor DarkGray
} else {
    Stop-Process -Name chrome -Force -ErrorAction SilentlyContinue
    Start-Sleep -Seconds 1
}

# Copy profile if a system profile was selected
if ($ProfileName -ne "Isolated") {
    $SourceProfilePath = Join-Path -Path $ChromeUserData -ChildPath $ProfileName
    $DestProfileFolder = Join-Path -Path $TargetProfileDir -ChildPath "Default"
    
    if (Test-Path $SourceProfilePath) {
        Write-Host "[2/4] Syncing profile '$ProfileName' to '$TargetProfileDir'..." -ForegroundColor Yellow
        
        # Copy Local State config
        robocopy "$ChromeUserData" "$TargetProfileDir" "Local State" /R:1 /W:1 /NJH /NJS /NDL /NC /NS | Out-Null
        
        # Sync selected profile folder to cdp/profiles/<subfolder>/Default
        robocopy "$SourceProfilePath" "$DestProfileFolder" /E /XF lockfile Singleton* *.tmp /XD "Cache" "Code Cache" "GPUCache" /R:1 /W:1 /NJH /NJS /NDL /NC /NS | Out-Null
    }
} else {
    Write-Host "[2/4] Using clean isolated profile in '$TargetProfileDir'..." -ForegroundColor Yellow
}

# Locate Chrome executable
$ChromePaths = @(
    "C:\Program Files\Google\Chrome\Application\chrome.exe",
    "C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
    "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe"
)

$ChromePath = $ChromePaths | Where-Object { Test-Path $_ } | Select-Object -First 1

if (-not $ChromePath) {
    Write-Error "Google Chrome executable was not found in standard paths."
    exit 1
}

# Build arguments
$ArgList = @(
    "--remote-debugging-port=$Port",
    # NOTE: --remote-allow-origins=* was removed deliberately. Chrome added
    # that origin check to stop web pages connecting to a local debug port and
    # driving the browser; '*' turns it back off, and this profile holds real
    # cookies. Node CDP clients send no Origin header, so they don't need it.
    "--remote-debugging-address=127.0.0.1",
    "--disable-infobars",
    "--no-first-run",
    "--no-default-browser-check",
    "--user-data-dir=`"$TargetProfileDir`"",
    "--profile-directory=`"Default`""
)

# --load-extension no longer works. Chrome removed it (verified silently
# ignored on Chrome 150 — the extension simply never appears, with no error),
# and --disable-features=DisableLoadExtensionCommandLineSwitch does not bring
# it back. The replacement is the CDP `Extensions.loadUnpacked` command, which
# cdp/load-extension.mjs calls after launch.

if ($Url) {
    $ArgList += $Url
}

Write-Host "[3/4] Launching Chrome from: $ChromePath" -ForegroundColor Yellow
Write-Host "      Profile: $ProfileName -> $TargetProfileDir" -ForegroundColor Cyan
Write-Host "      Flags: $($ArgList -join ' ')" -ForegroundColor Gray
Start-Process $ChromePath -ArgumentList $ArgList

Write-Host "[4/4] Verifying CDP connection on port $Port..." -ForegroundColor Yellow

$Verified = $false
$Endpoints = @("http://127.0.0.1:$Port/json/version", "http://localhost:$Port/json/version")

for ($i = 1; $i -le 10; $i++) {
    Start-Sleep -Milliseconds 500
    foreach ($endpoint in $Endpoints) {
        try {
            $response = Invoke-RestMethod -Uri $endpoint -ErrorAction Stop
            if ($response) {
                $Verified = $true
                break
            }
        } catch {
            # Retrying
        }
    }
    if ($Verified) { break }
}

if ($Verified) {
    Write-Host "`nChrome Remote Debugging (CDP) is ONLINE!" -ForegroundColor Green
    Write-Host "----------------------------------------" -ForegroundColor Green
    Write-Host "Browser:            $($response.'Browser')" -ForegroundColor White
    Write-Host "Protocol Version:   $($response.'Protocol-Version')" -ForegroundColor White
    Write-Host "DevTools Endpoint:  http://127.0.0.1:$Port/json/version" -ForegroundColor White
    Write-Host "WebSocket Debugger: $($response.webSocketDebuggerUrl)" -ForegroundColor White
    Write-Host "----------------------------------------" -ForegroundColor Green
} else {
    Write-Warning "Chrome started, but CDP endpoint at http://127.0.0.1:$Port/json/version did not respond in time."
}
