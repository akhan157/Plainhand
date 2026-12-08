# Runs the README's one-line installer for one commit on a machine where Node.js is
# hidden from PATH, so the installer has to download its own. Used (twice) by
# .github/workflows/clean-machine-journey.yml.
#   scripts/ci-clean-install.ps1 <full commit sha>
param([Parameter(Mandatory = $true)][string]$Sha)
$ErrorActionPreference = "Stop"
$env:Path = ($env:Path -split ';' | Where-Object { $_ -and -not (Test-Path (Join-Path $_ 'node.exe')) }) -join ';'
if (Get-Command node -ErrorAction SilentlyContinue) { throw "Node.js is still on PATH; the machine is not clean." }
$env:PLAINHAND_VERSION = $Sha
$env:PLAINHAND_NO_START = "1"
# The README line, with this commit in place of main (the script and the app it installs).
# The installer exits the session when it finishes, so nothing can follow this line.
irm "https://raw.githubusercontent.com/akhan157/Plainhand/$Sha/install.ps1" | iex
