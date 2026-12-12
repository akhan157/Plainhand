# Runs the README's one-line installer on a machine where Node.js is hidden from PATH, so
# the installer has to download its own. Used by .github/workflows/clean-machine-journey.yml.
#
#   scripts/ci-clean-install.ps1 <full commit sha>   the installer and app of that commit
#   scripts/ci-clean-install.ps1 <vX.Y.Z>            the public download: the README line as
#                                                    written (main's installer), which must
#                                                    install that release
#
# PLAINHAND_HOME moves the install, as it does for install.ps1.
param([Parameter(Mandatory = $true)][string]$Ref)
$ErrorActionPreference = "Stop"
$Repo = "akhan157/Plainhand"
$env:Path = ($env:Path -split ';' | Where-Object { $_ -and -not (Test-Path (Join-Path $_ 'node.exe')) }) -join ';'
if (Get-Command node -ErrorAction SilentlyContinue) { throw "Node.js is still on PATH; the machine is not clean." }
$env:PLAINHAND_NO_START = "1"
if ($Ref -cmatch '^[0-9a-f]{40}$') {
  # A candidate commit: the README line with this commit in place of main.
  $script = "https://raw.githubusercontent.com/$Repo/$Ref/install.ps1"
  $env:PLAINHAND_VERSION = $Ref
  Write-Host "Installing commit $Ref with its own installer."
} elseif ($Ref -cmatch '^v[0-9]+\.[0-9]+\.[0-9]+$') {
  # The public download. When the tag is the newest release, nothing is pinned: this is the
  # README line exactly as a person pastes it. An older tag is pinned, and the log says so.
  $script = "https://raw.githubusercontent.com/$Repo/main/install.ps1"
  $latest = $null
  try { $latest = (Invoke-RestMethod -Uri "https://api.github.com/repos/$Repo/releases/latest" -Headers @{ "User-Agent" = "plainhand-ci" }).tag_name } catch { }
  if ($env:JOURNEY_REQUIRE_LATEST -eq "true" -or $latest -ceq $Ref) {
    Remove-Item Env:PLAINHAND_VERSION -ErrorAction SilentlyContinue
    Write-Host "Installing the public release with the README line as written (expecting $Ref)."
  } else {
    $env:PLAINHAND_VERSION = $Ref
    Write-Host "The newest release is $(if ($latest) { $latest } else { 'unknown' }), not ${Ref}: installing $Ref with PLAINHAND_VERSION=$Ref."
  }
} else {
  throw "Pass a full commit (40 hex characters) or a release tag such as v1.4.2, not '$Ref'."
}
# The README line. irm fails loudly on a bad download, so nothing empty is run.
# The installer exits the session when it finishes, so nothing can follow this line;
# the journey driver checks what it installed.
irm $script | iex
