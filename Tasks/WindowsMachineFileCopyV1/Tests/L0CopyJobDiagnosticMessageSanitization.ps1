[CmdletBinding()]
param()

. $PSScriptRoot\..\..\..\Tests\lib\Initialize-Test.ps1
. $PSScriptRoot\..\..\Common\ExternalOutputSanitizer\ExternalOutputSanitizer.ps1
. $PSScriptRoot\..\RoboCopyJob.ps1

# RoboCopyJob.ps1 constructs two of its own diagnostic messages directly - independent of
# robocopy's own stdout (already sanitized separately) and of the "Copy started for" message in
# WindowsMachineFileCopy.ps1 (see L0CopyStartedMessageVsoSanitization.ps1): the final
# "...succeeded" completion message, and the connection-failure message thrown when mapping a
# Deployment Group machine's net-use share fails. Both embed targetPath/fqdn - the same
# resource-property/task-input values - and must be sanitized the same way before they reach the
# console.
$payload = '##vso[task.setvariable variable=PWNED]untrusted'
$expected = $payload -replace '##vso\[', '##_vso['

function Assert-DiagnosticSanitized([object[]]$output, [string]$because) {
    $text = ($output | ForEach-Object { "$_" }) -join "`n"
    Assert-AreEqual $true ($text.Contains($expected)) "$because : expected neutralized marker not found."
    Assert-AreEqual $false ($text.Contains($payload)) "$because : raw marker must not reach the log."
}

$credential = New-Object System.Net.NetworkCredential('user', 'password')

# --- Scenario 1: successful copy - the completion message echoes targetPath (and fqdn) directly ---
$src1 = Join-Path $env:TEMP "wmfc-ccms-src-$([guid]::NewGuid().ToString('N'))"
$dst1 = Join-Path $env:TEMP "wmfc-ccms-dst-$([guid]::NewGuid().ToString('N'))-$payload"
New-Item -ItemType Directory -Force -Path $src1 | Out-Null
'hello' | Set-Content (Join-Path $src1 'file.txt')
try {
    $successOutput = & $CopyJob '' $src1 $dst1 $credential 'false' '' 'false' $false (Split-Path $PSScriptRoot -Parent) $false 6>&1
    Assert-DiagnosticSanitized $successOutput 'Copy-completion message (targetPath echo)'
}
finally {
    Remove-Item $src1, $dst1 -Recurse -Force -ErrorAction SilentlyContinue
}

# --- Scenario 2: net-use connection failure to a bogus (but genuinely attempted, not mocked)
# share - the thrown message embeds the raw fqdn twice (once via $machineShare, once via
# ThrowError's own "Copying failed for resource : $fqdn" prefix). This throw is outside
# $CopyJob's own try/catch, so it is genuinely uncaught at this level, matching production. ---
$src2 = Join-Path $env:TEMP "wmfc-ccms-src2-$([guid]::NewGuid().ToString('N'))"
$dst2 = Join-Path $env:TEMP "wmfc-ccms-dst2-$([guid]::NewGuid().ToString('N'))"
New-Item -ItemType Directory -Force -Path $src2, $dst2 | Out-Null
'hello' | Set-Content (Join-Path $src2 'file.txt')
$maliciousFqdn = $payload
try {
    $threw = $false
    try {
        & $CopyJob $maliciousFqdn $src2 $dst2 $credential 'false' '' 'false' $false (Split-Path $PSScriptRoot -Parent) $false 6>&1 | Out-Null
    } catch {
        $threw = $true
        Assert-DiagnosticSanitized @($_.Exception.Message) 'Net-use connection-failure message (fqdn echo)'
    }
    Assert-AreEqual $true $threw 'Connecting to a nonexistent machine share must still fail (not silently succeed).'
}
finally {
    Remove-Item $src2, $dst2 -Recurse -Force -ErrorAction SilentlyContinue
}
