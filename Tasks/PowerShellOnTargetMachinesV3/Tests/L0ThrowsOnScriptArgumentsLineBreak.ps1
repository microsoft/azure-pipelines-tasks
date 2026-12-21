[CmdletBinding()]
param()

# Verifies that a line break in ScriptArguments throws unconditionally, before the sanitizer
# is ever reached, regardless of its feature-flag state.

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

    # The sanitizer must never be reached: the line-break check runs unconditionally, before
    # the sanitizer feature flags are even read. A throw here would fail this test.
    Unregister-Mock Get-SanitizerCallStatus
    Unregister-Mock Get-SanitizerActivateStatus
    Unregister-Mock Protect-ScriptArguments
    Register-Mock Get-SanitizerCallStatus { throw "Should not be called: the line-break check must run first" }
    Register-Mock Get-SanitizerActivateStatus { throw "Should not be called: the line-break check must run first" }
    Register-Mock Protect-ScriptArguments { throw "Should not be called: the line-break check must run first" }

    # Act/Assert.
    Assert-Throws {
        Get-RemoteScriptJobArguments
    } -MessagePattern "InvalidScriptArguments0*"

    Assert-WasCalled Protect-ScriptArguments -Times 0
}
