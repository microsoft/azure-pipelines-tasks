[CmdletBinding()]
param()

# Arrange.
. $PSScriptRoot\ScriptArgumentListTestSetup.ps1

# Act/Assert: anything that is not a literal value is rejected.
foreach ($scriptArguments in @(
    '-Name build; Write-Output value',
    '-Name build | Write-Output value',
    '-Name (Write-Output value)',
    '-Name $(Write-Output value)',
    '-Name @{ k = (Write-Output value) }',
    '-Name { Write-Output value }',
    '-Name $someVariable',
    '-Name build > value.txt',
    '-Unknown $(Write-Output value)',
    '-Unknown:(Write-Output value)',
    '-Name "$env:SF_POWERSHELL_TEST_VALUE$(Write-Output value)"',
    '-Name @($someVariable)',
    '-Name @{ k = $someVariable }',
    '-Name @(Write-Output value)',
    '-Name @{ k = ''a'' | Write-Output }')) {
    Assert-Throws { Invoke-Task $scriptArguments } -MessagePattern "UnsupportedScriptArguments0*"
}

Remove-Item Env:\SF_POWERSHELL_TEST_VALUE
Remove-Variable -Name testScriptArguments, testToggleEnabled -Scope Global
