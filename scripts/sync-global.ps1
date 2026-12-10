<#
.SYNOPSIS
  Sync the repo plugin files into the global Kilo plugin folder.

.DESCRIPTION
  Copies the repo's current plugin/auto-continue.ts (and, when present,
  v2/auto-continue-v2.ts) into ~/.config/kilo/plugin/ so the running host
  loads the latest version on next restart. Hash-compares source and
  destination, copies only when they differ, and prints the version
  constant found in the destination file.

.NOTES
  Run from anywhere. The global plugin folder is the one Kilo loads at
  startup; the repo copy is the source of truth. Restart Kilo after a
  sync for the new version to load.
#>
[CmdletBinding()]
param(
  [string]$RepoRoot = (Split-Path -Parent $PSScriptRoot),
  [string]$DestDir = (Join-Path $HOME ".config\kilo\plugin")
)

$ErrorActionPreference = "Stop"

function Copy-IfChanged([string]$Name, [string]$Source, [string]$Dest) {
  if (-not (Test-Path -LiteralPath $Source)) {
    Write-Host "SKIP $Name : source not found at $Source"
    return "skip"
  }
  $srcHash = (Get-FileHash -LiteralPath $Source -Algorithm SHA256).Hash
  if (Test-Path -LiteralPath $Dest) {
    $dstHash = (Get-FileHash -LiteralPath $Dest -Algorithm SHA256).Hash
    if ($srcHash -eq $dstHash) {
      Write-Host "OK   $Name : already in sync (SHA256 $srcHash)"
      return "ok"
    }
  }
  Copy-Item -LiteralPath $Source -Destination $Dest -Force
  $dstHash2 = (Get-FileHash -LiteralPath $Dest -Algorithm SHA256).Hash
  if ($dstHash2 -ne $srcHash) {
    throw "Hash mismatch after copy for $Name (src=$srcHash dst=$dstHash2)"
  }
  Write-Host "SYNC $Name : copied and verified (SHA256 $srcHash)"
  return "synced"
}

if (-not (Test-Path -LiteralPath $DestDir)) {
  New-Item -ItemType Directory -Path $DestDir -Force | Out-Null
}

$srcV1 = Join-Path $RepoRoot "plugin\auto-continue.ts"
$dstV1 = Join-Path $DestDir "auto-continue.ts"
$srcV2 = Join-Path $RepoRoot "v2\auto-continue-v2.ts"
$dstV2 = Join-Path $DestDir "auto-continue-v2.ts"

$resultV1 = Copy-IfChanged "auto-continue.ts (v1)" $srcV1 $dstV1
$resultV2 = Copy-IfChanged "auto-continue-v2.ts (v2)" $srcV2 $dstV2

$globalVersion = "unknown"
if (Test-Path -LiteralPath $dstV1) {
  $m = Select-String -LiteralPath $dstV1 -Pattern 'PLUGIN_VERSION = "([^"]+)"' | Select-Object -First 1
  if ($m) { $globalVersion = $m.Matches[0].Groups[1].Value }
}
$repoVersion = "unknown"
if (Test-Path -LiteralPath $srcV1) {
  $m = Select-String -LiteralPath $srcV1 -Pattern 'PLUGIN_VERSION = "([^"]+)"' | Select-Object -First 1
  if ($m) { $repoVersion = $m.Matches[0].Groups[1].Value }
}

Write-Host ""
Write-Host "Repo version:   $repoVersion"
Write-Host "Global version: $globalVersion"
Write-Host "Synced: v1=$resultV1 v2=$resultV2"
if ($resultV1 -eq "synced" -or $resultV2 -eq "synced") {
  Write-Host "Restart Kilo for the new version to load. Verify with the heartbeat line:"
  Write-Host "  tail of $DestDir\auto-continue.log should show version=$globalVersion"
} else {
  Write-Host "Global copy already matches the repo. No restart needed."
}
