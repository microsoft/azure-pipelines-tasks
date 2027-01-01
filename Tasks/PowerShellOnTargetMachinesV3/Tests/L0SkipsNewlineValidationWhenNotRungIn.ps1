[CmdletBinding()]
param()

# Verifies that a line break in ScriptArguments/ScriptPath does NOT throw when newline
# validation is not enforced (org-level sanitizer activation off, or the
# EnableScriptArgumentsNewlineValidation pipeline feature off). This is the ring-by-ring
# rollout contract: pipelines that have not opted into the newline-validation ring keep
# today's (pre-fix) behavior until they are rung in, instead of breaking unconditionally.

# Initialize test framework
. $PSScriptRoot\..\..\..\Tests\lib\Initialize-Test.ps1

# Source the Utility.ps1 under test
. $PSScriptRoot\..\Utility.ps1

function Invoke-WithArguments([string]$arguments) {
    Unregister-Mock Get-VstsInput
    Register-Mock Get-VstsInput { return "FilePath" } -ParametersEvaluator { $Name -eq "ScriptType" }
    Register-Mock Get-VstsInput { return "C:\scripts\deploy.ps1" } -ParametersEvaluator { $Name -eq "ScriptPath" }
    Register-Mock Get-VstsInput { return $arguments } -ParametersEvaluator { $Name -eq "ScriptArguments" }
    Register-Mock Get-VstsInput { return "" } -ParametersEvaluator { $Name -eq "InitializationScript" }
    Register-Mock Get-VstsInput { return "" } -ParametersEvaluator { $Name -eq "SessionVariables" }
    Register-Mock Get-VstsInput { return "stop" } -ParametersEvaluator { $Name -eq "ErrorActionPreference" }
    Register-Mock Get-VstsInput { return $false } -ParametersEvaluator { $Name -eq "failOnStderr" }
    Register-Mock Get-VstsInput { return $false } -ParametersEvaluator { $Name -eq "ignoreLASTEXITCODE" }
    Register-Mock Get-VstsInput { return "" } -ParametersEvaluator { $Name -eq "WorkingDirectory" }

    return Get-RemoteScriptJobArguments
}

$argsWithBreak = "-Param1 Value`nWrite-Output 'would be a bypass if this test is wrong'"

# Case 1: org-level sanitizer activation is off (AZP_75787_ENABLE_NEW_LOGIC off). The pipeline
# feature flag must never even be consulted in this state.
Unregister-Mock Get-SanitizerActivateStatus
Unregister-Mock Get-VstsPipelineFeature
Unregister-Mock Get-SanitizerCallStatus
Unregister-Mock Protect-ScriptArguments
Register-Mock Get-SanitizerActivateStatus { return $false }
Register-Mock Get-VstsPipelineFeature { throw "Should not be called: activation is already off" }
Register-Mock Get-SanitizerCallStatus { return $false }
Register-Mock Protect-ScriptArguments { throw "Should not be called" }

$result = Invoke-WithArguments $argsWithBreak
Assert-AreEqual $argsWithBreak $result.scriptArguments "a line break must not throw when sanitizer activation is off"

# Case 2: org-level activation is on, but the EnableScriptArgumentsNewlineValidation pipeline
# feature is off (this pipeline has not been rung in yet).
Unregister-Mock Get-SanitizerActivateStatus
Unregister-Mock Get-VstsPipelineFeature
Unregister-Mock Get-SanitizerCallStatus
Unregister-Mock Protect-ScriptArguments
Register-Mock Get-SanitizerActivateStatus { return $true }
Register-Mock Get-VstsPipelineFeature { return $false } -ParametersEvaluator { $FeatureName -eq 'EnableScriptArgumentsNewlineValidation' }
Register-Mock Get-SanitizerCallStatus { return $true }
Register-Mock Protect-ScriptArguments { return ,@("-Param1", "Value`nWrite-Output", "'would", "be", "a", "bypass", "if", "this", "test", "is", "wrong'") }

$result = Invoke-WithArguments $argsWithBreak
Assert-AreEqual $argsWithBreak $result.scriptArguments "a line break must not throw when the pipeline feature flag is off"
