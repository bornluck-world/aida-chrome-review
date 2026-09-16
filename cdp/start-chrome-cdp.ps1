<#
.SYNOPSIS
    Launches Chrome in remote debugging (CDP) mode by syncing selected profile(s) to cdp/profiles/.
    Supports single or multi-profile launch (e.g., '1, 3' launches two Chrome instances on ports 19222 and 19223).

.PARAMETER ProfileName
    Profile directory name ('Profile 1', 'Default', 'Isolated') or display name ('Tianler', 'Work').

.PARAMETER Port
    The remote debugging port to use. Default is 19222. Subsequent instances auto-increment.

.PARAMETER Url
    Optional URL to open on launch. Default is 'chrome://extensions'.

.PARAMETER NoExtension
    If set, skips auto-loading the AIDA extension.

.PARAMETER NoKill
    Leave existing Chrome instances running.

.PARAMETER Slot
    Suffix for the profile copy directory.

.PARAMETER ChromeArgs
    Extra flags appended to Chrome's own command line, space separated.

    A pass-through rather than a named feature: the launcher's job is starting
    Chrome, and teaching it what a proxy is would put half of proxy/capture.mjs
    in a PowerShell script where it cannot be tested.

.PARAMETER Headless
    Run with no window, for unattended background work. Off by default.

    Sign in to the profile headed at least once first: 2FA and CAPTCHAs need a
    window, and a headless browser has nowhere to show them. The profile is
    reused, so this is a one-time cost.
#>

param (
    [string]$ProfileName = "",
    [int]$Port = 19222,
    [string]$Url = "chrome://extensions",
    [switch]$NoExtension,
    [switch]$NoKill,
    [string]$Slot = "",
    [switch]$Headless,
    [string]$ChromeArgs = ""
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

# Array of selected profiles to launch
$SelectedProfiles = @()

if (-not $ProfileName) {
    if ([Environment]::UserInteractive) {
        Write-Host "`n=== Select Chrome Profile(s) ===" -ForegroundColor Cyan
        for ($i = 0; $i -lt $DiscoveredProfiles.Count; $i++) {
            $pFolder = $DiscoveredProfiles[$i]
            $friendly = if ($ProfileNames[$pFolder]) { " ($($ProfileNames[$pFolder]))" } else { "" }
            $subFolder = Get-SubFolderName $pFolder
            Write-Host " [$($i+1)] $pFolder$friendly -> cdp/profiles/$subFolder" -ForegroundColor White
        }
        $isolatedIdx = $DiscoveredProfiles.Count + 1
        Write-Host " [$isolatedIdx] Isolated Clean Profile -> cdp/profiles/isolated" -ForegroundColor White
        
        $selection = Read-Host "`nEnter profile number(s) separated by space/comma (e.g. 1 or 1,3) [Default: 1]"
        if (-not $selection.Trim()) {
            $SelectedProfiles += $DiscoveredProfiles[0]
        } else {
            $rawItems = $selection -split '[\s,]+'
            foreach ($item in $rawItems) {
                $idx = $item -as [int]
                if ($idx -ge 1 -and $idx -le $DiscoveredProfiles.Count) {
                    $SelectedProfiles += $DiscoveredProfiles[$idx - 1]
                } elseif ($idx -eq $isolatedIdx) {
                    $SelectedProfiles += "Isolated"
                }
            }
        }
    }
    if ($SelectedProfiles.Count -eq 0) {
        $SelectedProfiles = @("Default")
    }
} else {
    $SelectedProfiles = @($ProfileName)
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

# Launch each selected profile
$currentPort = $Port
$isFirst = $true

foreach ($targetProfile in $SelectedProfiles) {
    # Resolve display name to folder name
    $resolvedName = $targetProfile
    if ($resolvedName -ne "Isolated" -and $DiscoveredProfiles -notcontains $resolvedName) {
        $match = $ProfileNames.GetEnumerator() | Where-Object { $_.Value -eq $resolvedName } | Select-Object -First 1
        if ($match) {
            $resolvedName = $match.Key
        }
    }

    # Determine subfolder
    $SubFolder = if ($resolvedName -eq "Isolated") { "isolated" } else { Get-SubFolderName $resolvedName }
    if ($Slot) { $SubFolder = "$SubFolder-$Slot" }
    
    $TargetProfileDir = Join-Path -Path $BaseProfileDir -ChildPath $SubFolder
    if (-not (Test-Path $TargetProfileDir)) {
        New-Item -ItemType Directory -Path $TargetProfileDir -Force | Out-Null
    }

    if ($isFirst -and -not $NoKill) {
        Write-Host "`n[1/4] Stopping any running Chrome processes..." -ForegroundColor Yellow
        Stop-Process -Name chrome -Force -ErrorAction SilentlyContinue
        Start-Sleep -Seconds 1
    }

    # Seed a system profile once, then reuse the CDP copy forever.
    #
    # Re-copying on every launch overwrote cookies created inside this CDP
    # profile. Chrome's App-Bound Encryption cannot decrypt cookies copied to
    # another profile path anyway, so repeated sync both failed to preserve the
    # source login and destroyed the login made in the reusable CDP profile.
    # Existing Local State / Preferences count as an initialized profile so
    # profiles made by older AIDA versions are preserved too.
    $ProfileMarker = Join-Path $TargetProfileDir '.aida-profile-initialized'
    $ExistingPreferences = Join-Path $TargetProfileDir 'Default\Preferences'
    $ExistingLocalState = Join-Path $TargetProfileDir 'Local State'
    $ProfileInitialized =
        (Test-Path -LiteralPath $ProfileMarker) -or
        (Test-Path -LiteralPath $ExistingPreferences) -or
        (Test-Path -LiteralPath $ExistingLocalState)

    # Copy profile if system profile, but only for the initial seed.
    if ($resolvedName -ne "Isolated") {
        $SourceProfilePath = Join-Path -Path $ChromeUserData -ChildPath $resolvedName
        $DestProfileFolder = Join-Path -Path $TargetProfileDir -ChildPath "Default"
        
        if (-not $ProfileInitialized -and (Test-Path $SourceProfilePath)) {
            Write-Host "`n[2/4] Seeding profile '$resolvedName' into '$TargetProfileDir'..." -ForegroundColor Yellow
            robocopy "$ChromeUserData" "$TargetProfileDir" "Local State" /R:1 /W:1 /NJH /NJS /NDL /NC /NS | Out-Null
            robocopy "$SourceProfilePath" "$DestProfileFolder" /E /XF lockfile Singleton* *.tmp /XD "Cache" "Code Cache" "GPUCache" /R:1 /W:1 /NJH /NJS /NDL /NC /NS | Out-Null
            New-Item -ItemType File -Path $ProfileMarker -Force | Out-Null
        } elseif ($ProfileInitialized) {
            Write-Host "`n[2/4] Reusing persistent profile '$TargetProfileDir' (sessions preserved)." -ForegroundColor Yellow
        } else {
            Write-Error "Chrome profile '$resolvedName' was not found at '$SourceProfilePath'."
            exit 1
        }
    } else {
        if (-not $ProfileInitialized) {
            New-Item -ItemType File -Path $ProfileMarker -Force | Out-Null
            Write-Host "`n[2/4] Creating persistent isolated profile in '$TargetProfileDir'..." -ForegroundColor Yellow
        } else {
            Write-Host "`n[2/4] Reusing persistent isolated profile '$TargetProfileDir' (sessions preserved)." -ForegroundColor Yellow
        }
    }

    # Build arguments
    $ArgList = @(
        "--remote-debugging-port=$currentPort",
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

    # Appended last, so a caller's flag wins over a default above it. Used by
    # proxy/capture.mjs to add --proxy-server and --ignore-certificate-errors.
    if ($ChromeArgs) {
        $ArgList += ($ChromeArgs -split '\s+' | Where-Object { $_ })
    }

    # Headless. Measured with cdp/verify-headless.mjs on Chrome 151, not assumed:
    # Extensions.loadUnpacked works, the service worker starts, and chrome.power
    # / sidePanel / tabs / alarms / scripting / storage are all present.
    if ($Headless) {
        # Chrome's own UA, minus the word "Headless".
        #
        # This is not cosmetic and not optional. On a fresh profile, headless
        # was served Cloudflare's "Just a moment..." and never got past it,
        # while the identical headed run on an identically empty profile loaded
        # chatgpt.com fine. Setting the UA was the single change that fixed it.
        # Same machine, same profile, same account, same automation - the word
        # "Headless" was the whole difference.
        #
        # Derived from the binary rather than hardcoded, so it does not go stale
        # and start advertising a Chrome version that is not the one running.
        $ChromeMajor = (Get-Item $ChromePath).VersionInfo.ProductVersion.Split('.')[0]
        $HeadedUa = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/$ChromeMajor.0.0.0 Safari/537.36"

        $ArgList += @(
            # `new`, not the old headless: the old one cannot load extensions at all.
            "--headless=new",
            # Headless picks a small default viewport and every site adapter was
            # written against the desktop composer. Narrow is a different DOM.
            "--window-size=1280,900",
            # A hidden tab was measured on this project at 0 rAF frames in 3s
            # with setTimeout clamped to ~1 tick/second. The chat SPA still has
            # to process its own streamed reply, so it must not be throttled.
            "--disable-background-timer-throttling",
            "--disable-renderer-backgrounding",
            "--disable-backgrounding-occluded-windows",
            "--user-agent=`"$HeadedUa`""
        )
    }

    # --load-extension no longer works. Chrome removed it (verified silently
    # ignored on Chrome 150 — the extension simply never appears, with no error),
    # and --disable-features=DisableLoadExtensionCommandLineSwitch does not bring
    # it back. The replacement is the CDP `Extensions.loadUnpacked` command, which
    # cdp/load-extension.mjs calls after launch.
    $ExtPath = Join-Path -Path $PSScriptRoot -ChildPath "..\extension" | Resolve-Path -ErrorAction SilentlyContinue
    if (-not $NoExtension -and $ExtPath -and (Test-Path (Join-Path $ExtPath "manifest.json"))) {
        Write-Host "Extension will be loaded after launch: npm run chrome:load-ext" -ForegroundColor Cyan
    }

    if ($Url) { $ArgList += $Url }

    $modeLabel = if ($Headless) { " [headless]" } else { "" }
    Write-Host "[3/4] Launching Chrome ($resolvedName) on Port $currentPort$modeLabel..." -ForegroundColor Yellow
    Write-Host "      Profile: $resolvedName -> $TargetProfileDir" -ForegroundColor Cyan
    if ($Headless) {
        Write-Host "      No window will appear. Sign in headed first if this profile is new." -ForegroundColor Cyan
    }
    Start-Process $ChromePath -ArgumentList $ArgList

    Write-Host "[4/4] Verifying CDP connection on port $currentPort..." -ForegroundColor Yellow
    $Verified = $false
    $Endpoints = @("http://127.0.0.1:$currentPort/json/version", "http://localhost:$currentPort/json/version")

    for ($i = 1; $i -le 10; $i++) {
        Start-Sleep -Milliseconds 500
        foreach ($endpoint in $Endpoints) {
            try {
                $response = Invoke-RestMethod -Uri $endpoint -ErrorAction Stop
                if ($response) {
                    $Verified = $true
                    break
                }
            } catch {}
        }
        if ($Verified) { break }
    }

    if ($Verified) {
        Write-Host "Chrome Remote Debugging (CDP) is ONLINE on port $currentPort!" -ForegroundColor Green
    } else {
        Write-Warning "Chrome started on port $currentPort, but endpoint did not respond in time."
    }

    $currentPort++
    $isFirst = $false
}
