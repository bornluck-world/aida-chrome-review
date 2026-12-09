#Requires -Version 5.1
<#
    Install AIDA's prerequisites on Windows: Git, Node.js, the Visual C++
    runtime, Python, Visual Studio Code, the Codex extension for VS Code,
    Google's Antigravity CLI (agy), and Cloudflare's tunnel client (cloudflared).

    Everything comes through winget, from the publisher's own manifest:

      Git      Git.Git                      (git-for-windows)
      Node.js  OpenJS.NodeJS.LTS
      VC++     Microsoft.VCRedist.2015+.x64 (the local llama models need it)
      Python   Python.Python.3.<newest>     (python.org)
      VS Code  Microsoft.VisualStudioCode
      Codex    code --install-extension openai.chatgpt
      agy      Google's own installer, as Google publishes it:
               irm https://antigravity.google/cli/install.ps1 | iex
               (not through winget, so no checksum is checked for it)
      cloudflared  Cloudflare.cloudflared   (Manage -> MCP's tunnels need it)

    No checksums here, unlike the macOS script beside this one: a winget manifest
    carries the installer's SHA-256 and winget refuses a download that does not
    match it. Verifying it a second time would only be checking winget against
    itself.

    Safe to run again. A tool already installed, from anywhere (nvm, python.org,
    a portable Git, a VS Code installed by hand), is only reported, never
    installed a second time. Windows may ask for consent (UAC) for the ones that
    install for all users.

      .\pre-installation\install-windows.ps1           install what is missing
      .\pre-installation\install-windows.ps1 -DryRun   say what it would do, change nothing
#>
[CmdletBinding()]
param(
    [switch]$DryRun,
    [switch]$Help
)

$ErrorActionPreference = 'Stop'

$CodexExtension = 'openai.chatgpt'   # "Codex - OpenAI's coding agent" on the VS Code Marketplace

function Say  { param($m) Write-Host "==> " -ForegroundColor White -NoNewline; Write-Host $m }
function Ok   { param($m) Write-Host "  v " -ForegroundColor Green -NoNewline; Write-Host $m }
function Warn { param($m) Write-Host "  ! " -ForegroundColor Yellow -NoNewline; Write-Host $m }
function Die  { param($m) Write-Host "  x " -ForegroundColor Red -NoNewline; Write-Host $m; exit 1 }

if ($Help) {
    (Get-Help $PSCommandPath).Synopsis | Out-Null
    Get-Content $PSCommandPath | Select-Object -Skip 1 |
        ForEach-Object { if ($_ -match '^#>') { break }; $_ -replace '^\s{0,4}', '' } |
        Where-Object { $_ -notmatch '^<#' }
    exit 0
}

if ($env:OS -ne 'Windows_NT') { Die 'This script is for Windows.' }

<#
    The PATH this session was started with is not the PATH winget leaves behind.
    An installer writes the machine or user PATH in the registry, and a running
    process keeps the copy it was born with - so without this, every tool this
    script installs is still "not found" by the time the summary runs, and the
    `code` command needed for the extension is invisible.
#>
function Update-PathFromRegistry {
    $machine = [Environment]::GetEnvironmentVariable('Path', 'Machine')
    $user    = [Environment]::GetEnvironmentVariable('Path', 'User')
    $env:Path = (@($machine, $user) | Where-Object { $_ }) -join ';'
}

<#
    Whether a command is really there.

    Windows ships App Execution Aliases for `python.exe` and `python3.exe` in
    %LOCALAPPDATA%\Microsoft\WindowsApps whose only job is to open the Microsoft
    Store page for Python. They are on PATH and Get-Command finds them, so a
    plain lookup reports Python as installed on a machine that has none - the
    same trap as macOS's /usr/bin/python3 Xcode stub, which the script beside
    this one has its own guard for. Running one to find out is no good either:
    it opens the Store, which is the dialog this check exists to avoid.

    Being a zero-length reparse point does not settle it. **winget is delivered
    as an App Execution Alias too**, byte-for-byte the same kind of file, and a
    guard written on length alone declares winget missing on a machine that is
    running it. Measured here: both are 0 bytes, both `Archive, ReparsePoint`,
    neither exposes a link target.

    What separates them is whether a Store package stands behind the alias.
    App Installer provides winget's; nothing provides Python's until Python is
    installed from the Store. So an alias is taken at face value unless it is
    Python's and PythonSoftwareFoundation.Python* is absent - which also keeps
    a genuine Store Python, whose alias is real, from being installed twice.
#>
function Test-StorePlaceholder {
    param([string]$Path)
    $item = Get-Item -LiteralPath $Path -Force -ErrorAction SilentlyContinue
    if (-not $item -or $item.Length -ne 0) { return $false }              # a real program
    if ($item.FullName -notlike '*\Microsoft\WindowsApps\*') { return $false }
    if ([IO.Path]::GetFileNameWithoutExtension($item.Name) -notlike 'python*') { return $false }
    -not (Get-AppxPackage -Name 'PythonSoftwareFoundation.Python*' -ErrorAction SilentlyContinue)
}

function Have {
    param([string]$Name)
    $found = Get-Command $Name -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $found) { return $null }
    if (Test-StorePlaceholder $found.Source) { return $null }
    return $found.Source
}

<#
    Runs a program with what it writes to stderr kept from stopping the script.

    Windows PowerShell 5.1 turns every line a program writes to stderr into an
    error record once stderr is redirected - `2>$null` included - and under
    $ErrorActionPreference = 'Stop' the first one ends the script. Programs
    write harmless lines there: VS Code's code.cmd, on some machines, prints a
    crashpad "CreateFile: The system cannot find the file specified" before
    the extension list, and the run stopped at the Codex step on it
    (2026-12-10). 'Continue' here is local to this function; $LASTEXITCODE is
    still the program's. -Merge returns stderr's lines too, as text.
#>
function Invoke-Native {
    param([string]$Exe, [string[]]$Arguments = @(), [switch]$Merge)
    $ErrorActionPreference = 'Continue'
    if ($Merge) { & $Exe @Arguments 2>&1 | ForEach-Object { "$_" } }
    else { & $Exe @Arguments 2>$null }
}

function Get-VersionLine {
    # stdout first, so a warning on stderr is not taken for the version; stderr
    # only for a program that prints its version there.
    param([string]$Exe, [string[]]$Flags = @('--version'))
    try {
        $lines = @(Invoke-Native $Exe $Flags | Where-Object { "$_".Trim() })
        if (-not $lines) { $lines = @(Invoke-Native $Exe $Flags -Merge | Where-Object { "$_".Trim() }) }
        if ($lines) { [string]$lines[0] } else { '(version unavailable)' }
    } catch { '(version unavailable)' }
}

function Install-WithWinget {
    # -Optional: a failure is said and the script goes on, for what AIDA can
    # start without.
    param([string]$Id, [string]$Label, [switch]$Optional)
    if ($DryRun) { Write-Host "  would run: winget install --id $Id --exact"; return }
    # --disable-interactivity so a prompt cannot stall an unattended run, and
    # both agreement flags because a first-ever winget call otherwise stops to
    # ask for them.
    & winget install --id $Id --exact --silent --disable-interactivity `
        --accept-package-agreements --accept-source-agreements
    $code = $LASTEXITCODE
    # 0x8A150061: already installed. Reachable despite the check above when the
    # tool is installed but not on PATH, and it is not a failure.
    if ($code -ne 0 -and $code -ne -1978335135) {
        if ($Optional) { Warn "winget could not install $Label (exit $code). Run it yourself: winget install --id $Id"; return }
        Die "winget could not install $Label (exit $code)."
    }
    Update-PathFromRegistry
}

# --- winget itself --------------------------------------------------------------

if (-not (Have 'winget')) {
    Die @'
winget was not found. It comes with App Installer, from the Microsoft Store:
    https://apps.microsoft.com/detail/9nblggh4nns1
On Windows Server, or a machine with no Store, install App Installer from
    https://github.com/microsoft/winget-cli/releases
'@
}
Say "winget $((Invoke-Native 'winget' @('--version')) -join '')"

# --- Git --------------------------------------------------------------------------

Say 'Git'
$git = Have 'git'
if ($git) { Ok "already installed: $(Get-VersionLine $git)  ($git)" }
else { Install-WithWinget -Id 'Git.Git' -Label 'Git'; if (Have 'git') { Ok (Get-VersionLine 'git') } }

# --- Node.js ----------------------------------------------------------------------

Say 'Node.js'
$node = Have 'node'
if ($node) { Ok "already installed: $(Get-VersionLine $node)  ($node)" }
else { Install-WithWinget -Id 'OpenJS.NodeJS.LTS' -Label 'Node.js (LTS)'; if (Have 'node') { Ok (Get-VersionLine 'node') } }

# --- Visual C++ Redistributable ---------------------------------------------------
<#
    The runtime node-llama-cpp's prebuilt binaries link against, so a local
    llama model cannot load without it (D523). 2015 through 2022 share one
    runtime and one registry key, which says whether it is there and which
    version; no program to run to find out.
#>
function Get-VcRuntime {
    $key = Get-ItemProperty -LiteralPath 'HKLM:\SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\x64' -ErrorAction SilentlyContinue
    if ($key -and $key.Installed -eq 1) { return [string]$key.Version }
    return $null
}

Say 'Visual C++ Redistributable (x64)'
$vc = Get-VcRuntime
if ($vc) { Ok "already installed: $vc" }
else {
    Install-WithWinget -Id 'Microsoft.VCRedist.2015+.x64' -Label 'the Visual C++ Redistributable (x64)'
    $vc = Get-VcRuntime
    if ($vc) { Ok $vc }
}

# --- Python -------------------------------------------------------------------------

<#
    winget has no "latest Python": python.org publishes one package per minor
    version, Python.Python.3.0 through Python.Python.3.14 and counting, so the
    newest has to be worked out rather than named.

    By the number, never as text. Sorted as strings, "3.9" comes after "3.14",
    which would quietly install a Python five years old and pass every check
    this script makes.

    The ids are matched wherever they appear in the output rather than by column,
    because winget's table headers are localised and its widths move; a package
    id is neither.
#>
function Get-LatestPython {
    $text = (Invoke-Native 'winget' @('search', 'Python.Python', '--disable-interactivity', '--accept-source-agreements') -Merge) -join "`n"
    $minors = [regex]::Matches($text, 'Python\.Python\.3\.(\d+)') |
        ForEach-Object { [int]$_.Groups[1].Value } |
        Sort-Object -Unique
    if (-not $minors) { return $null }
    foreach ($minor in ($minors | Sort-Object -Descending)) {
        $id = "Python.Python.3.$minor"
        $shown = (Invoke-Native 'winget' @('show', '--id', $id, '--exact', '--disable-interactivity', '--accept-source-agreements') -Merge) -join "`n"
        if ($LASTEXITCODE -ne 0) { continue }
        # python.org ships alphas and betas under the same scheme. The macOS
        # script asks its API for pre_release=false; here the version string is
        # what says so.
        if ($shown -match 'Version:\s*(\S+)') {
            $version = $Matches[1]
            if ($version -match '[ab]|rc') { Warn "skipping $id ($version): not a final release"; continue }
            return [pscustomobject]@{ Id = $id; Version = $version }
        }
    }
    return $null
}

Say 'Python'
$python = Have 'python3'
if (-not $python) { $python = Have 'python' }
if ($python) {
    Ok "already installed: $(Get-VersionLine $python)  ($python)"
} else {
    $latest = Get-LatestPython
    if (-not $latest) { Die 'winget lists no final Python 3 release.' }
    Ok "$($latest.Id) $($latest.Version)"
    Install-WithWinget -Id $latest.Id -Label "Python $($latest.Version)"
    $installed = (Have 'python3'); if (-not $installed) { $installed = Have 'python' }
    if ($installed) { Ok (Get-VersionLine $installed) }
}

# --- Visual Studio Code ---------------------------------------------------------------

Say 'Visual Studio Code'
$code = Have 'code'
if ($code) {
    Ok "already installed: $code"
} else {
    Install-WithWinget -Id 'Microsoft.VisualStudioCode' -Label 'Visual Studio Code'
    $code = Have 'code'
}

<#
    VS Code's own installer puts `bin` on PATH, but only for the scope it
    installed into, and a per-user install of an app already present per-machine
    (or the reverse) can leave the shim somewhere this session cannot see. These
    are the two places its installer uses, checked before giving up on the
    extension.
#>
if (-not $code) {
    foreach ($candidate in @(
        (Join-Path $env:LOCALAPPDATA 'Programs\Microsoft VS Code\bin\code.cmd'),
        (Join-Path $env:ProgramFiles 'Microsoft VS Code\bin\code.cmd')
    )) {
        if (Test-Path -LiteralPath $candidate) { $code = $candidate; break }
    }
}

# --- the Codex extension ----------------------------------------------------------------

Say "VS Code extension: Codex ($CodexExtension)"
if (-not $code) {
    if ($DryRun) { Write-Host "  would run: code --install-extension $CodexExtension" }
    else { Die "VS Code's code command was not found." }
} elseif ((Invoke-Native $code @('--list-extensions')) -contains $CodexExtension) {
    Ok 'already installed'
} elseif ($DryRun) {
    Write-Host "  would run: code --install-extension $CodexExtension"
} else {
    Invoke-Native $code @('--install-extension', $CodexExtension, '--force') -Merge | ForEach-Object { Write-Host "  $_" }
    if ($LASTEXITCODE -ne 0) { Die "code --install-extension exited $LASTEXITCODE." }
}

# --- Google Antigravity CLI (agy) ----------------------------------------------------------
<#
    What AIDA runs for the Google Antigravity (agy) subscription (D512, D523).
    Found where it installs itself - ~\.gemini\bin, an older
    %LOCALAPPDATA%\agy\bin - or on PATH, and then never installed twice.
    Installed by Google's own script, exactly the line Google gives. A failure
    is said and the rest stands: agy is one subscription among several, not
    what AIDA needs to start.
#>
$AgyInstaller = 'https://antigravity.google/cli/install.ps1'
function Find-Agy {
    foreach ($candidate in @(
        (Join-Path $HOME '.gemini\bin\agy.exe'),
        $(if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA 'agy\bin\agy.exe' })
    )) {
        if ($candidate -and (Test-Path -LiteralPath $candidate)) { return $candidate }
    }
    return (Have 'agy')
}
function Get-AgyVersion([string]$Exe) {
    # agy has no --version: its updater writes agy.version.json beside it.
    try { (Get-Content -LiteralPath (Join-Path (Split-Path $Exe) 'agy.version.json') -Raw | ConvertFrom-Json).version }
    catch { 'version unknown' }
}

Say 'Google Antigravity CLI (agy)'
$agy = Find-Agy
if ($agy) { Ok "already installed: agy $(Get-AgyVersion $agy)  ($agy)" }
elseif ($DryRun) { Write-Host "  would run: irm $AgyInstaller | iex" }
else {
    try {
        Invoke-RestMethod $AgyInstaller | Invoke-Expression
        Update-PathFromRegistry
        $agy = Find-Agy
        if ($agy) { Ok "agy $(Get-AgyVersion $agy)  ($agy)" }
        else { Warn 'agy was installed but is not found yet; open a new terminal and run agy.' }
    } catch {
        Warn "Google's agy installer failed ($($_.Exception.Message)). Run it yourself: irm $AgyInstaller | iex"
    }
}

# --- Cloudflare Tunnel client (cloudflared) ------------------------------------------------
<#
    What Manage -> MCP runs to reach AIDA's MCP server from another machine
    (D613, D616). Found where AIDA looks for it - on PATH, then where winget's
    installer puts it - and then never installed twice. A failure is said and
    the rest stands: AIDA starts without it, and only the tunnels need it.
#>
function Find-Cloudflared {
    $found = Have 'cloudflared'
    if ($found) { return $found }
    foreach ($candidate in @(
        $(if (${env:ProgramFiles(x86)}) { Join-Path ${env:ProgramFiles(x86)} 'cloudflared\cloudflared.exe' }),
        $(if ($env:ProgramFiles) { Join-Path $env:ProgramFiles 'cloudflared\cloudflared.exe' }),
        $(if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA 'Microsoft\WinGet\Links\cloudflared.exe' })
    )) {
        if ($candidate -and (Test-Path -LiteralPath $candidate)) { return $candidate }
    }
    return $null
}

Say 'Cloudflare Tunnel client (cloudflared)'
$cloudflared = Find-Cloudflared
if ($cloudflared) { Ok "already installed: $(Get-VersionLine $cloudflared)  ($cloudflared)" }
else {
    Install-WithWinget -Id 'Cloudflare.cloudflared' -Label 'cloudflared' -Optional
    if (-not $DryRun) {
        $cloudflared = Find-Cloudflared
        if ($cloudflared) { Ok (Get-VersionLine $cloudflared) }
    }
}

# --- summary ------------------------------------------------------------------------------

Write-Host ''
Say "Done$(if ($DryRun) { ' (dry run: nothing was changed)' })"
foreach ($name in @('git', 'node', 'npm', 'python')) {
    $path = Have $name
    if ($path) { Write-Host ("  {0,-8} {1}" -f $name, (Get-VersionLine $path)) }
}
if ($code) { Write-Host ("  {0,-8} {1}" -f 'code', (Get-VersionLine $code)) }
if ($vc) { Write-Host ("  {0,-8} {1}" -f 'vc++', $vc) }
if ($agy) { Write-Host ("  {0,-8} {1}" -f 'agy', (Get-AgyVersion $agy)) }
if ($cloudflared) { Write-Host ("  {0,-8} {1}" -f 'cloudflared', (Get-VersionLine $cloudflared)) }

# Said at the end because it is the one thing this script cannot do for you: the
# PATH was refreshed inside this session only, and every other window still has
# the copy it started with.
if (-not $DryRun) {
    Warn 'Open a new terminal before using these elsewhere - a running shell keeps the PATH it started with.'
}
exit 0
