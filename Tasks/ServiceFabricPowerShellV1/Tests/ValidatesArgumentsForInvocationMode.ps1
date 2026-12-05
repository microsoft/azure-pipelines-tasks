[CmdletBinding()]
param()

# Arrange: the real sanitizer is used, with the org-level setting and all task flags enabled.
. $PSScriptRoot\..\..\..\Tests\lib\Initialize-Test.ps1
$originalEnableNewLogic = $env:AZP_75787_ENABLE_NEW_LOGIC
$env:AZP_75787_ENABLE_NEW_LOGIC = 'true'
Microsoft.PowerShell.Core\Import-Module $PSScriptRoot\..\ps_modules\Sanitizer -Force
. $PSScriptRoot\SetupMocks.ps1
Unregister-Mock Get-SanitizerActivateStatus
Register-Mock Get-VstsInput { "FilePath" } -- -Name ScriptType -Require
Register-Mock Get-VstsInput { "$PSScriptRoot/PassesScriptArgumentsAsValues_TargetScript.ps1" } -- -Name ScriptPath
Register-Mock Get-VstsInput { '-Name ''alpha; beta''' } -- -Name ScriptArguments
. $PSScriptRoot\..\..\..\Tasks\ServiceFabricPowerShellV1\ps_modules\ServiceFabricHelpers\Connect-ServiceFabricClusterFromServiceEndpoint.ps1

try {
    # Act/Assert: argument list invocation - only its own validation applies.
    Register-Mock Get-VstsPipelineFeature { $true }
    try {
        $actual = & $PSScriptRoot\..\ServiceFabricPowerShell.ps1
    }
    finally {
        $global:ErrorActionPreference = 'Stop' # Reset to stop.
    }

    Assert-AreEqual 'alpha; beta' $actual.Name

    # Act/Assert: string invocation - the sanitizer still applies.
    Unregister-Mock Get-VstsPipelineFeature
    Register-Mock Get-VstsPipelineFeature { $true } -ParametersEvaluator { $FeatureName -ne 'EnableServiceFabricPowerShellArgumentListInvocation' }
    Assert-Throws {
        try {
            & $PSScriptRoot\..\ServiceFabricPowerShell.ps1
        }
        finally {
            $global:ErrorActionPreference = 'Stop' # Reset to stop.
        }
    } -MessagePattern "*ScriptArgsSanitized*"
}
finally {
    if ($null -eq $originalEnableNewLogic) {
        Remove-Item Env:\AZP_75787_ENABLE_NEW_LOGIC -ErrorAction SilentlyContinue
    }
    else {
        $env:AZP_75787_ENABLE_NEW_LOGIC = $originalEnableNewLogic
    }

    Remove-Module Sanitizer -ErrorAction SilentlyContinue
}