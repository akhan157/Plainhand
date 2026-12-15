param([Parameter(Mandatory=$true)][string]$Folder, [switch]$Signed)
$ErrorActionPreference = 'Stop'
if ($env:RUNNER_ENVIRONMENT -ne 'github-hosted') { throw 'Use a fresh GitHub Windows runner' }
$files = @(Get-ChildItem "$Folder/*.exe")
if ($files.Count -ne 1) { throw 'Expected one installer' }
$installer = $files[0].FullName
if ($Signed) { & "$PSScriptRoot/verify-signature.ps1" $installer }
$dest = Join-Path $env:RUNNER_TEMP ("ph-" + [guid]::NewGuid())
$binary = Join-Path $dest 'Plainhand.exe'
$remove = Join-Path $dest 'Uninstall Plainhand.exe'
foreach ($pass in 1,2) {
  $proc = Start-Process $installer -ArgumentList "/S /D=$dest" -PassThru -Wait
  if ($proc.ExitCode -ne 0 -or !(Test-Path $binary) -or !(Test-Path $remove)) { throw "Install $pass failed" }
  if ($Signed) {
    & "$PSScriptRoot/verify-signature.ps1" $binary
    & "$PSScriptRoot/verify-signature.ps1" $remove
  }
  if ($pass -eq 1) {
    $env:PLAINHAND_SMOKE_BINARY = $binary
    node "$PSScriptRoot/smoke.mjs"
    if ($LASTEXITCODE -ne 0) { throw 'Installed smoke failed' }
  }
}
$proc = Start-Process $remove -ArgumentList '/S' -PassThru -Wait
if ($proc.ExitCode -ne 0 -or (Test-Path $binary)) { throw 'Uninstall failed' }
