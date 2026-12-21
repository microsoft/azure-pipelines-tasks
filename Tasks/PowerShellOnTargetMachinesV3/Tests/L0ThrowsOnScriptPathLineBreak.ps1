[CmdletBinding()]
param()

# Verifies that a line break in ScriptPath also throws, for consistency with the
# ScriptArguments check.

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

    # The sanitizer must never be reached: the line-break check runs unconditionally, before
    # the sanitizer feature flags are even read. A throw here would fail this test.
    Unregister-Mock Get-SanitizerCallStatus
    Unregister-Mock Protect-ScriptArguments
    Register-Mock Get-SanitizerCallStatus { throw "Should not be called: the line-break check must run first" }
    Register-Mock Protect-ScriptArguments { throw "Should not be called: the line-break check must run first" }

    # Act/Assert.
    Assert-Throws {
        Get-RemoteScriptJobArguments
    } -MessagePattern "InvalidScriptPath0*"

    Assert-WasCalled Protect-ScriptArguments -Times 0
}
