[CmdletBinding()]
param(
    [Parameter(Mandatory)]
    [ValidateSet('read', 'write')]
    [string] $ContentsPermission
)

$ErrorActionPreference = 'Stop'
$repository = 'azure-pipelines-tasks'

$vaultName = $env:GITHUB_APP_KEY_VAULT_NAME
$keyName = $env:GITHUB_APP_KEY_NAME
$clientId = $env:GITHUB_APP_CLIENT_ID
if ($vaultName -notmatch '^[a-zA-Z0-9-]+$' -or
    $keyName -notmatch '^[a-zA-Z0-9-]+$' -or
    [string]::IsNullOrWhiteSpace($clientId) -or $clientId -like '$(*') {
    throw 'Set GitHubAppKeyVaultName, GitHubAppKeyName, and GitHubAppClientId in the release variable group.'
}

function ConvertTo-Base64Url([byte[]] $Bytes) {
    [Convert]::ToBase64String($Bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_')
}

$now = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
# Backdate iat for clock skew without exceeding GitHub's ten-minute JWT lifetime.
$header = ConvertTo-Base64Url ([Text.Encoding]::UTF8.GetBytes('{"alg":"RS256","typ":"JWT"}'))
$claims = @{ iat = $now - 60; exp = $now + 540; iss = $clientId } | ConvertTo-Json -Compress
$payload = ConvertTo-Base64Url ([Text.Encoding]::UTF8.GetBytes($claims))
$digest = [Security.Cryptography.SHA256]::HashData([Text.Encoding]::ASCII.GetBytes("$header.$payload"))

$vaultToken = az account get-access-token --resource https://vault.azure.net --query accessToken --output tsv
if ($LASTEXITCODE -ne 0 -or -not $vaultToken) {
    throw 'Could not get an Azure Key Vault access token for the release service connection.'
}
Write-Host "##vso[task.setsecret]$vaultToken"

# Resolve the current key once so the sign request targets that exact version.
$vaultHeaders = @{ Authorization = "Bearer $vaultToken" }
$keyUri = "https://$vaultName.vault.azure.net/keys/$keyName"
$key = Invoke-RestMethod -Method Get -Uri "${keyUri}?api-version=7.4" -Headers $vaultHeaders
$keyVersion = ($key.key.kid -split '/')[-1]
if (-not $keyVersion -or $key.attributes.enabled -eq $false) {
    throw 'The Key Vault signing key has no enabled current version.'
}
$signature = Invoke-RestMethod -Method Post `
    -Uri "$keyUri/$keyVersion/sign?api-version=7.4" `
    -Headers $vaultHeaders `
    -ContentType 'application/json' `
    -Body (@{ alg = 'RS256'; value = (ConvertTo-Base64Url $digest) } | ConvertTo-Json)
if (-not $signature.value) {
    throw 'Key Vault returned no signature for the GitHub App JWT.'
}
Write-Host "Signed the GitHub App JWT with Key Vault key version $keyVersion."
$jwt = "$header.$payload.$($signature.value)"
Write-Host "##vso[task.setsecret]$jwt"

$githubHeaders = @{
    Authorization = "Bearer $jwt"
    Accept = 'application/vnd.github+json'
    'X-GitHub-Api-Version' = '2022-11-28'
}
$installation = Invoke-RestMethod -Uri "https://api.github.com/repos/microsoft/$repository/installation" -Headers $githubHeaders
if (-not $installation.id) {
    throw 'GitHub returned no installation ID for the Tasks repository.'
}
$request = @{
    repositories = @($repository)
    permissions = @{ contents = $ContentsPermission; pull_requests = 'read' }
} | ConvertTo-Json
$token = Invoke-RestMethod -Method Post `
    -Uri "https://api.github.com/app/installations/$($installation.id)/access_tokens" `
    -Headers $githubHeaders -ContentType 'application/json' -Body $request
if (-not $token.token) {
    throw 'GitHub returned no installation token for the Tasks repository.'
}
Write-Host "##vso[task.setvariable variable=GitHubAppToken;issecret=true]$($token.token)"
