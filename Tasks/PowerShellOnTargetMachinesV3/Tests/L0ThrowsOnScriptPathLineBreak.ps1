[CmdletBinding()]
param()

# Verifies that a line break in ScriptPath also throws, for consistency with the
# ScriptArguments check, when newline validation is enforced.

# Initialize test framework
. $PSScriptRoot\..\..\..\Tests\lib\Initialize-Test.ps1

# Source the Utility.ps1 under test
. $PSScriptRoot\..\Utility.ps1

foreach ($lineBreak in @("`r", "`n", "`r`n")) {
    $scriptPath = "C:\scripts${lineBreak}deploy.ps1"

    Unregister-Mock Get-VstsInput
    Register-Mock Get-VstsInput { return "FilePath" } -ParametersEvaluator { $Name -eq "ScriptType" }
    Register-Mock Get-VstsInput { return $scriptPath } -ParametersEvaluator { $Name -eq "ScriptPath" }
    Register-Mock Get-VstsInput { return "-Param1 Value" } -ParametersEvaluator { $Name -eq "ScriptArguments" }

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
    } -MessagePattern "InvalidScriptPath0*"

    Assert-WasCalled Protect-ScriptArguments -Times 0
}
