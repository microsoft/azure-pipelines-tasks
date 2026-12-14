[CmdletBinding()]
param()

# Arrange.
. $PSScriptRoot\ScriptArgumentListTestSetup.ps1

# Act/Assert: arguments are bound as values with the same parameter semantics.
$actual = Invoke-Task '-Name ''build; Write-Output value'' -Force -Co 5 -Settings @{ Port = 8080 } extra "$env:SF_POWERSHELL_TEST_VALUE!" $env:SF_POWERSHELL_TEST_VALUE'
Assert-AreEqual 'build; Write-Output value' $actual.Name
Assert-AreEqual $true $actual.Force.IsPresent
Assert-AreEqual 5 $actual.Count
Assert-AreEqual 8080 $actual.Settings.Port
Assert-AreEqual @('extra', 'from env!', 'from env') $actual.Args

# Act/Assert: parameters the script does not declare reach $args as text, in order.
$actual = Invoke-Task '-Name build -Unknown value -Other:5 -Flag'
Assert-AreEqual 'build' $actual.Name
Assert-AreEqual @('-Unknown', 'value', '-Other:', 5, '-Flag') $actual.Args

# Act/Assert: parameter names may contain any characters PowerShell allows.
$actual = Invoke-Task "-Name build -x?y 3 -a#b -a/b:1 -a`$b -Gr$([char]0xF6)sse value"
Assert-AreEqual 'build' $actual.Name
Assert-AreEqual @('-x?y', 3, '-a#b', '-a/b:', 1, '-a$b', "-Gr$([char]0xF6)sse", 'value') $actual.Args

# Act/Assert: a value after a switch is passed as a separate argument.
$actual = Invoke-Task '-Name build -Co 5 -Settings 1 -Force extra'
Assert-AreEqual $true $actual.Force.IsPresent
Assert-AreEqual 'build' $actual.Name
Assert-AreEqual @('extra') $actual.Args

# Act/Assert: parameter names with a colon are passed as written.
$actual = Invoke-Task '-Name: build -Force:$false -Co:5'
Assert-AreEqual 'build' $actual.Name
Assert-AreEqual $false $actual.Force.IsPresent
Assert-AreEqual 5 $actual.Count

# Act/Assert: escaped text in strings with $env: variables stays text.
$global:testEscapedTextRan = $false
$actual = Invoke-Task '-Name "$env:SF_POWERSHELL_TEST_VALUE`$(Set-Variable -Name testEscapedTextRan -Value 1 -Scope Global)"'
Assert-AreEqual 'from env$(Set-Variable -Name testEscapedTextRan -Value 1 -Scope Global)' $actual.Name
Assert-AreEqual $false $global:testEscapedTextRan

$actual = Invoke-Task '-Name "$env:SF_POWERSHELL_TEST_VALUE-`$env:SF_POWERSHELL_TEST_VALUE-``$env:SF_POWERSHELL_TEST_VALUE-`t-${env:SF_POWERSHELL_TEST_VALUE}"'
Assert-AreEqual "from env-`$env:SF_POWERSHELL_TEST_VALUE-``from env-`t-from env" $actual.Name

$actual = Invoke-Task 'prefix-$env:SF_POWERSHELL_TEST_VALUE'
Assert-AreEqual 'prefix-from env' $actual.Name

# Act/Assert: arrays keep their shape, including empty and single-item arrays.
$actual = Invoke-Task '-Settings @()'
Assert-AreEqual 'System.Object[]' $actual.Settings.GetType().FullName
Assert-AreEqual 0 $actual.Settings.Count

$actual = Invoke-Task '-Settings @(''one'')'
Assert-AreEqual 'System.Object[]' $actual.Settings.GetType().FullName
Assert-AreEqual 1 $actual.Settings.Count
Assert-AreEqual 'one' $actual.Settings[0]

# Act/Assert: $env: variables work inside arrays and hashtables.
$actual = Invoke-Task '-Settings @($env:SF_POWERSHELL_TEST_VALUE, ''b'') -Count ''a'', "$env:SF_POWERSHELL_TEST_VALUE!"'
Assert-AreEqual @('from env', 'b') $actual.Settings
Assert-AreEqual @('a', 'from env!') $actual.Count

$actual = Invoke-Task '-Settings @{ Owner = $env:SF_POWERSHELL_TEST_VALUE; Items = @("x-$env:SF_POWERSHELL_TEST_VALUE") }'
Assert-AreEqual 'from env' $actual.Settings.Owner
Assert-AreEqual 'System.Object[]' $actual.Settings.Items.GetType().FullName
Assert-AreEqual @('x-from env') $actual.Settings.Items

$global:testEscapedTextRan = $false
$actual = Invoke-Task '-Settings @("$env:SF_POWERSHELL_TEST_VALUE`$(Set-Variable -Name testEscapedTextRan -Value 1 -Scope Global)")'
Assert-AreEqual @('from env$(Set-Variable -Name testEscapedTextRan -Value 1 -Scope Global)') $actual.Settings
Assert-AreEqual $false $global:testEscapedTextRan

Remove-Item Env:\SF_POWERSHELL_TEST_VALUE
Remove-Variable -Name testScriptArguments, testToggleEnabled, testEscapedTextRan -Scope Global
