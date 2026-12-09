[CmdletBinding()]
param()

. $PSScriptRoot\..\..\..\Tests\lib\Initialize-Test.ps1
. $PSScriptRoot\..\..\Common\ExternalOutputSanitizer\ExternalOutputSanitizer.ps1
. $PSScriptRoot\..\RoboCopyJob.ps1

# Single-file copy + clean-target, where the destination already exists as a directory, deletes
# the existing destination before copying.
#
# The two deletes behave differently by design, matching master:
#   - The initial best-effort child-item cleanup (Get-ChildItem | Remove-Item) is NOT captured.
#     A failure there reaches the legacy PowerShell3 host's own error stream uncaught, the same
#     way it already does on master, which is how the host fails the task on a real delete
#     failure. Capturing it would hide that failure (and the stale files it leaves behind)
#     without any sanitization benefit, since this path was never exposed to the agent's
#     untrusted-stdout VSO-command scan in the first place - so there is nothing to sanitize here,
#     only to confirm it still surfaces as a failure the same way master's code does.
#   - The second, explicit destination-folder delete is already captured via 2>&1 and reported
#     only through Write-Verbose -Verbose on master; that message DOES reach the legacy handler's
#     VSO-command scan, so it is sanitized.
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

    # --- Scenario 1: a child item (found during the initial best-effort cleanup) fails to
    # delete. Deliberately NOT captured, matching master: the failure must still reach a stream
    # that bubbles all the way out of $CopyJob uncaught (what the real legacy host's own
    # error-stream-based task-failure detection relies on), and must NOT be intercepted by
    # $CopyJob's own catch block (which would otherwise mask the real host-level signal with a
    # different, script-level one). ---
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
                # A real Write-Error (not a returned ErrorRecord): only a genuine, non-terminating
                # error reaching the real error stream can prove this line still lets a real
                # delete failure bubble out unconverted, the same way master's code does.
                Write-Error "Cannot remove item '$Path': the process cannot access the file."
            }
        }
    }
    # $CopyJob does not itself set ErrorActionPreference, so it inherits whatever the caller's is
    # at invocation time. The test harness forces 'Stop' globally, under which Write-Error always
    # throws immediately (regardless of any 2>&1 the product code applies), which would mask the
    # very distinction this test needs: that is a test-harness artifact, not how this code runs in
    # production, where a non-terminating ErrorActionPreference is what lets 2>&1 do its job of
    # capturing (Scenario 2) versus, here, deliberately not capturing at all.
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

    # --- Scenario 2: no problematic children, but the destination folder itself fails to
    # delete - this path IS captured and sanitized (unchanged from the original fix). ---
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
