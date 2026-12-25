param([string]$Repository = (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)), [string]$PublishDirectory)
$ErrorActionPreference = 'Stop'
$taskRoot = (Resolve-Path -LiteralPath $Repository).Path
# Storage admission depends on retained program bytes and free space. Historical
# gameplay validation checkpoints remain evidence, not prerequisites for retirement.
$taskAdmission = @{ Repository = $taskRoot; Action = 'Status' }
if ($PublishDirectory) {
    $taskAdmission.Action = 'RecoverCapacity'
    $taskAdmission.PublishDirectory = $PublishDirectory
}
$taskStatusJson = & (Join-Path $PSScriptRoot '../../Build/Scripts/manage-release-retention.ps1') @taskAdmission
$taskStatus = $taskStatusJson | ConvertFrom-Json
$taskStatusJson
if (-not $taskStatus.ready) {
    $message = ("Storage preflight failed. Managed programs use {0:N2} of {1:N2} GiB, CUDA libraries use {2:N2} of {3:N2} GiB. The disk has {4:N2} GiB free ({5:N2} required)." -f
        ($taskStatus.buildBytes / 1GB), ($taskStatus.maximumBuildBytes / 1GB),
        ($taskStatus.cudaRuntimeBytes / 1GB), ($taskStatus.maximumCudaRuntimeBytes / 1GB),
        ($taskStatus.freeBytes / 1GB), ($taskStatus.minimumFreeBytes / 1GB))
    if ($PublishDirectory) {
        $message += ' Retention found no eligible previous release that would restore capacity.'
    }
    throw $message
}
