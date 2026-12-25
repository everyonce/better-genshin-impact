# The publisher may use one checkout's sources with another checkout's SDK and versioned releases.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string] $SourceRepository,
    [Parameter(Mandatory)][string] $ArtifactRoot
)
$ErrorActionPreference = 'Stop'
$source = [IO.Path]::GetFullPath($SourceRepository).TrimEnd('\', '/')
$artifacts = [IO.Path]::GetFullPath($ArtifactRoot).TrimEnd('\', '/')
if ([IO.Path]::GetFileName($artifacts) -ne 'artifacts') { return }
$owner = [IO.Path]::GetDirectoryName($artifacts)
if ($owner -eq $source) { return $source }

# External SDK directories and independent clones keep their own policy. Check Git's
# worktree registry as well as the on-disk owner because registrations can be stale.
if (!(Test-Path -LiteralPath (Join-Path $owner '.git'))) { return }
$registry = & git -C $source -c core.quotePath=false worktree list --porcelain
if ($LASTEXITCODE -ne 0) { throw "Could not read the worktree registry in $source." }
if ($registry -notcontains ('worktree ' + $owner.Replace('\', '/'))) { return }

# Git 2.30 on SIREN returns a relative path for the primary checkout.
function Resolve-PublisherCommonDirectory([string] $Checkout) {
    $common = & git -C $Checkout rev-parse --git-common-dir
    if ($LASTEXITCODE -ne 0 -or !$common) { throw "Could not identify the repository in $Checkout." }
    [IO.Path]::GetFullPath([IO.Path]::Combine($Checkout, $common)).TrimEnd('\', '/')
}
if ((Resolve-PublisherCommonDirectory $source) -eq (Resolve-PublisherCommonDirectory $owner)) {
    $owner
}
