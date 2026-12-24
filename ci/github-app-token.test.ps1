$ErrorActionPreference = 'Stop'
$scriptPath = Join-Path $PSScriptRoot '..\.azure-pipelines\scripts\get-github-app-token.ps1'
$env:GITHUB_APP_KEY_VAULT_NAME = 'test-vault'
$env:GITHUB_APP_KEY_NAME = 'test-key'
$env:GITHUB_APP_CLIENT_ID = 'test-client'
$expectedKeyUri = 'https://test-vault.vault.azure.net/keys/test-key'
$expectedVersion = '0123456789abcdef0123456789abcdef'

function az {
    $global:LASTEXITCODE = 0
    'test-vault-token'
}

function Invoke-RestMethod {
    param($Method, $Uri, $Headers, $ContentType, $Body)
    if ($Uri -like "$expectedKeyUri*") {
        if ($Headers.Authorization -ne 'Bearer test-vault-token') { throw 'Missing Vault authorization.' }
        if ($Method -eq 'Get' -and $Uri -eq "${expectedKeyUri}?api-version=7.4") {
            return @{ key = @{ kid = $mockKeyId }; attributes = @{ enabled = $mockKeyEnabled } }
        }
        if ($Method -eq 'Post' -and $Uri -eq "$expectedKeyUri/$expectedVersion/sign?api-version=7.4") {
            if (-not $mockKeyId -or -not $mockKeyEnabled) { throw 'Signing was attempted with an unavailable key.' }
            return @{ value = 'test-signature' }
        }
    } elseif ($Uri -eq 'https://api.github.com/repos/microsoft/azure-pipelines-tasks/installation') {
        return @{ id = 1 }
    } elseif ($Uri -eq 'https://api.github.com/app/installations/1/access_tokens') {
        return @{ token = 'test-installation-token' }
    }
    throw "Unexpected request: $Method $Uri"
}

$mockKeyId = "$expectedKeyUri/$expectedVersion"
$mockKeyEnabled = $true
$logs = & $scriptPath -ContentsPermission read 6>&1
if (($logs -join "`n") -notmatch "Signed the GitHub App JWT with Key Vault key version $expectedVersion\.") {
    throw 'Expected to sign with and log the version returned by Key Vault.'
}

foreach ($keyCase in @(@{ kid = $null; enabled = $true }, @{ kid = $mockKeyId; enabled = $false })) {
    $mockKeyId = $keyCase.kid
    $mockKeyEnabled = $keyCase.enabled
    try {
        $null = & $scriptPath -ContentsPermission read 6>&1
        throw 'Expected the script to reject the unavailable key version.'
    } catch {
        if ($_.Exception.Message -notlike '*no enabled current version*') { throw }
    }
}
Write-Output 'Key Vault signing uses an explicit, enabled key version.'
