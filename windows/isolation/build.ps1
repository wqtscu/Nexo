[CmdletBinding()]
param([string]$OutputDirectory)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if (!$OutputDirectory) { $OutputDirectory = Join-Path $PSScriptRoot '..\..\build\windows-host\bin' }
[void](New-Item -ItemType Directory -Force -Path $OutputDirectory)
$OutputDirectory = (Resolve-Path -LiteralPath $OutputDirectory).ProviderPath
$Compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$Options = @('/nologo','/noconfig','/platform:x64','/optimize+','/langversion:5','/codepage:65001',
    '/target:exe','/reference:System.dll','/reference:System.Core.dll','/reference:System.Security.dll',
    '/reference:System.Web.Extensions.dll',"/resource:$PSScriptRoot\runner.py,runner.py",
    "/resource:$PSScriptRoot\runtime.index,engine.index","/out:$OutputDirectory\Nexo.Isolate.exe")
$Sources = @('Program.cs','Native.cs','RuntimeCache.cs','Exec.cs') | ForEach-Object { Join-Path $PSScriptRoot $_ }
& $Compiler @Options @Sources
if ($LASTEXITCODE) { throw 'Nexo.Isolate build failed.' }
Write-Output "Built $OutputDirectory\Nexo.Isolate.exe. Repackage before using the new helper with Node."
