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
    [string]$Profile = "",
    [int]$Port = 9222,
    [string]$Url = "chrome://extensions",
    [switch]$NoExtension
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
if (-not $Profile) {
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
            $Profile = $DiscoveredProfiles[0]
        } elseif ($idx -ge 1 -and $idx -le $DiscoveredProfiles.Count) {
            $Profile = $DiscoveredProfiles[$idx - 1]
        } elseif ($idx -eq $isolatedIdx) {
            $Profile = "Isolated"
        } else {
            $Profile = $DiscoveredProfiles[0]
        }
    } else {
        $Profile = "Default"
    }
}

# Determine subfolder name
if ($Profile -eq "Isolated") {
    $SubFolder = "isolated"
} else {
    $SubFolder = Get-SubFolderName $Profile
}

$TargetProfileDir = Join-Path -Path $BaseProfileDir -ChildPath $SubFolder
if (-not (Test-Path $TargetProfileDir)) {
    New-Item -ItemType Directory -Path $TargetProfileDir -Force | Out-Null
}

Write-Host "`n[1/4] Stopping any running Chrome processes..." -ForegroundColor Yellow
Stop-Process -Name chrome -Force -ErrorAction SilentlyContinue
Start-Sleep -Seconds 1

# Copy profile if a system profile was selected
if ($Profile -ne "Isolated") {
    $SourceProfilePath = Join-Path -Path $ChromeUserData -ChildPath $Profile
    $DestProfileFolder = Join-Path -Path $TargetProfileDir -ChildPath "Default"
    
    if (Test-Path $SourceProfilePath) {
        Write-Host "[2/4] Syncing profile '$Profile' to '$TargetProfileDir'..." -ForegroundColor Yellow
        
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
    "--remote-allow-origins=*",
    "--remote-debugging-address=127.0.0.1",
    "--disable-infobars",
    "--no-first-run",
    "--no-default-browser-check",
    "--user-data-dir=`"$TargetProfileDir`"",
    "--profile-directory=`"Default`""
)

# Add extension loading if present and not disabled
$ExtPath = Join-Path -Path $PSScriptRoot -ChildPath "..\extension" | Resolve-Path -ErrorAction SilentlyContinue
if (-not $NoExtension -and $ExtPath -and (Test-Path (Join-Path $ExtPath "manifest.json"))) {
    $ArgList += "--load-extension=`"$ExtPath`""
    Write-Host "Auto-loading extension from: $ExtPath" -ForegroundColor Cyan
}

if ($Url) {
    $ArgList += $Url
}

Write-Host "[3/4] Launching Chrome from: $ChromePath" -ForegroundColor Yellow
Write-Host "      Profile: $Profile -> $TargetProfileDir" -ForegroundColor Cyan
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
