# Output of the database tools must be written as plain text on every deployment path.
#
# The real Main.ps1 runs in a child powershell.exe with the real VstsTaskSdk (as the agent hosts it); only
# Invoke-SqlCmd and SqlPackage.exe are replaced by doubles. The marker text is built at run time and the child's
# output is captured, never forwarded to this script's output.
[CmdletBinding()]
param()

. $PSScriptRoot\..\..\..\Tests\lib\Initialize-Test.ps1

$taskRoot = Split-Path -Parent $PSScriptRoot
$sdkManifest = Join-Path $taskRoot "ps_modules\VstsTaskSdk\VstsTaskSdk.psd1"
if (!(Test-Path -LiteralPath $sdkManifest -PathType Leaf)) {
    throw "VstsTaskSdk was not found. Build the task before running this test: '$sdkManifest'"
}

$vso = '##' + 'vso['
$inertVso = '##_' + 'vso['
$marker = "${vso}task.setvariable variable=SQL_L0_MARKER]synthetic"

# Mirrors the agent's command parsing: the prefix is accepted anywhere in a line and the command (its name and
# properties) ends at the first closing bracket. Returns the command of every line the agent would treat as a command.
function Get-AgentCommands {
    param([string]$Text)

    foreach ($line in ($Text -split "\r?\n|\r")) {
        $start = $line.IndexOf($vso, [System.StringComparison]::Ordinal)
        if ($start -lt 0) { continue }
        $end = $line.IndexOf(']', $start)
        if ($end -lt 0) { continue }
        $line.Substring($start + $vso.Length, $end - $start - $vso.Length)
    }
}

# The command name ends at the first space.
function Get-AgentCommandNames {
    param([string]$Text)

    foreach ($command in (Get-AgentCommands $Text)) { ($command -split ' ')[0] }
}

function Get-SafeExcerpt {
    param([string]$Text)

    $excerpt = $Text.Replace($vso, $inertVso)
    if ($excerpt.Length -gt 600) { $excerpt = $excerpt.Substring(0, 600) }
    $excerpt
}

$stagingRoot = Join-Path $env:TEMP "SqlDacpacDeploymentOnMachineGroupV0-DatabaseOutput-$([guid]::NewGuid())"
$childScriptPath = Join-Path $stagingRoot 'child.ps1'
$stagedTask = Join-Path $stagingRoot 'task'

$childScript = @'
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$SdkManifest,

    [Parameter(Mandatory = $true)]
    [string]$MainPath)

Import-Module -Name $SdkManifest -ArgumentList @{ NonInteractive = $true }

# Double for the SQL client. Modes: 'rows' (one row holding the payload), 'throw' (fails with a message containing it),
# 'message' (verbose output holding the payload, as Invoke-SqlCmd -Verbose gives for PRINT) and 'message-throw'
# (verbose output, then a verbose line naming the failure, then fails: with verbose logging the module reports a failed
# statement with a generic message only).
function global:Invoke-SqlCmd {
    [CmdletBinding()]
    param($ServerInstance, $Database, $InputFile, $Username, $Password, [Parameter(ValueFromRemainingArguments = $true)]$Rest)

    if ($env:L0_SQL_MODE -like 'message*') { Write-Verbose $env:L0_PAYLOAD }
    if ($env:L0_SQL_MODE -eq 'message-throw') { Write-Verbose 'simulated SQL failure'; throw 'simulated SQL failure' }
    if ($env:L0_SQL_MODE -eq 'throw') { throw ("simulated SQL failure: " + $env:L0_PAYLOAD) }
    if ($env:L0_SQL_MODE -notlike 'message*') { [pscustomobject]@{ R = $env:L0_PAYLOAD } }
}

Invoke-VstsTaskScript -ScriptBlock ([scriptblock]::Create(". '$MainPath'"))
'@

function Invoke-TaskCase {
    param(
        [Parameter(Mandatory = $true)][hashtable]$Inputs,
        [Parameter(Mandatory = $true)][ValidateSet('V1', 'V2')][string]$Variant,
        [Parameter(Mandatory = $true)][string]$Payload,
        [string]$SqlMode = 'rows',
        [string]$SqlPackageStderr,
        [string]$SqlPackageExit,
        [hashtable]$ExtraEnvironment = @{})

    $startInfo = New-Object System.Diagnostics.ProcessStartInfo
    $startInfo.FileName = "powershell.exe"
    $startInfo.Arguments = "-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$childScriptPath`" -SdkManifest `"$sdkManifest`" -MainPath `"$(Join-Path $stagedTask 'Main.ps1')`""
    $startInfo.UseShellExecute = $false
    $startInfo.RedirectStandardOutput = $true
    $startInfo.RedirectStandardError = $true

    $environment = $startInfo.EnvironmentVariables
    # Pipeline features (DISTRIBUTEDTASK_TASKS_*), inputs (INPUT_*) and argument-validation switches (AZP_*) reach a task
    # as environment variables, and the CI agent passes its own on to this process (for example, verbose logging
    # changes how a failed statement is reported). Clear them so that each case sets the flags it exercises.
    foreach ($name in @($environment.Keys | Where-Object { $_ -match '^(DISTRIBUTEDTASK_TASKS_|AZP_|INPUT_)' })) { $environment.Remove($name) }
    # A caller that runs PowerShell 7 passes its module path on, and Windows PowerShell cannot load the modules in it.
    $machineModulePath = [Environment]::GetEnvironmentVariable('PSModulePath', 'Machine')
    if ($machineModulePath) { $environment['PSModulePath'] = $machineModulePath }
    $environment['SYSTEM_DEFAULTWORKINGDIRECTORY'] = $stagingRoot
    $environment['L0_PAYLOAD'] = $Payload
    $environment['L0_SQL_MODE'] = $SqlMode
    $environment['L0_SQLPACKAGE_OUTPUT'] = $Payload
    if ($SqlPackageStderr) { $environment['L0_SQLPACKAGE_STDERR'] = $SqlPackageStderr }
    if ($SqlPackageExit) { $environment['L0_SQLPACKAGE_EXIT'] = $SqlPackageExit }
    # V2 is selected by the org-level setting plus the pipeline feature; V1 is the legacy path.
    $environment['AZP_75787_ENABLE_NEW_LOGIC'] = if ($Variant -eq 'V2') { 'true' } else { 'false' }
    $environment['DISTRIBUTEDTASK_TASKS_ENABLESQLADDITIONALARGUMENTSSANITIZATION'] = if ($Variant -eq 'V2') { 'true' } else { 'false' }
    $environment['INPUT_SERVERNAME'] = 'localhost'
    $environment['INPUT_DATABASENAME'] = 'L0Database'
    $environment['INPUT_AUTHSCHEME'] = 'windowsAuthentication'
    foreach ($name in $Inputs.Keys) { $environment["INPUT_$($name.ToUpperInvariant())"] = [string]$Inputs[$name] }
    foreach ($name in $ExtraEnvironment.Keys) { $environment[$name] = [string]$ExtraEnvironment[$name] }

    $process = New-Object System.Diagnostics.Process
    $process.StartInfo = $startInfo
    $null = $process.Start()
    $standardOutput = $process.StandardOutput.ReadToEndAsync()
    $standardError = $process.StandardError.ReadToEndAsync()
    if (!$process.WaitForExit(120000)) {
        $process.Kill()
        throw "The task process did not finish in time."
    }

    [pscustomobject]@{
        ExitCode = $process.ExitCode
        Output   = $standardOutput.Result
        Error    = $standardError.Result
    }
}

function Assert-MarkerIsPlainText {
    param(
        [string]$Name,
        $Result)

    Assert-AreEqual 1 @([regex]::Matches($Result.Output, [regex]::Escape($inertVso) + 'task\.setvariable variable=SQL_L0_MARKER\]synthetic')).Count "[$Name] The database text should still be visible, as plain text. Output: $(Get-SafeExcerpt $Result.Output)"
}

function Assert-DatabaseTextIsInert {
    param(
        [string]$Name,
        $Result)

    Assert-AreEqual 0 $Result.ExitCode "[$Name] The task process should exit successfully. $(Get-SafeExcerpt $Result.Error)"
    # First prove that the task itself ran, so that an environment problem is not reported as an output problem.
    Assert-AreEqual 1 @([regex]::Matches($Result.Output, 'telemetry\.publish area=SqlDacpacDeploymentOnMachineGroup;')).Count "[$Name] The task did not run to its first statement (its own telemetry command is missing). Output: $(Get-SafeExcerpt $Result.Output)"
    $commands = @(Get-AgentCommandNames ($Result.Output + "`n" + $Result.Error))
    Assert-AreEqual 0 @($commands | Where-Object { $_ -eq 'task.setvariable' }).Count "[$Name] Unexpected command in the output. Output: $(Get-SafeExcerpt $Result.Output)"
    Assert-MarkerIsPlainText -Name $Name -Result $Result
    Assert-AreEqual 0 @($commands | Where-Object { $_ -eq 'task.complete' }).Count "[$Name] The task reported a result although the deployment succeeded."
}

# A failing deployment must fail the task with the simulated failure. Any other error, such as one raised before the
# database call, also completes the task as Failed, but it would not exercise the output path under test.
function Assert-FailureKeepsTextInert {
    param(
        [string]$Name,
        $Result,
        [Parameter(Mandatory = $true)][string]$ExpectedFailure)

    $text = $Result.Output + "`n" + $Result.Error
    Assert-AreEqual 0 @(Get-AgentCommandNames $text | Where-Object { $_ -eq 'task.setvariable' }).Count "[$Name] Unexpected command in the output. Output: $(Get-SafeExcerpt $Result.Output)"
    Assert-IsGreaterThan 0 @([regex]::Matches($Result.Output, [regex]::Escape($ExpectedFailure))).Count "[$Name] The task did not fail with the simulated failure ('$ExpectedFailure'). Output: $(Get-SafeExcerpt $Result.Output)"
    $completions = @(Get-AgentCommands $text | Where-Object { $_ -like 'task.complete*' })
    Assert-IsGreaterThan 0 $completions.Count "[$Name] A failing deployment must still fail the task. Output: $(Get-SafeExcerpt $Result.Output)"
    Assert-AreEqual 0 @($completions | Where-Object { $_ -notmatch '^task\.complete result=Failed(;|$)' }).Count "[$Name] A failing deployment must complete as Failed. Output: $(Get-SafeExcerpt $Result.Output)"
}

# A CI agent passes the verbose logging feature on to this process. Simulate it, so that a local run covers it too: the
# task processes must not see it (see Invoke-TaskCase).
$verboseFeatureName = 'DISTRIBUTEDTASK_TASKS_ENABLEVERBOSELOGGING'
$originalVerboseFeature = [Environment]::GetEnvironmentVariable($verboseFeatureName)

try {
    [Environment]::SetEnvironmentVariable($verboseFeatureName, 'true')
    New-Item -ItemType Directory -Path $stagedTask -Force | Out-Null
    Get-ChildItem -LiteralPath $taskRoot -Force | Where-Object { $_.Name -ne 'Tests' } | Copy-Item -Destination $stagedTask -Recurse -Force
    Set-Content -LiteralPath $childScriptPath -Value $childScript -Encoding UTF8

    $sqlFile = Join-Path $stagingRoot 'query.sql'
    $dacpacFile = Join-Path $stagingRoot 'package.dacpac'
    $fakeSqlPackage = Join-Path $stagingRoot 'sqlpackage.cmd'
    Set-Content -LiteralPath $sqlFile -Value 'SELECT 1;' -Encoding ASCII
    Set-Content -LiteralPath $dacpacFile -Value 'placeholder' -Encoding ASCII
    Set-Content -LiteralPath $fakeSqlPackage -Value @('@echo off', 'echo Updating database (Start)', 'echo %L0_SQLPACKAGE_OUTPUT%', 'if defined L0_SQLPACKAGE_STDERR echo %L0_SQLPACKAGE_STDERR% 1>&2', 'if defined L0_SQLPACKAGE_EXIT exit /b %L0_SQLPACKAGE_EXIT%', 'echo Successfully published database.') -Encoding ASCII
    # Double for SqlPackage.exe: the module finds it through this locator; everything else of the module is real.
    Add-Content -LiteralPath (Join-Path $stagedTask 'ps_modules\TaskModuleSqlUtility\SqlPackageOnTargetMachines.ps1') -Value "`r`nfunction Get-SqlPackageOnTargetMachine { return '$($fakeSqlPackage.Replace("'", "''"))' }`r`n"

    # Database output containing a marker, on every deployment path, for the legacy (V1) and the
    # sanitized-argument (V2) variants.
    $cases = @(
        @{ Name = 'inline SQL (V1)';                  Variant = 'V1'; Inputs = @{ TaskType = 'sqlInline'; InlineSql = 'SELECT 1' } },
        @{ Name = 'inline SQL (V2)';                  Variant = 'V2'; Inputs = @{ TaskType = 'sqlInline'; InlineSql = 'SELECT 1' } },
        @{ Name = 'SQL file (V1)';                    Variant = 'V1'; Inputs = @{ TaskType = 'sqlQuery'; SqlFile = $sqlFile; ExecuteInTransaction = 'false' } },
        @{ Name = 'SQL file (V2)';                    Variant = 'V2'; Inputs = @{ TaskType = 'sqlQuery'; SqlFile = $sqlFile; ExecuteInTransaction = 'false' } },
        @{ Name = 'SQL file in transaction (V1)';     Variant = 'V1'; Inputs = @{ TaskType = 'sqlQuery'; SqlFile = $sqlFile; ExecuteInTransaction = 'true'; ExclusiveLock = 'false' } },
        @{ Name = 'SQL file in transaction (V2)';     Variant = 'V2'; Inputs = @{ TaskType = 'sqlQuery'; SqlFile = $sqlFile; ExecuteInTransaction = 'true'; ExclusiveLock = 'false' } },
        @{ Name = 'dacpac (V1)';                      Variant = 'V1'; Inputs = @{ TaskType = 'dacpac'; DacpacFile = $dacpacFile; TargetMethod = 'server' } },
        @{ Name = 'dacpac (V2)';                      Variant = 'V2'; Inputs = @{ TaskType = 'dacpac'; DacpacFile = $dacpacFile; TargetMethod = 'server' } }
    )
    foreach ($case in $cases) {
        $result = Invoke-TaskCase -Inputs $case.Inputs -Variant $case.Variant -Payload $marker
        Assert-DatabaseTextIsInert -Name $case.Name -Result $result
    }

    # SqlPackage.exe error output: on the legacy (V1) path it is plain text when the deployment succeeds and part of
    # the error message when it fails. The sanitized-argument (V2) path does not include it.
    $dacpacInputs = @{ TaskType = 'dacpac'; DacpacFile = $dacpacFile; TargetMethod = 'server' }
    $result = Invoke-TaskCase -Inputs $dacpacInputs -Variant 'V1' -Payload 'Updating database (Complete)' -SqlPackageStderr $marker
    Assert-DatabaseTextIsInert -Name 'dacpac, error output (V1)' -Result $result
    $failedOutput = 'Updating database (Failed)'
    foreach ($variant in 'V1', 'V2') {
        $result = Invoke-TaskCase -Inputs $dacpacInputs -Variant $variant -Payload $failedOutput -SqlPackageStderr $marker -SqlPackageExit '1'
        Assert-FailureKeepsTextInert -Name "dacpac failure, error output ($variant)" -Result $result -ExpectedFailure $failedOutput
    }

    # Inline SQL with -Verbose (legacy path).
    $verboseInputs = @{ TaskType = 'sqlInline'; InlineSql = 'SELECT 1'; AdditionalArgumentsSql = '-Verbose' }
    $verboseEnvironment = @{ DISTRIBUTEDTASK_TASKS_ENABLEVERBOSELOGGING = 'true' }
    $result = Invoke-TaskCase -Inputs $verboseInputs -Variant 'V1' -Payload $marker -SqlMode 'message' -ExtraEnvironment $verboseEnvironment
    Assert-DatabaseTextIsInert -Name 'inline SQL with -Verbose, verbose output (V1)' -Result $result
    $caseName = 'inline SQL with -Verbose, verbose output and failure (V1)'
    $result = Invoke-TaskCase -Inputs $verboseInputs -Variant 'V1' -Payload $marker -SqlMode 'message-throw' -ExtraEnvironment $verboseEnvironment
    Assert-FailureKeepsTextInert -Name $caseName -Result $result -ExpectedFailure 'simulated SQL failure'
    Assert-MarkerIsPlainText -Name $caseName -Result $result

    # Text that merely resembles a marker is not altered.
    $plain = 'plain ## text with [brackets] done'
    $result = Invoke-TaskCase -Inputs @{ TaskType = 'sqlInline'; InlineSql = 'SELECT 1' } -Variant 'V1' -Payload $plain
    Assert-AreEqual 1 @([regex]::Matches($result.Output, [regex]::Escape($plain))).Count "[plain text] Ordinary database text must be written unchanged."
    Assert-AreEqual 0 @([regex]::Matches($result.Output, [regex]::Escape($inertVso))).Count "[plain text] Ordinary text must not be altered."

    # A failing statement still fails the task, and a marker inside the error message is not interpreted.
    $result = Invoke-TaskCase -Inputs @{ TaskType = 'sqlInline'; InlineSql = 'SELECT 1' } -Variant 'V1' -Payload $marker -SqlMode 'throw'
    Assert-FailureKeepsTextInert -Name 'SQL failure (V1)' -Result $result -ExpectedFailure 'simulated SQL failure'
}
finally {
    [Environment]::SetEnvironmentVariable($verboseFeatureName, $originalVerboseFeature)
    Remove-Item -LiteralPath $stagingRoot -Recurse -Force -ErrorAction SilentlyContinue
}
