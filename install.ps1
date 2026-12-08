# One-command Windows install:
#   irm https://raw.githubusercontent.com/akhan157/Plainhand/main/install.ps1 | iex
# Downloads the app (and Node.js 22 when the computer has none), installs dependencies and Chromium, creates a plainhand
# launcher, and starts it. The workspace is kept separately.
$ErrorActionPreference = "Stop"
$Repo = "akhan157/Plainhand"
$HomeDir = if ($env:PLAINHAND_HOME) { $env:PLAINHAND_HOME } else { Join-Path $HOME ".plainhand" }
$BinDir = if ($env:PLAINHAND_BIN_DIR) { $env:PLAINHAND_BIN_DIR } else { Join-Path $HomeDir "bin" }
$App = Join-Path $HomeDir "app"
$Workspace = Join-Path $HomeDir "workspace"
# latest (default) = newest GitHub release; main = development version; a tag such as
# v1.1.2; or, for testing, a full commit or refs/heads/<branch>.
$Version = if ($env:PLAINHAND_VERSION) { $env:PLAINHAND_VERSION } else { "latest" }
$NoStart = ($env:PLAINHAND_NO_START -eq "1") -or ($args -contains "--no-start")

function Fail($message) {
  Write-Host $message -ForegroundColor Red
  exit 1
}

# Node.js: use the computer's own Node 22+ when it has one. Otherwise download the
# official build into ~\.plainhand\node (no admin rights, nothing else changes).
# The checksums are pinned here, not fetched beside the file.
$NodeVersion = "22.23.5"
$NodeDir = Join-Path $HomeDir "node"
function Test-Node {
  if (-not (Get-Command node -ErrorAction SilentlyContinue)) { return $false }
  if (-not (Get-Command npm.cmd -ErrorAction SilentlyContinue) -and -not (Get-Command npm -ErrorAction SilentlyContinue)) { return $false }
  try { return ([int](& node -p "process.versions.node.split('.')[0]") -ge 22) } catch { return $false }
}
if (Test-Path (Join-Path $NodeDir "node.exe")) { $env:Path = "$NodeDir;$env:Path" }
if (-not (Test-Node)) {
  $arch = if ($env:PROCESSOR_ARCHITECTURE -eq "ARM64") { "arm64" } else { "x64" }
  $nodeSha = @{ x64 = "4a191082e9706866830379d577d2cc8a50c776fcd9436a8d061b063ed0d9a0e3"; arm64 = "c1856817f611738c77534efbff8a5a17990593eab24046bc8d2c23a77a160d13" }[$arch]
  $nodeName = "node-v$NodeVersion-win-$arch"
  Write-Host "Downloading Node.js $NodeVersion for Plainhand (one time, about 35 MB)..."
  $nodeTemp = Join-Path ([System.IO.Path]::GetTempPath()) ("plainhand-node-" + [guid]::NewGuid().ToString("N"))
  New-Item -ItemType Directory -Path $nodeTemp -Force | Out-Null
  try {
    $nodeZip = Join-Path $nodeTemp "$nodeName.zip"
    try { Invoke-WebRequest -Uri "https://nodejs.org/dist/v$NodeVersion/$nodeName.zip" -OutFile $nodeZip -UseBasicParsing }
    catch { Fail "Could not download Node.js. Check your connection and run this again." }
    if ((Get-FileHash -Path $nodeZip -Algorithm SHA256).Hash.ToLower() -ne $nodeSha) { Fail "The Node.js download did not match its checksum. Nothing was installed." }
    Expand-Archive -Path $nodeZip -DestinationPath $nodeTemp -Force
    New-Item -ItemType Directory -Path $HomeDir -Force | Out-Null
    if (Test-Path $NodeDir) { Remove-Item -Path $NodeDir -Recurse -Force }
    Move-Item -Path (Join-Path $nodeTemp $nodeName) -Destination $NodeDir
  } finally {
    Remove-Item -Path $nodeTemp -Recurse -Force -ErrorAction SilentlyContinue
  }
  $env:Path = "$NodeDir;$env:Path"
  if (-not (Test-Node)) { Fail "Node.js was downloaded but does not start on this computer. Install it from https://nodejs.org and run this again." }
}

$temp = Join-Path ([System.IO.Path]::GetTempPath()) ("plainhand-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $temp -Force | Out-Null
try {
  if ($Version -eq "main") {
    $Ref = "refs/heads/main"; $Label = "development version (main)"
  } elseif ($Version -eq "latest") {
    try {
      $Tag = (Invoke-RestMethod -Uri "https://api.github.com/repos/$Repo/releases/latest" -Headers @{ "User-Agent" = "plainhand-installer" }).tag_name
    } catch { $Tag = $null }
    if ($Tag -notmatch '^v[0-9]') { throw "Could not find the latest Plainhand release. Check your connection, or set PLAINHAND_VERSION=main." }
    $Ref = "refs/tags/$Tag"; $Label = $Tag
  } elseif ($Version -match '^v[0-9]') {
    $Ref = "refs/tags/$Version"; $Label = $Version
  } elseif ($Version -cmatch '^[0-9a-f]{40}$') {
    # A full commit or a branch, so a pull request can install and test its own code.
    $Ref = $Version; $Label = "commit $($Version.Substring(0, 7))"
  } elseif ($Version -cmatch '^refs/heads/[A-Za-z0-9._/-]+$') {
    $Ref = $Version; $Label = "branch $($Version.Substring(11))"
  } else {
    throw "PLAINHAND_VERSION must be latest, main, a release tag such as v1.1.2, a full commit, or refs/heads/<branch>."
  }
  Write-Host "Downloading Plainhand $Label..."
  $zip = Join-Path $temp "plainhand.zip"
  Invoke-WebRequest -Uri "https://codeload.github.com/$Repo/zip/$Ref" -OutFile $zip -UseBasicParsing
  Expand-Archive -Path $zip -DestinationPath $temp -Force
  $src = Get-ChildItem -Path $temp -Directory | Where-Object { $_.Name -like "Plainhand-*" } | Select-Object -First 1
  if (-not $src) { throw "The download did not contain Plainhand." }

  New-Item -ItemType Directory -Path $HomeDir -Force | Out-Null
  $newApp = "$App.new"
  if (Test-Path $newApp) { Remove-Item -Path $newApp -Recurse -Force }
  New-Item -ItemType Directory -Path $newApp -Force | Out-Null
  Copy-Item -Path (Join-Path $src.FullName "*") -Destination $newApp -Recurse -Force

  Write-Host "Installing dependencies..."
  Push-Location $newApp
  try {
    $npm = if (Get-Command npm.cmd -ErrorAction SilentlyContinue) { "npm.cmd" } else { "npm" }
    & $npm ci --no-audit --no-fund --omit=dev
    if ($LASTEXITCODE -ne 0) { throw "npm ci failed." }
    Write-Host "Installing Chromium (first run only)..."
    & node "node_modules\playwright\cli.js" install chromium
    if ($LASTEXITCODE -ne 0) {
      Write-Host "Chromium did not install. Plainhand can still run; PDFs and form assistance need it." -ForegroundColor Yellow
    }
  } finally {
    Pop-Location
  }

  if (Test-Path $App) {
    if (Test-Path "$App.old") { Remove-Item -Path "$App.old" -Recurse -Force }
    Move-Item -Path $App -Destination "$App.old"
  }
  Move-Item -Path $newApp -Destination $App
  if (Test-Path "$App.old") { Remove-Item -Path "$App.old" -Recurse -Force }

  New-Item -ItemType Directory -Path $Workspace -Force | Out-Null
  New-Item -ItemType Directory -Path $BinDir -Force | Out-Null
  $launcher = Join-Path $BinDir "plainhand.cmd"
  @"
@echo off
if exist "$NodeDir\node.exe" set "PATH=$NodeDir;%PATH%"
node "$App\bin\plainhand.mjs" --data-root "$Workspace" %*
"@ | Set-Content -Path $launcher -Encoding ASCII

  $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
  if (-not $userPath) { $userPath = "" }
  if (($userPath -split ";") -notcontains $BinDir) {
    $nextPath = if ($userPath.Trim()) { "$userPath;$BinDir" } else { $BinDir }
    [Environment]::SetEnvironmentVariable("Path", $nextPath, "User")
    $env:Path = "$env:Path;$BinDir"
    Write-Host "Added $BinDir to your user PATH. Open a new terminal to use 'plainhand' there." -ForegroundColor Yellow
  }

  Write-Host ""
  Write-Host "Plainhand is installed."
  Write-Host "  Workspace: $Workspace"
  Write-Host "  Launcher:  $launcher"
  if ($NoStart) {
    Write-Host "Run: $launcher"
    exit 0
  }
  & $launcher
} finally {
  Remove-Item -Path $temp -Recurse -Force -ErrorAction SilentlyContinue
}
