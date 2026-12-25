<#
.SYNOPSIS
Stage an existing CUDA provider into a new sibling release without downloading or copying it.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$PreviousRelease,
    [Parameter(Mandatory)][string]$NewRelease
)

$ErrorActionPreference = 'Stop'
$previous = Get-Item -LiteralPath $PreviousRelease
$new = Get-Item -LiteralPath $NewRelease
if ($previous.Name -notmatch '^release-r\d+$' -or $new.Name -notmatch '^release-r\d+$' -or
        $previous.Parent.FullName -ne $new.Parent.FullName -or $previous.FullName -eq $new.FullName) {
    throw 'Select two different releases in the same artifacts directory.'
}

function Assert-LocalRuntimePath([IO.FileSystemInfo]$Item) {
    # Native libraries must stay inside the selected release.
    $entry = $Item
    while ($entry) {
        if (($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
            throw "Unexpected reparse point at $entry"
        }
        if ($entry -is [IO.FileInfo]) { $entry = $entry.Directory }
        else { $entry = $entry.Parent }
    }
}

$relative = 'BetterGI-English-win-x64/Plugins/OnnxRuntime/CUDA'
$source = Join-Path $previous.FullName $relative
$manifest = Get-Item -LiteralPath (Join-Path $previous.FullName 'gpu-runtime.json')
Assert-LocalRuntimePath $manifest
$json = [IO.File]::ReadAllText($manifest.FullName)
$listed = (ConvertFrom-Json $json -AsHashtable).localFiles
foreach ($required in @('onnxruntime.dll', 'onnxruntime_providers_cuda.dll', 'onnxruntime_providers_shared.dll')) {
    if (-not $listed[$required]) { throw "The provider manifest is missing $required." }
}

$destinationManifest = Join-Path $new.FullName $manifest.Name
Assert-LocalRuntimePath (Get-Item -LiteralPath (Join-Path $new.FullName 'BetterGI-English-win-x64/BetterGI.dll'))
if (Test-Path -LiteralPath $destinationManifest) { throw 'Target already has a GPU manifest.' }

# Refuse to mix two installations, and check each parent before creating a directory.
$target = $new.FullName
foreach ($part in $relative.Split('/')) {
    $target = Join-Path $target $part
    Assert-LocalRuntimePath ([IO.Directory]::CreateDirectory($target))
}
if (Get-ChildItem -LiteralPath $target -Force) { throw 'A CUDA provider is already present.' }

# A hard link keeps the DLL in the new package even after the previous release is retired.
foreach ($name in $listed.psbase.Keys) {
    if ($name -notmatch '^[A-Za-z0-9_-]+\.dll\z' -or $listed[$name] -notmatch '^[0-9a-f]{64}\z') {
        throw 'Invalid provider manifest.'
    }
    $file = Get-Item -LiteralPath (Join-Path $source $name)
    Assert-LocalRuntimePath $file
    $link = New-Item -ItemType HardLink -Path (Join-Path $target $name) -Target $file.FullName
    if ((Get-FileHash -LiteralPath $link.FullName).Hash -ne $listed[$name]) {
        throw "Library $name failed verification. Discard the partial release."
    }
}
Set-Content -LiteralPath $destinationManifest -Value $json -Encoding utf8NoBOM
