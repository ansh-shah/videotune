# Update this VideoTune folder to the latest GitHub release (Windows).
#
# Downloads the release zip, checks it against the release's SHA256SUMS, and
# copies its files over this folder. Chrome picks the new files up when you
# reload the extension. Run "Update VideoTune.bat" to start it.

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$Repo = 'ansh-shah/videotune'

function Fail([string]$Message) {
  Write-Host "Update failed: $Message" -ForegroundColor Red
  exit 1
}

try {
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
} catch { }

$dir = Split-Path -Parent $PSScriptRoot
$manifestPath = Join-Path $dir 'manifest.json'
if (-not (Test-Path -LiteralPath $manifestPath)) { Fail "$dir does not look like a VideoTune folder." }
$manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
if ($manifest.name -ne 'VideoTune') { Fail "$dir does not look like a VideoTune folder." }
if (Test-Path -LiteralPath (Join-Path $dir '.git')) {
  Fail "$dir is a git checkout. Update it with git instead, so your work isn't overwritten."
}

$current = [string]$manifest.version
Write-Host "Installed: VideoTune $current"
Write-Host 'Checking GitHub for the latest release...'

try {
  $release = Invoke-RestMethod -UseBasicParsing -Uri "https://api.github.com/repos/$Repo/releases/latest" -Headers @{ 'User-Agent' = 'VideoTune-updater' }
} catch { Fail 'could not reach GitHub.' }
$tag = [string]$release.tag_name
if ($tag -notmatch '^v\d+\.\d+\.\d+$') { Fail "GitHub did not return a release version (got '$tag')." }
$version = $tag.Substring(1)
Write-Host "Latest release: VideoTune $version"

$order = ([version]$current).CompareTo([version]$version)
if ($order -eq 0) { Write-Host 'You already have the latest version.'; exit 0 }
if ($order -gt 0) { Write-Host 'This copy is newer than the latest release. Nothing to do.'; exit 0 }

$work = Join-Path ([IO.Path]::GetTempPath()) ('videotune-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $work | Out-Null
try {
  $zipName = "videotune-$version.zip"
  $zipPath = Join-Path $work $zipName
  $sumsPath = Join-Path $work 'SHA256SUMS'
  $base = "https://github.com/$Repo/releases/download/$tag"

  Write-Host "Downloading $zipName..."
  try {
    Invoke-WebRequest -UseBasicParsing -Uri "$base/$zipName" -OutFile $zipPath
    Invoke-WebRequest -UseBasicParsing -Uri "$base/SHA256SUMS" -OutFile $sumsPath
  } catch { Fail "could not download $zipName or SHA256SUMS." }

  $expected = $null
  foreach ($line in Get-Content -LiteralPath $sumsPath) {
    $parts = $line.Trim() -split '\s+', 2
    if ($parts.Count -eq 2 -and $parts[1].TrimStart('*') -eq $zipName) { $expected = $parts[0].ToLowerInvariant(); break }
  }
  if (-not $expected) { Fail "SHA256SUMS has no entry for $zipName." }
  $actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $zipPath).Hash.ToLowerInvariant()
  if ($actual -ne $expected) { Fail 'the download does not match its checksum. Nothing was changed.' }
  Write-Host 'Checksum matches.'

  $stage = Join-Path $work 'stage'
  Expand-Archive -LiteralPath $zipPath -DestinationPath $stage
  $staged = Get-Content -LiteralPath (Join-Path $stage 'manifest.json') -Raw | ConvertFrom-Json
  if ([string]$staged.version -ne $version) { Fail "the zip does not contain VideoTune $version. Nothing was changed." }

  Write-Host 'Installing...'
  $stageRoot = (Resolve-Path -LiteralPath $stage).Path.TrimEnd('\') + '\'
  foreach ($file in Get-ChildItem -LiteralPath $stage -Recurse -File) {
    $rel = $file.FullName.Substring($stageRoot.Length)
    $target = Join-Path $dir $rel
    $parent = Split-Path -Parent $target
    if (-not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
    Copy-Item -LiteralPath $file.FullName -Destination $target -Force
  }

  Write-Host ''
  Write-Host "Updated to VideoTune $version."
  Write-Host 'In Chrome, open VideoTune settings and click Reload under Updates, then reload your video tabs.'
} finally {
  Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
}
