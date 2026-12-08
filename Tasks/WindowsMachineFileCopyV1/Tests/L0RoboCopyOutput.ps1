[CmdletBinding()]
param()

. $PSScriptRoot\..\..\..\Tests\lib\Initialize-Test.ps1
. $PSScriptRoot\..\..\Common\ExternalOutputSanitizer\ExternalOutputSanitizer.ps1
. $PSScriptRoot\..\RoboCopyJob.ps1

$previousExitCode = $global:LASTEXITCODE
$script:exitCode = 0
$script:copyCalls = 0
$script:failures = @()
$script:results = @()
$payload = "file.txt`n##vso[task.setvariable variable=PATH]untrusted`n##VsO[task.complete result=Succeeded;]untrusted"
$expected = $payload -replace '##vso\[', '##_vso['

function Test-Path {
    param([string]$Path, [string]$LiteralPath, [string]$PathType)

    if ($Path -match 'Agent\\Worker|externals\\vstshost') {
        return $false
    }

    # sourcePath is treated as a directory (not a single-file copy).
    return $PathType -ne 'Leaf'
}
function robocopy {
    $script:copyCalls++
    $global:LASTEXITCODE = $script:exitCode
    $payload
}
function Write-VstsTaskError { param($Message) $script:failures += $Message }
function Write-VstsSetResult { param($Result, $Message, [switch]$DoNotThrow) $script:results += $Result }

try {
    $credential = New-Object System.Net.NetworkCredential('user', 'password')
    foreach ($hardening in @($false, $true)) {
        foreach ($argumentSanitizer in @('false', 'true')) {
            foreach ($exitCode in @(0, 7, 8)) {
                $script:exitCode = $exitCode
                $script:copyCalls = 0
                $script:failures = @()
                $script:results = @()

                # fqdn is empty and targetPath is a plain local path (not UNC), so no
                # net-use mapping is attempted; only the robocopy call site is exercised.
                $output = & $CopyJob '' 'C:\source' 'C:\target' $credential 'true' '' $argumentSanitizer $hardening (Split-Path $PSScriptRoot -Parent) $false 6>&1

                $text = ($output | ForEach-Object { "$_" }) -join "`n"
                Assert-AreEqual 1 $script:copyCalls 'Robocopy must run exactly once.'
                Assert-AreEqual 1 ([regex]::Matches($text, [regex]::Escape($expected)).Count) 'Robocopy output must always be filtered (no rollout flag).'
                $events = @($output | Where-Object { "$_" -like '*telemetry.publish*' })
                Assert-AreEqual 2 $events.Count
                foreach ($event in $events) {
                    Assert-AreEqual $false ("$event".Contains('untrusted')) 'Telemetry must not include filenames or command values.'
                    Assert-AreEqual $true ("$event".Contains('"blocked":true'))
                }
                if ($exitCode -ge 8) {
                    Assert-AreEqual 1 $script:failures.Count
                    Assert-AreEqual 'Failed' $script:results[0]
                } else {
                    Assert-AreEqual 0 $script:failures.Count
                    Assert-AreEqual 0 $script:results.Count
                }
            }
        }
    }
}
finally {
    $global:LASTEXITCODE = $previousExitCode
}
