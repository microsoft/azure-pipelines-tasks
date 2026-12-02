[CmdletBinding()]
param()

# Arrange.
. $PSScriptRoot\ScriptArgumentListTestSetup.ps1

# Act/Assert: telemetry contains only fixed values and counts, never argument text.
$telemetry = Get-TaskTelemetry '-Name ''secret value'' -Force extra'
Assert-AreEqual 1 $telemetry.Count
$data = ConvertFrom-TaskTelemetry $telemetry[0]
Assert-AreEqual $true $data.argumentListInvocation
Assert-AreEqual 'FilePath' $data.scriptType
Assert-AreEqual $false $data.rejected
Assert-AreEqual 2 $data.parameterCount
Assert-AreEqual 2 $data.valueCount
Assert-AreEqual $false ($telemetry[0] -match 'secret|extra|Force|PassesScriptArguments')

# Act/Assert: rejections publish a fixed reason, never argument text.
foreach ($case in @(
    @{ Arguments = '-Name $(Write-Output secret)'; Reason = 'NonConstantValue'; AstType = 'SubExpressionAst' },
    @{ Arguments = '-Name build; Write-Output secret'; Reason = 'MultipleStatements'; AstType = $null },
    @{ Arguments = '-Name build | Write-Output secret'; Reason = 'Pipeline'; AstType = $null },
    @{ Arguments = '-Name build > secret.txt'; Reason = 'Redirection'; AstType = $null },
    @{ Arguments = '-Name { Write-Output secret }'; Reason = 'ScriptBlock'; AstType = $null },
    @{ Arguments = '-Name "$env:SF_POWERSHELL_TEST_VALUE$(Write-Output secret)"'; Reason = 'ExpandableString'; AstType = 'SubExpressionAst' })) {
    $telemetry = Get-TaskTelemetry $case.Arguments
    Assert-AreEqual 1 $telemetry.Count
    $data = ConvertFrom-TaskTelemetry $telemetry[0]
    Assert-AreEqual $true $data.rejected
    Assert-AreEqual $case.Reason $data.reason
    Assert-AreEqual $case.AstType $data.astType
    Assert-AreEqual $false ($telemetry[0] -match 'secret|build|Write-Output')
}

# Act/Assert: with the org-level toggle off, arguments are invoked as before.
$global:testToggleEnabled = $false
$actual = Invoke-Task '-Name (Write-Output value)'
Assert-AreEqual 'value' $actual.Name
Assert-AreEqual 0 (Get-TaskTelemetry '-Name value').Count

Remove-Item Env:\SF_POWERSHELL_TEST_VALUE
Remove-Variable -Name testScriptArguments, testToggleEnabled -Scope Global
