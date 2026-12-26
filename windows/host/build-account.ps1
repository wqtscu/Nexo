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
    function Invoke-NexoAccountCheck([string]$Mode,[byte[]]$InputBytes,[bool]$ExpectFailure) {
        $p = New-Object System.Diagnostics.Process
        $p.StartInfo = New-Object System.Diagnostics.ProcessStartInfo
        $p.StartInfo.FileName = $Exe
        $p.StartInfo.Arguments = $Mode
        $p.StartInfo.UseShellExecute = $false
        $p.StartInfo.CreateNoWindow = $true
        $p.StartInfo.RedirectStandardInput = $true
        $p.StartInfo.RedirectStandardOutput = $true
        $mem = New-Object System.IO.MemoryStream
        try {
            [void]$p.Start()
            $p.StandardInput.BaseStream.Write($InputBytes, 0, $InputBytes.Length)
            $p.StandardInput.BaseStream.Close()
            $p.StandardOutput.BaseStream.CopyTo($mem)
            $p.WaitForExit()
            if ($ExpectFailure) {
                if (!$p.ExitCode -or $mem.Length) { throw 'Invalid input was accepted.' }
                return
            }
            if ($p.ExitCode -or !$mem.Length) { throw 'DPAPI check failed.' }
            return ,$mem.ToArray()
        } finally { $p.Dispose(); $mem.Dispose() }
    }
    [byte[]]$Original = [byte[]](0..255)
    [byte[]]$Encrypted = Invoke-NexoAccountCheck protect $Original $false
    [byte[]]$Restored = Invoke-NexoAccountCheck unprotect $Encrypted $false
    if ([Convert]::ToBase64String($Original) -cne [Convert]::ToBase64String($Restored)) { throw 'Binary round-trip failed.' }
    Invoke-NexoAccountCheck unprotect $Original $true
    Write-Output 'DPAPI synthetic binary round-trip and malformed input rejection passed.'
}
