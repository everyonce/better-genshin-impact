<# Install the two offline English pages, license notices and corresponding source patches. #>
[CmdletBinding()]
param(
    [Parameter(Mandatory)] [string] $WebAssetsRoot,
    [string] $OutputDirectory
)
$ErrorActionPreference = 'Stop'
$repo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))

# Validate before either publisher allocates space for a portable runtime.
foreach ($asset in @('Map\Editor\index.html', 'Web\ScriptRepo\index.html')) {
    $page = Join-Path $WebAssetsRoot $asset
    if (!(Test-Path -LiteralPath $page -PathType Leaf)) {
        throw "The release is missing $asset. Run Build/EnglishWeb/build.ps1 first."
    }

    $html = [IO.File]::ReadAllText($page)
    if ($html -notmatch '(?i)<html\b[^>]*\blang\s*=\s*["'']en(?:-[a-z]+)?["'']') {
        throw "$asset is missing its English language declaration. Run Build/EnglishWeb/build.ps1 to rebuild it."
    }
    if ($asset -eq 'Web\ScriptRepo\index.html') {
        # Vite removes these calls when it compiles the public web version.
        foreach ($name in @('hostObjects', 'repoWebBridge', 'GetRepoJson', 'GetSubscribedScriptPaths')) {
            if (!$html.Contains($name)) {
                throw "$asset cannot read the local script repository. Run Build/EnglishWeb/build.ps1 to rebuild it in single-file mode."
            }
        }
    }
}
if (!$OutputDirectory) { return }

foreach ($assetDirectory in @('Map\Editor', 'Web\ScriptRepo')) {
    $destination = Join-Path $OutputDirectory "Assets\$assetDirectory"
    New-Item -ItemType Directory -Path $destination -Force | Out-Null
    Get-ChildItem -LiteralPath (Join-Path $WebAssetsRoot $assetDirectory) |
        Copy-Item -Destination $destination -Recurse -Force
}
Copy-Item -LiteralPath (Join-Path $repo 'LICENSE') -Destination $OutputDirectory
Copy-Item -LiteralPath (Join-Path $repo 'Docs\English-Build.txt') -Destination $OutputDirectory
Copy-Item -LiteralPath (Join-Path $repo 'Docs\Local-Setup.txt') -Destination $OutputDirectory
$webSource = Join-Path $OutputDirectory 'English-Web-Source'
New-Item -ItemType Directory -Path $webSource -Force | Out-Null
foreach ($sourceItem in @('README.md', 'source.json', 'build.ps1', 'floor-names.json', 'floor-name-notes.md', 'patches', 'licenses')) {
    Copy-Item -LiteralPath (Join-Path $repo "Build\EnglishWeb\$sourceItem") -Destination $webSource -Recurse -Force
}
