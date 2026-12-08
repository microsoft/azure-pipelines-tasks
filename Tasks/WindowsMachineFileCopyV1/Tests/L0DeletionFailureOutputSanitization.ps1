[CmdletBinding()]
param()

. $PSScriptRoot\..\..\..\Tests\lib\Initialize-Test.ps1
. $PSScriptRoot\..\..\Common\ExternalOutputSanitizer\ExternalOutputSanitizer.ps1
. $PSScriptRoot\..\RoboCopyJob.ps1

# Single-file copy + clean-target, where the destination already exists as a directory, deletes
# the existing destination before copying. A failure deleting any destination-controlled item - a
# child item during the initial best-effort cleanup, or the destination folder itself - surfaces
# the delete error (including whatever text that item's name/error contains) through
# Write-Verbose -Verbose, which the legacy handler also parses for logging commands.
$previousExitCode = $global:LASTEXITCODE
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

function Assert-DeletionDiagnosticSanitized([object[]]$output, [string]$because) {
    $text = ($output | ForEach-Object { "$_" }) -join "`n"
    Assert-AreEqual $true ($text.Contains($expected)) "$because : expected neutralized marker not found."
    Assert-AreEqual $false ($text.Contains($payload)) "$because : raw marker must not reach the log."
}

try {
    $credential = New-Object System.Net.NetworkCredential('user', 'password')

    # --- Scenario 1: a child item (found during the initial best-effort cleanup) fails to delete ---
    function Get-ChildItem {
        return [PSCustomObject]@{ FullName = "C:\target\$payload" }
    }
    function Remove-Item {
        # CmdletBinding + a process block (pipeline-aware, unlike a plain function), so this
        # distinguishes the piped child-item delete from the later explicit destination-folder
        # delete, and the empty-pipe case elsewhere genuinely invokes this zero times.
        [CmdletBinding()]
        param([Parameter(ValueFromPipeline = $true)]$Path, [switch]$force, [switch]$recurse)
        process {
            if ($Path -and "$Path".Contains($payload)) {
                # Returned (not written via Write-Error) so this stays a non-terminating data value
                # under the test harness's ErrorActionPreference=Stop; the real failure reaches
                # the captured output the same way, via 2>&1 at each call site.
                $exception = New-Object System.Exception("Cannot remove item '$Path': the process cannot access the file.")
                New-Object System.Management.Automation.ErrorRecord($exception, 'RemoveItemFailed', [System.Management.Automation.ErrorCategory]::WriteError, $Path)
            }
            # The later destination-folder delete (a different, non-matching $Path) succeeds.
        }
    }
    $childFailureOutput = & $CopyJob '' 'C:\source\file.txt' 'C:\target' $credential 'true' '' 'false' $false (Split-Path $PSScriptRoot -Parent) $false 4>&1 6>&1
    Assert-DeletionDiagnosticSanitized $childFailureOutput 'Child-item delete failure (first cleanup pass)'

    # --- Scenario 2: no problematic children, but the destination folder itself fails to delete ---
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
}
