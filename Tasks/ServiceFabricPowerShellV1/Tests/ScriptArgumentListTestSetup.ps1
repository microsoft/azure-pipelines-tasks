[CmdletBinding()]
param()

. $PSScriptRoot\..\..\..\Tests\lib\Initialize-Test.ps1
Register-Mock Invoke-ScriptArgumentSanitization
. $PSScriptRoot\SetupMocks.ps1
Register-Mock Get-VstsInput { "FilePath" } -- -Name ScriptType -Require
Register-Mock Get-VstsInput { "$PSScriptRoot/PassesScriptArgumentsAsValues_TargetScript.ps1" } -- -Name ScriptPath
Register-Mock Get-VstsPipelineFeature { $true } -- -FeatureName 'EnableServiceFabricPowerShellArgumentListInvocation'
$global:testToggleEnabled = $true
Register-Mock Get-VstsInput { $global:testScriptArguments } -- -Name ScriptArguments
$env:SF_POWERSHELL_TEST_VALUE = 'from env'
. $PSScriptRoot\..\..\..\Tasks\ServiceFabricPowerShellV1\ps_modules\ServiceFabricHelpers\Connect-ServiceFabricClusterFromServiceEndpoint.ps1

function Invoke-Task([string]$ScriptArguments) {
    $global:testScriptArguments = $ScriptArguments
    try {
        & $PSScriptRoot\..\ServiceFabricPowerShell.ps1
    }
    finally {
        $global:ErrorActionPreference = 'Stop' # Reset to stop.
    }
}

function Get-TaskTelemetry([string]$ScriptArguments) {
    $global:testScriptArguments = $ScriptArguments
    $prefix = '##vso[telemetry.publish area=TaskHub;feature=ServiceFabricPowerShellV1]'
    $telemetry = New-Object System.Collections.Generic.List[string]
    try {
        & $PSScriptRoot\..\ServiceFabricPowerShell.ps1 6>&1 |
            ForEach-Object {
                if ("$_".StartsWith($prefix)) {
                    $telemetry.Add("$_")
                }
            }
    }
    catch { }
    finally {
        $global:ErrorActionPreference = 'Stop' # Reset to stop.
    }

    , $telemetry.ToArray()
}

function ConvertFrom-TaskTelemetry([string]$Line) {
    $Line.Substring($Line.IndexOf(']') + 1) | ConvertFrom-Json
}
