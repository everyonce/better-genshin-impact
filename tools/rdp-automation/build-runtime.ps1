<# Build a new portable release without modifying an installation that may be running. #>
[CmdletBinding()]
param(
    [ValidateRange(0, 1000000)] [int] $Release = 0,
    # Keep Debug publishing compatible with earlier calls; choose Release explicitly for latency trials.
    [ValidateSet('Debug', 'Release')] [string] $PublishConfiguration = 'Debug',
    # Optional shared directory containing the installed toolchain and versioned release outputs.
    [string] $ArtifactsDirectory,
    # Optional shared NuGet package cache when building a separate checkout.
    [string] $PackageCacheDirectory,
    # Number of the existing local release from which to share hash-verified CUDA binaries.
    [ValidateRange(1, 1000000)][int] $ShareCudaRuntimeFrom,
    # Optional shared Build/EnglishWeb/dist directory when publishing from a linked worktree.
    [string] $WebAssetsRoot
)

$ErrorActionPreference = 'Stop'

$repoRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
# Resolve caller-selected locations explicitly; drive-relative paths depend on hidden shell state.
foreach ($requestedPath in @($ArtifactsDirectory, $PackageCacheDirectory, $WebAssetsRoot)) {
    if (-not [string]::IsNullOrWhiteSpace($requestedPath) -and
        $requestedPath -notmatch '^(?:[A-Za-z]:[\\/]|\\\\)') {
        throw 'Shared artifact, package and web directories must be absolute Windows paths.'
    }
}
$artifactRoot = if ([string]::IsNullOrWhiteSpace($ArtifactsDirectory)) {
    Join-Path $repoRoot 'artifacts'
} else { [IO.Path]::GetFullPath($ArtifactsDirectory) }
$packageCache = if ([string]::IsNullOrWhiteSpace($PackageCacheDirectory)) {
    Join-Path $repoRoot 'packages'
} else { [IO.Path]::GetFullPath($PackageCacheDirectory) }
$sdkRoot = Join-Path $artifactRoot 'toolchain\dotnet'
$dotnetExe = Join-Path $sdkRoot 'dotnet.exe'
if (-not (Test-Path -LiteralPath $dotnetExe -PathType Leaf)) {
    throw "The installed .NET SDK is missing at $dotnetExe. This script does not install dependencies."
}

# Select a fresh version before retention can retire any superseded release.
if ($Release -eq 0) {
    $numbers = @(Get-ChildItem -LiteralPath $artifactRoot -Directory | ForEach-Object {
        if ($_.Name -match '^release-r([0-9]+)$') { [int]$Matches[1] }
    })
    $Release = if ($numbers.Count) { ($numbers | Measure-Object -Maximum).Maximum + 1 } else { 1 }
}
$releaseRoot = Join-Path $artifactRoot "release-r$Release"
$target = Join-Path $releaseRoot 'BetterGI-English-win-x64'
if (Test-Path -LiteralPath $releaseRoot) {
    throw "Release directory already exists: $releaseRoot. Choose an unused release number."
}

# When a linked checkout publishes here, apply the retention policy to the
# checkout that owns these releases. Keep arbitrary external directories unmanaged.
$retentionRoot = & (Join-Path $PSScriptRoot 'get-retention-repository.ps1') -SourceRepository $repoRoot -ArtifactRoot $artifactRoot
$retentionScript = Join-Path $repoRoot 'Build\Scripts\manage-release-retention.ps1'
$webInstaller = Join-Path $repoRoot 'Build\Scripts\copy-english-pages.ps1'
if (!$WebAssetsRoot) {
    foreach ($checkout in @($repoRoot, $retentionRoot)) {
        if (!$checkout) { continue }
        $dist = Join-Path $checkout 'Build\EnglishWeb\dist'
        if (Test-Path -LiteralPath $dist -PathType Container) { $WebAssetsRoot = $dist; break }
    }
}
if ($WebAssetsRoot) {
    & $webInstaller -WebAssetsRoot $WebAssetsRoot
} else {
    Write-Warning 'Offline map editor and script browser pages are missing. Run Build/EnglishWeb/build.ps1 to include them.'
}
$previous = $null
if ($PSBoundParameters.ContainsKey('ShareCudaRuntimeFrom')) {
    $previous = Join-Path $artifactRoot "release-r$ShareCudaRuntimeFrom"
}
if ($retentionRoot) {
    # The target doesn't exist yet. During cleanup and storage admission the only
    # extra package we need to protect is the one we'll link CUDA binaries from.
    $keepDuringBuild = if ($previous) { Join-Path $previous 'BetterGI-English-win-x64' } else { $target }
    $auditPrefix = Join-Path $artifactRoot "release-retention\build-r$Release"
    & $retentionScript -Repository $retentionRoot -Action Apply -PublishDirectory $keepDuringBuild -AuditPath "$auditPrefix-before.json" | Write-Verbose
    $admission = Join-Path $repoRoot 'tools\quest-pilot\check-storage-headroom.ps1'
    & $admission -Repository $retentionRoot -PublishDirectory $keepDuringBuild | Write-Verbose
}

# Keep the SDK and package cache local; restore the caller's process environment afterward.
$names = @('DOTNET_ROOT', 'DOTNET_CLI_HOME', 'NUGET_PACKAGES', 'MSBUILDDISABLENODEREUSE')
$previousEnvironment = @{}
foreach ($name in $names) { $previousEnvironment[$name] = [Environment]::GetEnvironmentVariable($name, 'Process') }
Push-Location $repoRoot
try {
    $env:DOTNET_ROOT = $sdkRoot
    $env:DOTNET_CLI_HOME = Join-Path $artifactRoot 'toolchain\dotnet-home'
    $env:NUGET_PACKAGES = $packageCache
    $env:MSBUILDDISABLENODEREUSE = '1'
    $sdkVersion = (& $dotnetExe --version).Trim()
    if ($LASTEXITCODE -ne 0 -or ([version]($sdkVersion -split '-')[0]).Major -lt 10) {
        throw 'Building this repository requires .NET SDK 10 or later.'
    }
    New-Item -ItemType Directory -Path $target | Out-Null

    # NuGet sources follow the existing machine/repository configuration and installed package cache.
    # The required solution build runs before publishing the same source into an isolated release.
    & $dotnetExe msbuild BetterGenshinImpact.sln -restore -p:Configuration=Debug -p:UseSharedCompilation=false -m:1 -nr:false -nologo -tl:off -clp:ErrorsOnly
    if ($LASTEXITCODE -ne 0) { throw "Solution build failed (exit $LASTEXITCODE). Partial release retained at $releaseRoot." }
    & $dotnetExe publish BetterGenshinImpact/BetterGenshinImpact.csproj -c $PublishConfiguration -r win-x64 --self-contained true -p:Platform=x64 -p:UseSharedCompilation=false -o $target -m:1 -nr:false -nologo -tl:off -clp:ErrorsOnly
    if ($LASTEXITCODE -ne 0) { throw "Publish failed (exit $LASTEXITCODE). Partial release retained at $releaseRoot." }

    if ($WebAssetsRoot) {
        & $webInstaller -WebAssetsRoot $WebAssetsRoot -OutputDirectory $target
    }

    # Record identity for later readiness and hot-replacement verification.
    $revision = (& git rev-parse HEAD).Trim()
    if ($LASTEXITCODE -ne 0) { throw 'Could not identify the repository revision.' }
    $dirty = @(& git status --porcelain)
    if ($LASTEXITCODE -ne 0) { throw 'Could not record source working tree status.' }
    & (Join-Path $PSScriptRoot 'register-build-identity.ps1') -TargetDirectory $target -SourceRevision $revision `
        -SdkVersion $sdkVersion -PublishConfiguration $PublishConfiguration -ValidationConfiguration Debug `
        -ValidationKind solution-build -WorkingTreeDirty ([bool]$dirty.Count) -PreserveWitness:([bool]$retentionRoot)
    if ($previous) {
        & (Join-Path $PSScriptRoot 'share-cuda-runtime.ps1') -PreviousRelease $previous -NewRelease $releaseRoot
    }
    if ($retentionRoot) {
        & $retentionScript -Repository $retentionRoot -Action Register -PublishDirectory $target | Write-Verbose
        & $retentionScript -Repository $retentionRoot -Action Apply -PublishDirectory $target -AuditPath "$auditPrefix-after.json" | Write-Verbose
    }
    Write-Output ([IO.File]::ReadAllText((Join-Path $releaseRoot 'build-manifest.json')))
}
finally {
    Pop-Location
    foreach ($name in $names) { [Environment]::SetEnvironmentVariable($name, $previousEnvironment[$name], 'Process') }
}
