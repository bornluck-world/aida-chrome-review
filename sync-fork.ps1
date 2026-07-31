[CmdletBinding()]
param(
    [string]$Branch = "master",
    [string]$SourceRemote = "upstream",
    [string]$DestinationRemote = "origin"
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

function Invoke-Git {
    param(
        [Parameter(Mandatory)]
        [string[]]$Arguments
    )

    & git @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw "Git command failed: git $($Arguments -join ' ')"
    }
}

function Test-GitRemote {
    param(
        [Parameter(Mandatory)]
        [string]$Name
    )

    & git remote get-url $Name *> $null
    return $LASTEXITCODE -eq 0
}

function Test-GitRef {
    param(
        [Parameter(Mandatory)]
        [string]$Ref
    )

    & git show-ref --verify --quiet $Ref
    return $LASTEXITCODE -eq 0
}

$repositoryRoot = (& git rev-parse --show-toplevel 2>$null)
if ($LASTEXITCODE -ne 0 -or -not $repositoryRoot) {
    throw "Run this script from inside a Git repository."
}

Set-Location $repositoryRoot

$workingTreeChanges = (& git status --porcelain)
if ($workingTreeChanges) {
    throw "The working tree has uncommitted changes. Commit or stash them before syncing."
}

if (-not (Test-GitRemote -Name $SourceRemote)) {
    throw "Source remote '$SourceRemote' does not exist."
}

if (-not (Test-GitRemote -Name $DestinationRemote)) {
    throw "Destination remote '$DestinationRemote' does not exist."
}

$originalBranch = (& git branch --show-current)
if (-not $originalBranch) {
    throw "Detached HEAD is not supported. Switch to a local branch before syncing."
}

try {
    Write-Host "Fetching parent ($SourceRemote) and child ($DestinationRemote)..."
    Invoke-Git -Arguments @("fetch", $SourceRemote, "--prune")
    Invoke-Git -Arguments @("fetch", $DestinationRemote, "--prune")

    $sourceRef = "refs/remotes/$SourceRemote/$Branch"
    $destinationRef = "refs/remotes/$DestinationRemote/$Branch"

    if (-not (Test-GitRef -Ref $sourceRef)) {
        throw "Parent branch '$SourceRemote/$Branch' does not exist."
    }

    if (-not (Test-GitRef -Ref $destinationRef)) {
        throw "Child branch '$DestinationRemote/$Branch' does not exist."
    }

    $counts = (& git rev-list --left-right --count "$DestinationRemote/$Branch...$SourceRemote/$Branch")
    if ($LASTEXITCODE -ne 0) {
        throw "Could not compare '$DestinationRemote/$Branch' with '$SourceRemote/$Branch'."
    }

    $countParts = $counts -split "\s+"
    $destinationOnlyCommits = [int]$countParts[0]
    $sourceOnlyCommits = [int]$countParts[1]

    if ($destinationOnlyCommits -gt 0) {
        throw "Child '$DestinationRemote/$Branch' has $destinationOnlyCommits commit(s) that are not in the parent. Refusing to overwrite them."
    }

    if ($sourceOnlyCommits -eq 0) {
        Write-Host "Child '$DestinationRemote/$Branch' is already synchronized with '$SourceRemote/$Branch'."
        return
    }

    Write-Host "Fast-forwarding local $Branch from parent $SourceRemote/$Branch..."
    Invoke-Git -Arguments @("switch", $Branch)
    Invoke-Git -Arguments @("merge", "--ff-only", "$SourceRemote/$Branch")

    Write-Host "Pushing $sourceOnlyCommits parent commit(s) to child $DestinationRemote/$Branch..."
    Invoke-Git -Arguments @("push", $DestinationRemote, "$Branch`:$Branch")
    Invoke-Git -Arguments @("fetch", $DestinationRemote, "--prune")

    $remainingDifference = (& git rev-list --left-right --count "$DestinationRemote/$Branch...$SourceRemote/$Branch")
    if ($LASTEXITCODE -ne 0) {
        throw "The child synchronization could not be verified."
    }

    $remainingParts = $remainingDifference -split "\s+"
    if ([int]$remainingParts[0] -ne 0 -or [int]$remainingParts[1] -ne 0) {
        throw "The child could not be verified as synchronized. Current difference: $remainingDifference"
    }

    Write-Host "Child '$DestinationRemote/$Branch' now matches parent '$SourceRemote/$Branch'."
}
finally {
    $currentBranch = (& git branch --show-current)
    if ($originalBranch -and $currentBranch -ne $originalBranch) {
        Write-Host "Returning to $originalBranch..."
        & git switch $originalBranch
        if ($LASTEXITCODE -ne 0) {
            Write-Warning "Sync finished, but Git could not return to branch '$originalBranch'."
        }
    }
}
