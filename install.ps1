# Installs Canvas Timelapse into every Photoshop found (or the one given with -Photoshop).
param([string]$Photoshop, [switch]$Uninstall)
$ErrorActionPreference = 'Stop'

$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
    [Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) {
    # The elevated process may not see mapped or WSL drives, so hand it a local copy.
    $copy = Join-Path $env:TEMP ('CanvasTimelapse-' + [guid]::NewGuid())
    New-Item -ItemType Directory $copy | Out-Null
    foreach ($item in 'plugin', 'encoder', 'install.ps1') { Copy-Item (Join-Path $PSScriptRoot $item) $copy -Recurse }
    $list = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-NoExit', '-File', "`"$copy\install.ps1`"")
    if ($Photoshop) { $list += '-Photoshop', "`"$Photoshop`"" }
    if ($Uninstall) { $list += '-Uninstall' }
    Start-Process powershell.exe -Verb RunAs -ArgumentList $list
    return
}

if ($Photoshop) { $targets = @(Get-Item -LiteralPath $Photoshop) }
else { $targets = @(Get-ChildItem "$env:ProgramFiles\Adobe" -Directory -Filter 'Adobe Photoshop*' |
    Where-Object { Test-Path "$($_.FullName)\Photoshop.exe" }) }
if (-not $targets) { throw 'No Photoshop found. Pass its folder with -Photoshop.' }

foreach ($t in $targets) {
    $dest = Join-Path $t.FullName 'Plug-ins\Generator\canvas-timelapse'
    if (Test-Path -LiteralPath $dest) { Remove-Item -LiteralPath $dest -Recurse -Force }
    if ($Uninstall) { Write-Host "Removed from $($t.Name). Recordings were kept."; continue }

    New-Item -ItemType Directory -Force (Split-Path $dest) | Out-Null
    Copy-Item (Join-Path $PSScriptRoot 'plugin') $dest -Recurse
    & "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /optimize /unsafe /platform:x64 `
        /r:System.Drawing.dll "/out:$dest\TimelapseEncoder.exe" (Join-Path $PSScriptRoot 'encoder\TimelapseEncoder.cs')
    if ($LASTEXITCODE) { throw 'Could not compile the video encoder.' }
    Write-Host "Installed into $($t.Name)."
}
Write-Host 'Restart Photoshop to apply.'
