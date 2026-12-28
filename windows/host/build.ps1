# Rebuild the Windows x64 host. No elevation, Visual Studio or system-wide SDK installation.
[CmdletBinding()]
param(
    [string]$OutputDirectory,
    [string]$SdkPackage,
    [string]$LabelPackage,
    [switch]$Test
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$Version = '1.0.4370.26'
$Digest = '1c0dacac84b70109b3fd42f90c53a0ba942abc3a87590d7a4e0ccd86e4a06cf4'
$Project = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$Build = Join-Path $Project 'build\windows-host'
if (!$OutputDirectory) { $OutputDirectory = Join-Path $Build 'bin' }
$Compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (!(Test-Path -LiteralPath $Compiler)) { throw 'Install .NET Framework 4.8 for x64 first.' }
[void][IO.Directory]::CreateDirectory($Build)
if (!$SdkPackage) {
    $SdkPackage = Join-Path $Build "microsoft.web.webview2.$Version.nupkg"
    if (!(Test-Path -LiteralPath $SdkPackage)) {
        [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
        $Url = "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/$Version/microsoft.web.webview2.$Version.nupkg"
        Invoke-WebRequest -UseBasicParsing -Uri $Url -OutFile $SdkPackage
    }
}
$SdkPackage = (Resolve-Path -LiteralPath $SdkPackage).ProviderPath
if ((Get-FileHash -LiteralPath $SdkPackage -Algorithm SHA256).Hash -ne $Digest) {
    throw 'WebView2 SDK digest mismatch. Replace the package with the Microsoft NuGet release.'
}
$Sdk = Join-Path $Build "webview2-$Version-$($Digest.Substring(0,12))"
if (!(Test-Path -LiteralPath $Sdk)) {
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [System.IO.Compression.ZipFile]::ExtractToDirectory($SdkPackage,$Sdk)
}
[void](New-Item -ItemType Directory -Force -Path $OutputDirectory)
$OutputDirectory = (Resolve-Path -LiteralPath $OutputDirectory).ProviderPath
$LabelVersion = '0.16.11'
$LabelDigest = '7d39234d668e558b3d374d18116ed57021d7c0df482801f1e1db4f1db9314ec3'
if (!$LabelPackage) {
    $LabelPackage = Join-Path $Build "zxing.net.$LabelVersion.nupkg"
    if (!(Test-Path -LiteralPath $LabelPackage)) {
        [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
        $Url = "https://api.nuget.org/v3-flatcontainer/zxing.net/$LabelVersion/zxing.net.$LabelVersion.nupkg"
        Invoke-WebRequest -UseBasicParsing -Uri $Url -OutFile $LabelPackage
    }
}
$LabelPackage = (Resolve-Path -LiteralPath $LabelPackage).ProviderPath
if ((Get-FileHash -LiteralPath $LabelPackage -Algorithm SHA256).Hash -ne $LabelDigest) {
    throw 'Unexpected ZXing.Net package. Check the NuGet release.'
}
Add-Type -AssemblyName System.IO.Compression.FileSystem
$Labels = Join-Path $Build 'zxing.dll'
$Archive = [System.IO.Compression.ZipFile]::OpenRead($LabelPackage)
try {
    [System.IO.Compression.ZipFileExtensions]::ExtractToFile($Archive.GetEntry('lib/net48/zxing.dll'),$Labels,$true)
} finally { $Archive.Dispose() }
if ((Get-FileHash -LiteralPath $Labels -Algorithm SHA256).Hash -ne '52f00a43f9574a411009899a6236f3efb5b597fbae0f3163dfec9cbb0c1f4d38') {
    throw 'Unexpected sample label decoder.'
}
$Wpf = Join-Path (Split-Path -Parent $Compiler) 'WPF'
$Core = Join-Path $Sdk 'lib\net462\Microsoft.Web.WebView2.Core.dll'
$Forms = Join-Path $Sdk 'lib\net462\Microsoft.Web.WebView2.WinForms.dll'
$Options = @('/nologo','/noconfig','/platform:x64','/optimize+','/langversion:5','/codepage:65001',
    '/reference:System.dll','/reference:System.Core.dll')
if ($Test) {
    $TestExe = Join-Path $Build 'PolicyTests.exe'
    & $Compiler @Options '/target:exe' "/out:$TestExe" "$PSScriptRoot\Policy.cs" "$PSScriptRoot\tests\PolicyTests.cs"
    if ($LASTEXITCODE) { throw 'Failed to compile policy tests.' }
    & $TestExe
    if ($LASTEXITCODE) { throw 'Windows host policy tests failed.' }
}
$Options += @('/target:winexe','/reference:System.Web.Extensions.dll','/reference:System.Windows.Forms.dll',
    '/reference:System.Xaml.dll',"/reference:$Wpf\WindowsBase.dll","/reference:$Wpf\PresentationCore.dll","/reference:$Labels",
    '/reference:System.Security.dll','/reference:System.Drawing.dll',"/reference:$Core","/reference:$Forms",
    "/win32manifest:$PSScriptRoot\Nexo.manifest","/win32icon:$PSScriptRoot\Nexo.ico","/out:$OutputDirectory\Nexo.exe")
$Sources = @('Program.cs','SampleLabels.cs','WorkflowView.cs','DesktopCommands.cs','NodeSession.cs','Policy.cs','NativeDialogs.cs','CredentialVault.cs') |
    ForEach-Object { Join-Path $PSScriptRoot $_ }
& $Compiler @Options @Sources
if ($LASTEXITCODE) { throw 'Failed to compile Nexo.exe.' }
Copy-Item -LiteralPath $Core,$Forms,$Labels,"$Sdk\runtimes\win-x64\native\WebView2Loader.dll","$PSScriptRoot\Nexo.exe.config" -Destination $OutputDirectory -Force
Copy-Item -LiteralPath "$Sdk\LICENSE.txt" -Destination "$OutputDirectory\WebView2-LICENSE.txt" -Force
Copy-Item -LiteralPath "$Sdk\NOTICE.txt" -Destination "$OutputDirectory\WebView2-NOTICE.txt" -Force
if ($Test) {
    $LabelTests = Join-Path $Build 'SampleLabelTests.exe'
    & $Compiler '/nologo' '/platform:x64' '/target:exe' '/reference:System.Drawing.dll' "/reference:$Labels" "/out:$LabelTests" "$PSScriptRoot\tests\SampleLabelTests.cs"
    if ($LASTEXITCODE) { throw 'Failed to compile label tests.' }
    & $LabelTests "$OutputDirectory\Nexo.exe"
    if ($LASTEXITCODE) { throw 'Windows sample label tests failed.' }
}
Write-Output "Nexo Windows host built in $OutputDirectory"
