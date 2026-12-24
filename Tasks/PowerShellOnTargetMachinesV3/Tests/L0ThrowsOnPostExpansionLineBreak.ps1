[CmdletBinding()]
param()

# Verifies a gap found in follow-up review: a line break that is NOT present in the raw
# ScriptArguments input, but that Protect-ScriptArguments re-introduces by expanding a
# $env:/${env:} reference whose value itself contains an embedded line break (see
# Expand-EnvVariables.ps1 - the expanded value is what reaches the sink), must still be
# rejected before reaching the sink - not just the pre-expansion raw value.

# Initialize test framework
. $PSScriptRoot\..\..\..\Tests\lib\Initialize-Test.ps1

# Source the Utility.ps1 under test
. $PSScriptRoot\..\Utility.ps1

$rawArguments = '-Name $env:TAINTED'

Register-Mock Get-VstsInput { return "FilePath" } -ParametersEvaluator { $Name -eq "ScriptType" }
Register-Mock Get-VstsInput { return "C:\scripts\deploy.ps1" } -ParametersEvaluator { $Name -eq "ScriptPath" }
Register-Mock Get-VstsInput { return $rawArguments } -ParametersEvaluator { $Name -eq "ScriptArguments" }

Register-Mock Get-SanitizerActivateStatus { return $true }
Register-Mock Get-VstsPipelineFeature { return $true } -ParametersEvaluator { $FeatureName -eq 'EnableScriptArgumentsNewlineValidation' }
Register-Mock Get-SanitizerCallStatus { return $true }

# Simulates what Protect-ScriptArguments really returns once it expands a $env: reference whose
# value contains an embedded line break: an array of tokens, one of which carries the line break.
Register-Mock Protect-ScriptArguments { return @("-Name", "value`nWrite-Output", "should-not-run") } -ParametersEvaluator { $InputArgs -eq $rawArguments }

# Act/Assert: the raw input has no line break, so the pre-sanitizer check must pass and
# Protect-ScriptArguments must run - but the final, post-expansion value must still be rejected.
Assert-Throws {
    Get-RemoteScriptJobArguments
} -MessagePattern "InvalidScriptArguments0*"

Assert-WasCalled Protect-ScriptArguments -Times 1
