[CmdletBinding()]
param()

# Verifies that a line break in ScriptArguments throws when newline validation is enforced
# (org-level sanitizer activation ON and the EnableScriptArgumentsNewlineValidation pipeline
# feature ON), and that the throw happens before the sanitizer is ever reached.

# Initialize test framework
. $PSScriptRoot\..\..\..\Tests\lib\Initialize-Test.ps1

# Source the Utility.ps1 under test
. $PSScriptRoot\..\Utility.ps1

foreach ($lineBreak in @("`r", "`n", "`r`n")) {
    $arguments = "-Param1 Value${lineBreak}Write-Output 'should not run'"

    Unregister-Mock Get-VstsInput
    Register-Mock Get-VstsInput { return "FilePath" } -ParametersEvaluator { $Name -eq "ScriptType" }
    Register-Mock Get-VstsInput { return "C:\scripts\deploy.ps1" } -ParametersEvaluator { $Name -eq "ScriptPath" }
    Register-Mock Get-VstsInput { return $arguments } -ParametersEvaluator { $Name -eq "ScriptArguments" }

    Unregister-Mock Get-SanitizerActivateStatus
    Unregister-Mock Get-VstsPipelineFeature
    Unregister-Mock Get-SanitizerCallStatus
    Unregister-Mock Protect-ScriptArguments
    Register-Mock Get-SanitizerActivateStatus { return $true }
    Register-Mock Get-VstsPipelineFeature { return $true } -ParametersEvaluator { $FeatureName -eq 'EnableScriptArgumentsNewlineValidation' }

    # The sanitizer must never be reached: the line-break check runs before Protect-ScriptArguments.
    # A call here would fail this test.
    Register-Mock Get-SanitizerCallStatus { throw "Should not be called: the line-break check must run first" }
    Register-Mock Protect-ScriptArguments { throw "Should not be called: the line-break check must run first" }

    # Act/Assert.
    Assert-Throws {
        Get-RemoteScriptJobArguments
    } -MessagePattern "InvalidScriptArguments0*"

    Assert-WasCalled Protect-ScriptArguments -Times 0
}
