[CmdletBinding()]
param()

. $PSScriptRoot\..\..\..\Tests\lib\Initialize-Test.ps1
. $PSScriptRoot\..\..\Common\ExternalOutputSanitizer\ExternalOutputSanitizer.ps1
. $PSScriptRoot\..\RoboCopyJob.ps1

# RoboCopyJob.ps1 constructs two of its own diagnostic messages directly: the final
# "...succeeded" completion message, and the net-use connection-failure message. Both embed
# targetPath/fqdn and must be sanitized the same way as the "Copy started for" message
# (see L0CopyStartedMessageVsoSanitization.ps1).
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
    # -LiteralPath: $dst1's square brackets are wildcard syntax to Remove-Item otherwise.
    Remove-Item -LiteralPath $src1, $dst1 -Recurse -Force -ErrorAction SilentlyContinue
}

# --- Scenario 2: net-use connection failure - the thrown message embeds the raw fqdn twice
# (via $machineShare and via ThrowError's own prefix). Uses a stub net.exe (same technique as
# L0TreatsResourceFqdnAsData.ps1) for a real failed net-use attempt without reaching the network. ---
function New-NoOpExe {
    param([string]$Path, [int]$ExitCode = 1)
    Add-Type -TypeDefinition "public static class NoOpProgram { public static int Main(string[] a) { return $ExitCode; } }" `
        -OutputAssembly $Path -OutputType ConsoleApplication
}
$fakeWindir = Join-Path $env:TEMP "wmfc-ccms-fakewindir-$([guid]::NewGuid().ToString('N'))"
New-Item -ItemType Directory -Force -Path (Join-Path $fakeWindir 'system32') | Out-Null
New-NoOpExe -Path (Join-Path $fakeWindir 'system32\net.exe') -ExitCode 1

$src2 = Join-Path $env:TEMP "wmfc-ccms-src2-$([guid]::NewGuid().ToString('N'))"
$dst2 = Join-Path $env:TEMP "wmfc-ccms-dst2-$([guid]::NewGuid().ToString('N'))"
New-Item -ItemType Directory -Force -Path $src2, $dst2 | Out-Null
'hello' | Set-Content (Join-Path $src2 'file.txt')
$maliciousFqdn = $payload
$originalWindir = $env:windir
$env:windir = $fakeWindir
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
    $env:windir = $originalWindir
    Remove-Item $src2, $dst2 -Recurse -Force -ErrorAction SilentlyContinue
    Remove-Item $fakeWindir -Recurse -Force -ErrorAction SilentlyContinue
}

# --- Scenario 3: outputEncodingWebName must reach Protect-ExternalOutput's -Encoding parameter.
# A parallel copy's Start-Job process has its own unrelated console encoding (verified live:
# IBM437 vs the real agent's utf-8), which mangles non-Latin text unless threaded in explicitly. ---
$nonLatinChars = [string][char]0x90E8 + [char]0x7F72  # "部署"
$src3 = Join-Path $env:TEMP "wmfc-ccms-src3-$([guid]::NewGuid().ToString('N'))"
$dst3 = Join-Path $env:TEMP ("wmfc-ccms-dst3-$([guid]::NewGuid().ToString('N'))-" + $nonLatinChars)
New-Item -ItemType Directory -Force -Path $src3 | Out-Null
'hello' | Set-Content (Join-Path $src3 'file.txt')
try {
    $outputWrongEncoding = & $CopyJob '' $src3 $dst3 $credential 'false' '' 'false' $false (Split-Path $PSScriptRoot -Parent) $false 'IBM437' 6>&1
    $textWrong = ($outputWrongEncoding | ForEach-Object { "$_" }) -join "`n"
    Assert-AreEqual $false ($textWrong.Contains($nonLatinChars)) 'Sanity check: IBM437 (a single-byte code page) cannot represent non-Latin characters, so this must reproduce the mangling the fix addresses.'

    $outputCorrectEncoding = & $CopyJob '' $src3 $dst3 $credential 'false' '' 'false' $false (Split-Path $PSScriptRoot -Parent) $false 'utf-8' 6>&1
    $textCorrect = ($outputCorrectEncoding | ForEach-Object { "$_" }) -join "`n"
    Assert-AreEqual $true ($textCorrect.Contains($nonLatinChars)) 'Passing the correct (e.g. utf-8) outputEncodingWebName must preserve non-Latin characters in the completion message.'
}
finally {
    Remove-Item -LiteralPath $src3, $dst3 -Recurse -Force -ErrorAction SilentlyContinue
}
