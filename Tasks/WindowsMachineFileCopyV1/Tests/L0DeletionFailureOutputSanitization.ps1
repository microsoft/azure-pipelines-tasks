[CmdletBinding()]
param()

. $PSScriptRoot\..\..\..\Tests\lib\Initialize-Test.ps1
. $PSScriptRoot\..\..\Common\ExternalOutputSanitizer\ExternalOutputSanitizer.ps1
. $PSScriptRoot\..\RoboCopyJob.ps1

# Single-file copy + clean-target deletes a pre-existing destination. The initial child-item
# cleanup delete is uncaptured, matching master: a real failure reaches the host's own error
# stream and fails the task. The later folder-level delete is captured, and its diagnostic
# sanitized.
$payload = '##vso[task.setvariable variable=PWNED]untrusted'
$expected = $payload -replace '##vso\[', '##_vso['

function Test-Path {
    param([string]$Path, [string]$LiteralPath, [string]$PathType)

    if ($Path -match 'Agent\\Worker|externals\\vstshost') {
        return $false
    }
    if ($PathType -eq 'Leaf') {
        # sourcePath is a single file.
        return $true
    }
    # destinationNetworkPath already exists as a directory.
    return $true
}
function robocopy {
    $global:LASTEXITCODE = 0
    'Copying recursively succeeded'
}

try {
    $credential = New-Object System.Net.NetworkCredential('user', 'password')

    # --- Scenario 1: a child item fails to delete during the initial best-effort cleanup. The
    # failure must bubble out of $CopyJob uncaught, not be intercepted by its own catch block. ---
    Register-Mock Write-VstsTaskError { }
    $global:writeVstsSetResultCalls = New-Object System.Collections.Generic.List[object]
    Register-Mock Write-VstsSetResult {
        param($Result, $Message, [switch]$DoNotThrow)
        $global:writeVstsSetResultCalls.Add($Result)
    }
    function Get-ChildItem {
        return [PSCustomObject]@{ FullName = "C:\target\$payload" }
    }
    function Remove-Item {
        [CmdletBinding()]
        param([Parameter(ValueFromPipeline = $true)]$Path, [switch]$force, [switch]$recurse)
        process {
            if ($Path -and "$Path".Contains($payload)) {
                Write-Error "Cannot remove item '$Path': the process cannot access the file."
            }
        }
    }
    # The harness's global Stop preference makes Write-Error always throw, masking the real
    # distinction; overridden to Continue here to match production, where 2>&1 is what makes
    # capturing (Scenario 2) differ from not capturing (here).
    $previousEap = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    $childFailureOutput = $null
    try {
        $childFailureOutput = & $CopyJob '' 'C:\source\file.txt' 'C:\target' $credential 'true' '' 'false' $false (Split-Path $PSScriptRoot -Parent) $false 2>&1 6>&1
    } finally {
        $ErrorActionPreference = $previousEap
    }
    $bubbledError = $childFailureOutput | Where-Object { $_.GetType().Name -eq 'ErrorRecord' }
    Assert-AreEqual $true ($null -ne $bubbledError -and @($bubbledError).Count -gt 0) 'Child-item delete failure must still bubble out of $CopyJob uncaught - silently absorbing it would hide a real failure (and the stale files it leaves behind).'
    Assert-AreEqual 0 $global:writeVstsSetResultCalls.Count '$CopyJob itself must not intercept/report this as a script-level failure - it must pass through untouched, to the host-level signal.'

    # --- Scenario 2: the destination folder itself fails to delete - captured and sanitized. ---
    $previousExitCode = $global:LASTEXITCODE
    function Assert-DeletionDiagnosticSanitized([object[]]$output, [string]$because) {
        $text = ($output | ForEach-Object { "$_" }) -join "`n"
        Assert-AreEqual $true ($text.Contains($expected)) "$because : expected neutralized marker not found."
        Assert-AreEqual $false ($text.Contains($payload)) "$because : raw marker must not reach the log."
    }
    function Get-ChildItem {
        return @()
    }
    function Remove-Item {
        [CmdletBinding()]
        param([Parameter(ValueFromPipeline = $true)]$Path, [switch]$force, [switch]$recurse)
        process {
            $exception = New-Object System.Exception("Cannot remove item '$Path $payload': the process cannot access the file.")
            New-Object System.Management.Automation.ErrorRecord($exception, 'RemoveItemFailed', [System.Management.Automation.ErrorCategory]::WriteError, $Path)
        }
    }
    $folderFailureOutput = & $CopyJob '' 'C:\source\file.txt' 'C:\target' $credential 'true' '' 'false' $false (Split-Path $PSScriptRoot -Parent) $false 4>&1 6>&1
    Assert-DeletionDiagnosticSanitized $folderFailureOutput 'Destination-folder delete failure (second cleanup pass)'
}
finally {
    $global:LASTEXITCODE = $previousExitCode
    Remove-Variable writeVstsSetResultCalls -Scope global -ErrorAction SilentlyContinue
}
