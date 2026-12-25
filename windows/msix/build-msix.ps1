<#
.SYNOPSIS
  Builds the Equyvo MSIX for Microsoft Store submission from the built MSI.

.DESCRIPTION
  Extracts the Electron app from equyvo-windows.msi, combines it with the
  Store assets and Package.appxmanifest in this folder, and packs an MSIX with
  makeappx. The Store package is normally left UNSIGNED: Partner Center
  re-signs MSIX packages with a Microsoft certificate after certification.
  Pass -PfxPath only to sign for local test installs (the certificate subject
  must exactly match the Publisher in the manifest).

.EXAMPLE
  # Store upload package (unsigned)
  .\build-msix.ps1

.EXAMPLE
  # Local test package signed with your own certificate
  .\build-msix.ps1 -PfxPath C:\certs\codesign.pfx -PfxPassword secret
#>
[CmdletBinding()]
param(
  [string]$MsiPath,
  # Optional: package an already-built win-unpacked directory directly
  # (for example windows\dist\win-unpacked) and skip MSI extraction.
  [string]$AppDir,
  [string]$OutputPath,
  [string]$PfxPath,
  [string]$PfxPassword,
  [string]$TimestampUrl = 'http://timestamp.digicert.com',
  # Optional Partner Center -> Product identity overrides. Also read from
  # EQUYVO_STORE_IDENTITY / EQUYVO_STORE_PUBLISHER / EQUYVO_STORE_PUBLISHER_DISPLAY_NAME.
  [string]$IdentityName,
  [string]$Publisher,
  [string]$PublisherDisplayName,
  # Partner Center requires Package/Properties/DisplayName to exactly match
  # the reserved product name (which may differ from the app tile name).
  [string]$DisplayName
)

$ErrorActionPreference = 'Stop'
$scriptRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $MsiPath) { $MsiPath = Join-Path $scriptRoot '..\..\equyvo-windows.msi' }

function Find-SdkTool([string]$Name) {
  # 1) Explicit bin directory (for CI or a NuGet-extracted SDK BuildTools copy).
  if ($env:EQUYVO_SDK_BIN) {
    $candidate = Join-Path $env:EQUYVO_SDK_BIN $Name
    if (Test-Path $candidate) { return (Resolve-Path $candidate).Path }
  }
  # 2) Any matching tool already on PATH.
  $onPath = Get-Command $Name -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($onPath) { return $onPath.Source }
  # 3) Installed Windows 10/11 SDK.
  $kits = Join-Path ${env:ProgramFiles(x86)} 'Windows Kits\10\bin'
  $tool = Get-ChildItem $kits -Recurse -Filter $Name -ErrorAction SilentlyContinue |
    Where-Object { $_.FullName -match '\\x64\\' } |
    Sort-Object FullName -Descending |
    Select-Object -First 1
  if (-not $tool) {
    throw "$Name not found. Install the Windows 10/11 SDK (or set EQUYVO_SDK_BIN to a folder containing makeappx.exe and signtool.exe)."
  }
  return $tool.FullName
}

if (-not $AppDir) { $MsiPath = (Resolve-Path $MsiPath).Path }
$manifestPath = Join-Path $scriptRoot 'Package.appxmanifest'
if (-not (Test-Path $manifestPath)) { throw "Missing $manifestPath" }

if (-not $IdentityName) { $IdentityName = $env:EQUYVO_STORE_IDENTITY }
if (-not $Publisher) { $Publisher = $env:EQUYVO_STORE_PUBLISHER }
if (-not $PublisherDisplayName) { $PublisherDisplayName = $env:EQUYVO_STORE_PUBLISHER_DISPLAY_NAME }

[xml]$manifest = Get-Content $manifestPath
$identity = $manifest.Package.Identity
if ($IdentityName) { $identity.Name = $IdentityName }
if ($Publisher) { $identity.Publisher = $Publisher }
if ($PublisherDisplayName) { $manifest.Package.Properties.PublisherDisplayName = $PublisherDisplayName }
if ($DisplayName) {
  $manifest.Package.Properties.DisplayName = $DisplayName
  foreach ($app in $manifest.Package.Applications.Application) {
    foreach ($node in $app.ChildNodes) {
      if ($node.LocalName -eq 'VisualElements') {
        $node.SetAttribute('DisplayName', $DisplayName)
        foreach ($child in $node.ChildNodes) {
          if ($child.LocalName -eq 'DefaultTile') { $child.SetAttribute('ShortName', $DisplayName) }
        }
      }
    }
  }
}
$version = $identity.Version
$name = $identity.Name
$publisher = $identity.Publisher
if ($publisher -match 'CN=Acronous$') {
  Write-Warning "Publisher is still the placeholder 'CN=Acronous'. Set -Publisher (or EQUYVO_STORE_PUBLISHER) to Package/Identity/Publisher from Partner Center before uploading."
}
if ($version -notmatch '^\d+\.\d+\.\d+\.0$') {
  throw "Version '$version' must be x.y.z.0 for Store submission."
}

if (-not $OutputPath) {
  $outDir = Join-Path $scriptRoot '..\dist'
  $displayVersion = $version -replace '\.0$', ''
  $OutputPath = Join-Path $outDir "Equyvo-$displayVersion-x64.msix"
}
$outDir = Split-Path $OutputPath -Parent
New-Item -ItemType Directory -Force $outDir | Out-Null
$OutputPath = Join-Path (Resolve-Path $outDir).Path (Split-Path $OutputPath -Leaf)

$work = Join-Path $env:TEMP ("equyvo-msix-" + [guid]::NewGuid().ToString('N'))
$msiTarget = Join-Path $work 'msi'
$pkg = Join-Path $work 'package'
New-Item -ItemType Directory $msiTarget, $pkg | Out-Null

try {
  if ($AppDir) {
    $appDir = (Resolve-Path $AppDir).Path
    if (-not (Test-Path (Join-Path $appDir 'Equyvo.exe'))) { throw "Equyvo.exe not found in $appDir." }
  } else {
    Write-Host "Extracting $MsiPath ..."
    $proc = Start-Process msiexec.exe -Wait -PassThru -ArgumentList @(
      '/a', "`"$MsiPath`"", '/qn', "TARGETDIR=`"$msiTarget`""
    )
    if ($proc.ExitCode -ne 0) { throw "msiexec /a failed with exit code $($proc.ExitCode)" }
    $appDir = Join-Path $msiTarget 'Equyvo'
    if (-not (Test-Path (Join-Path $appDir 'Equyvo.exe'))) { throw "Equyvo.exe not found after MSI extraction." }
  }

  Write-Host "Assembling package layout ..."
  Copy-Item (Join-Path $scriptRoot 'Assets') $pkg -Recurse
  $manifestOut = Join-Path $pkg 'AppxManifest.xml'
  $manifest.Save($manifestOut)
  Copy-Item (Join-Path $appDir '*') $pkg -Recurse -Force

  Write-Host "Packing $OutputPath ..."
  $makeappx = Find-SdkTool 'makeappx.exe'
  & $makeappx pack /d $pkg /p $OutputPath /o
  if ($LASTEXITCODE -ne 0) { throw "makeappx failed with exit code $LASTEXITCODE" }

  if ($PfxPath) {
    Write-Host "Signing $OutputPath ..."
    $signtool = Find-SdkTool 'signtool.exe'
    $args = @('sign', '/fd', 'SHA256', '/td', 'SHA256', '/tr', $TimestampUrl,
      '/f', (Resolve-Path $PfxPath).Path)
    if ($PfxPassword) { $args += @('/p', $PfxPassword) }
    $args += $OutputPath
    & $signtool @args
    if ($LASTEXITCODE -ne 0) { throw "signtool failed with exit code $LASTEXITCODE" }
    & $signtool verify /pa /fd SHA256 /v $OutputPath
  }

  Write-Host ""
  Write-Host "Built: $OutputPath"
  Write-Host "Identity: $name | $publisher | $version"
  Write-Host "Store submission: upload this MSIX to Partner Center; Microsoft re-signs it with a Store certificate after certification."
  if ($publisher -match 'CN=Acronous$') {
    Write-Warning "This package still carries the placeholder publisher identity and will be rejected by Partner Center until rebuilt with your real Product identity."
  }
} finally {
  Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue
}

