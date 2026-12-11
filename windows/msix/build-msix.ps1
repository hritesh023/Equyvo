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
  [string]$OutputPath,
  [string]$PfxPath,
  [string]$PfxPassword,
  [string]$TimestampUrl = 'http://timestamp.digicert.com'
)

$ErrorActionPreference = 'Stop'
$scriptRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $MsiPath) { $MsiPath = Join-Path $scriptRoot '..\..\equyvo-windows.msi' }

function Find-SdkTool([string]$Name) {
  $kits = Join-Path ${env:ProgramFiles(x86)} 'Windows Kits\10\bin'
  $tool = Get-ChildItem $kits -Recurse -Filter $Name -ErrorAction SilentlyContinue |
    Where-Object { $_.FullName -match '\\x64\\' } |
    Sort-Object FullName -Descending |
    Select-Object -First 1
  if (-not $tool) { throw "$Name not found. Install the Windows 10/11 SDK." }
  return $tool.FullName
}

$MsiPath = (Resolve-Path $MsiPath).Path
$manifestPath = Join-Path $scriptRoot 'Package.appxmanifest'
if (-not (Test-Path $manifestPath)) { throw "Missing $manifestPath" }

[xml]$manifest = Get-Content $manifestPath
$identity = $manifest.Package.Identity
$version = $identity.Version
$name = $identity.Name
$publisher = $identity.Publisher
if ($publisher -match 'CN=Acronous$') {
  Write-Warning "Publisher is still the placeholder 'CN=Acronous'. Set Identity Publisher to your Partner Center value before uploading."
}
if ($version -notmatch '^\d+\.\d+\.\d+\.0$') {
  throw "Version '$version' must be x.y.z.0 for Store submission."
}

if (-not $OutputPath) {
  $outDir = Join-Path $scriptRoot '..\dist'
  $OutputPath = Join-Path $outDir "Equyvo-$version-x64.msix"
}
$outDir = Split-Path $OutputPath -Parent
New-Item -ItemType Directory -Force $outDir | Out-Null
$OutputPath = Join-Path (Resolve-Path $outDir).Path (Split-Path $OutputPath -Leaf)

$work = Join-Path $env:TEMP ("equyvo-msix-" + [guid]::NewGuid().ToString('N'))
$msiTarget = Join-Path $work 'msi'
$pkg = Join-Path $work 'package'
New-Item -ItemType Directory $msiTarget, $pkg | Out-Null

try {
  Write-Host "Extracting $MsiPath ..."
  $proc = Start-Process msiexec.exe -Wait -PassThru -ArgumentList @(
    '/a', "`"$MsiPath`"", '/qn', "TARGETDIR=`"$msiTarget`""
  )
  if ($proc.ExitCode -ne 0) { throw "msiexec /a failed with exit code $($proc.ExitCode)" }
  $appDir = Join-Path $msiTarget 'Equyvo'
  if (-not (Test-Path (Join-Path $appDir 'Equyvo.exe'))) { throw "Equyvo.exe not found after MSI extraction." }

  Write-Host "Assembling package layout ..."
  Copy-Item (Join-Path $scriptRoot 'Assets') $pkg -Recurse
  Copy-Item $manifestPath (Join-Path $pkg 'AppxManifest.xml')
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
} finally {
  Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue
}

