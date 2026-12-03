[CmdletBinding()]
param()

. $PSScriptRoot\..\..\..\Tests\lib\Initialize-Test.ps1
. $PSScriptRoot\..\Utility.ps1

$remoteSharePath = '\\m\C$\a&b %TEMP% ^c;d $(x) "e"'
Register-Mock net
Try-CleanupPSDrive -Path $remoteSharePath
Assert-WasCalled net -Times 1 -ArgumentsEvaluator { $args.Count -eq 3 -and $args[0] -eq 'use' -and $args[1] -eq '/delete' -and $args[2] -eq $remoteSharePath }
Unregister-Mock net

# A missing connection must not surface as an error, whatever the error preference.
Assert-AreEqual 'Application' ((Get-Command net).CommandType.ToString())
$missingShare = "\\127.0.0.1\wmfc-missing-$([guid]::NewGuid().ToString('N'))"
foreach($errorPreference in @('Continue', 'Stop'))
{
    $cleanupOutput = @(& { $ErrorActionPreference = $errorPreference; Try-CleanupPSDrive -Path $missingShare } 2>&1)
    Assert-AreEqual 0 @($cleanupOutput | Where-Object { $_ -is [System.Management.Automation.ErrorRecord] }).Count
}
