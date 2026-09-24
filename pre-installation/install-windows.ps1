#Requires -Version 5.1
<#
    Install AIDA's prerequisites on Windows: Git, Node.js, Python, Visual Studio
    Code, and the Codex extension for VS Code.

    Everything comes through winget, from the publisher's own manifest:

      Git      Git.Git                      (git-for-windows)
      Node.js  OpenJS.NodeJS.LTS
      Python   Python.Python.3.<newest>     (python.org)
      VS Code  Microsoft.VisualStudioCode
      Codex    code --install-extension openai.chatgpt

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

function Get-VersionLine {
    param([string]$Exe, [string[]]$Flags = @('--version'))
    try { (& $Exe @Flags 2>&1 | Select-Object -First 1) -as [string] } catch { '(version unavailable)' }
}

function Install-WithWinget {
    param([string]$Id, [string]$Label)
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
Say "winget $((& winget --version) -join '')"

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
    $text = (& winget search 'Python.Python' --disable-interactivity --accept-source-agreements 2>&1) -join "`n"
    $minors = [regex]::Matches($text, 'Python\.Python\.3\.(\d+)') |
        ForEach-Object { [int]$_.Groups[1].Value } |
        Sort-Object -Unique
    if (-not $minors) { return $null }
    foreach ($minor in ($minors | Sort-Object -Descending)) {
        $id = "Python.Python.3.$minor"
        $shown = (& winget show --id $id --exact --disable-interactivity --accept-source-agreements 2>&1) -join "`n"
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
} elseif ((& $code --list-extensions 2>$null) -contains $CodexExtension) {
    Ok 'already installed'
} elseif ($DryRun) {
    Write-Host "  would run: code --install-extension $CodexExtension"
} else {
    & $code --install-extension $CodexExtension --force
    if ($LASTEXITCODE -ne 0) { Die "code --install-extension exited $LASTEXITCODE." }
}

# --- summary ------------------------------------------------------------------------------

Write-Host ''
Say "Done$(if ($DryRun) { ' (dry run: nothing was changed)' })"
foreach ($name in @('git', 'node', 'npm', 'python')) {
    $path = Have $name
    if ($path) { Write-Host ("  {0,-8} {1}" -f $name, (Get-VersionLine $path)) }
}
if ($code) { Write-Host ("  {0,-8} {1}" -f 'code', ((& $code --version 2>$null) | Select-Object -First 1)) }

# Said at the end because it is the one thing this script cannot do for you: the
# PATH was refreshed inside this session only, and every other window still has
# the copy it started with.
if (-not $DryRun) {
    Warn 'Open a new terminal before using these elsewhere - a running shell keeps the PATH it started with.'
}
exit 0
