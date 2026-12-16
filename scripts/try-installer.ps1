# Installs shellBay, looks at what that leaves in Windows, and removes it again. Only for a computer without shellBay, such as GitHub's.
param([Parameter(Mandatory)][string]$Setup)
$ErrorActionPreference = 'Stop'
if (-not $env:CI) { throw 'This would replace the shellBay that is installed here' }
$dir = Join-Path $env:RUNNER_TEMP 'shellBay test'
$menus = 'Directory\shell', 'Directory\Background\shell', 'Drive\shell' | ForEach-Object { "HKCU:\Software\Classes\$_\shellBay" }
function Install { Start-Process $Setup -ArgumentList '/S', "/D=$dir" -Wait }
function Test-Menus { @($menus | Where-Object { Test-Path $_ }).Count }

Install
if ((Test-Menus) -ne 3) { throw "The menu entries were not added: $(Test-Menus) of 3" }
$line = (Get-ItemProperty "$($menus[0])\command").'(default)'
if ($line -ne "`"$dir\shellbay-app.exe`" --open `"%V`"") { throw "The menu runs: $line" }

# turned off by the person: an update must not bring it back
New-ItemProperty 'HKCU:\Software\shellBay' -Name NotInExplorer -Value 1 -PropertyType DWord -Force | Out-Null
$menus | ForEach-Object { Remove-Item $_ -Recurse }
Install
if ((Test-Menus) -ne 0) { throw 'An update brought the menu back' }
Remove-Item 'HKCU:\Software\shellBay' -Recurse
Install
if ((Test-Menus) -ne 3) { throw 'Installing again did not add the menu' }

Start-Process "$dir\uninstall.exe" -ArgumentList '/S', "_?=$dir" -Wait
if ((Test-Menus) -ne 0 -or (Test-Path 'HKCU:\Software\shellBay')) { throw 'Uninstalling left something behind' }
'The installer adds the menu, respects that it was turned off, and removes it'
