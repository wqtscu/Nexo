[CmdletBinding()]
param([string]$OutputDirectory,[switch]$Test)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if (!$OutputDirectory) { $OutputDirectory = Join-Path $PSScriptRoot '..\..\build\windows-host\bin' }
[void](New-Item -ItemType Directory -Force -Path $OutputDirectory)
$OutputDirectory = (Resolve-Path -LiteralPath $OutputDirectory).ProviderPath
$Compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$Exe = Join-Path $OutputDirectory 'Nexo.Account.exe'
& $Compiler /nologo /noconfig /platform:x64 /optimize+ /langversion:5 /codepage:65001 /target:exe /reference:System.dll /reference:System.Security.dll "/out:$Exe" "$PSScriptRoot\Account.cs"
if ($LASTEXITCODE) { throw 'Account helper build failed.' }
if ($Test) {
    # Exercise the same binary pipe as the desktop. StandardInput is a
    # StreamWriter and can prepend an encoding preamble before BaseStream.
    $Node = Join-Path $PSScriptRoot '..\..\runtime\node\node.exe'
    if (!(Test-Path -LiteralPath $Node -PathType Leaf)) {
        $Node = (Get-Command node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
    }
    & $Node "$PSScriptRoot\tests\account.cjs" $Exe
    if ($LASTEXITCODE) { throw 'Account helper round-trip failed.' }
}
