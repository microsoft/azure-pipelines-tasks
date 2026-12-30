# Utility Functions used by AzureFileCopy.ps1 (other than azure calls) #

$ErrorActionPreference = 'Stop'
$azureStackEnvironment = "AzureStack"
$jobId = $env:SYSTEM_JOBID;

$featureFlags = @{
    retireAzureRM  = [System.Convert]::ToBoolean($env:RETIRE_AZURERM_POWERSHELL_MODULE)
    useOpenssLatestVersion = Get-VstsPipelineFeature -FeatureName 'UseLatestOpensslVstsAzureHelpers'
}

function Get-AzureFileCopySecureAzCopyFeatureFlag
{
    param(
        [string]$FeatureName
    )

    try
    {
        return (Get-VstsPipelineFeature -FeatureName $FeatureName -ErrorAction Stop) -eq $true
    }
    catch
    {
        Write-Warning "Failed to read $FeatureName. Secure AzCopy provisioning will remain disabled."
        return $false
    }
}

function Initialize-AzureFileCopySecureAzCopy
{
    param(
        [string]$TaskRoot,
        [string]$FeatureName
    )

    $enabled = Get-AzureFileCopySecureAzCopyFeatureFlag -FeatureName $FeatureName
    if ($enabled)
    {
        Import-Module (Join-Path -Path $TaskRoot -ChildPath 'ps_modules\AzureFileCopyRemoteJob') -ErrorAction Stop
    }

    return $enabled
}

function Get-AzureCmdletsVersion
{
    return (Get-Module AzureRM -ListAvailable).Version
}

function Get-AzureVersionComparison($azureVersion, $compareVersion)
{
    Write-Verbose "Compare azure versions: $azureVersion, $compareVersion"
    return ($azureVersion -and $azureVersion -gt $compareVersion)
}

function Get-AzureUtility
{
	$azureUtilityARM = "AzureUtilityARM.ps1"
    $azUtilityVersion100 = "AzureUtilityAz1.0.ps1"

    if ($featureFlags.retireAzureRM) {
        return $azUtilityVersion100
    }
    else {
        if (Get-Module Az.Accounts -ListAvailable) {
            Write-Verbose "Az module is installed in the agent."
            return $azUtilityVersion100
        }
        Write-Warning "Az module is not installed in the agent."
        return $azureUtilityARM
    }
}

function Get-Endpoint
{
    param([String] [Parameter(Mandatory=$true)] $connectedServiceName)

    $serviceEndpoint = Get-VstsEndpoint -Name "$connectedServiceName"
    return $serviceEndpoint
}

function Validate-AzurePowershellVersion
{
    Write-Verbose "Validating installed azure powershell version is greater than or equal to AzureRM 1.1.0"
    if (!(Get-Module Az.Accounts -ListAvailable)){
        $currentVersion =  Get-AzureCmdletsVersion
        Write-Verbose "Installed Azure PowerShell version: $currentVersion"

        $minimumAzureVersion = New-Object System.Version(1, 1, 0)
        $versionCompatible = Get-AzureVersionComparison -AzureVersion $currentVersion -CompareVersion $minimumAzureVersion

        if(!$versionCompatible)
        {
            Write-Telemetry "Task_InternalError" "UnsupportedAzurePSVersion"
            Throw (Get-VstsLocString -Key "AFC_AzurePSNotInstalled" -ArgumentList $minimumAzureVersion)
        }

        Write-Verbose "Validated the required azure powershell version is greater than or equal to 1.1.0"
    }
}

function Get-StorageKey
{
    param([string][Parameter(Mandatory=$true)]$storageAccountName,
        [object][Parameter(Mandatory=$true)]$endpoint,
        [string][Parameter(Mandatory=$false)]$connectedServiceNameARM)

    $storageAccountName = $storageAccountName.Trim()

    # checking azure powershell version to make calls to ARM endpoint
    Validate-AzurePowershellVersion

    # getting storage account key from ARM endpoint
    $storageKey = Get-AzureStorageKeyFromARM -storageAccountName $storageAccountName -serviceEndpoint $endpoint $connectedServiceNameARM

    return $storageKey
}

function Get-blobStorageEndpoint
{
    param([string][Parameter(Mandatory=$true)]$storageAccountName,
        [object][Parameter(Mandatory=$true)]$endpoint,
        [string][Parameter(Mandatory=$false)]$connectedServiceNameARM)

    $storageAccountName = $storageAccountName.Trim()

    # getting storage account key from ARM endpoint
    $blobStorageEndpoint = Get-AzureBlobStorageEndpointFromARM $storageAccountName $endpoint $connectedServiceNameARM

    return $blobStorageEndpoint
}

function Get-StorageAccountType
{
    param([string][Parameter(Mandatory=$true)]$storageAccountName,
        [object][Parameter(Mandatory=$true)]$endpoint,
        [string][Parameter(Mandatory=$false)]$connectedServiceNameARM)

    $storageAccountName = $storageAccountName.Trim()
    # getting storage account type from ARM endpoint
    $storageAccountType = Get-AzureStorageAccountTypeFromARM $storageAccountName $endpoint $connectedServiceNameARM

	if($null -ne $storageAccountType)
    {
        return $storageAccountType.ToString()
    }
}

function ThrowError
{
    param([string]$errorMessage)

    $readmelink = "https://aka.ms/azurefilecopyreadme"
    $helpMessage = (Get-VstsLocString -Key "AFC_AzureFileCopyMoreHelp" -ArgumentList $readmelink)
    throw "$errorMessage $helpMessage"
}

function ConvertTo-Pfx {
    param(
        [String][Parameter(Mandatory = $true)] $pemFileContent
    )

    if ($ENV:Agent_TempDirectory) {
        $pemFilePath = "$ENV:Agent_TempDirectory\clientcertificate.pem"
        $pfxFilePath = "$ENV:Agent_TempDirectory\clientcertificate.pfx"
        $pfxPasswordFilePath = "$ENV:Agent_TempDirectory\clientcertificatepassword.txt"
    }
    else {
        $pemFilePath = "$ENV:System_DefaultWorkingDirectory\clientcertificate.pem"
        $pfxFilePath = "$ENV:System_DefaultWorkingDirectory\clientcertificate.pfx"
        $pfxPasswordFilePath = "$ENV:System_DefaultWorkingDirectory\clientcertificatepassword.txt"
    }

    # save the PEM certificate to a PEM file
    Set-Content -Path $pemFilePath -Value $pemFileContent

    # use openssl to convert the PEM file to a PFX file
    $pfxFilePassword = [System.Guid]::NewGuid().ToString()

    if (CmdletHasMember -cmdlet Set-Content -memberName NoNewline) {
        Set-Content -Path $pfxPasswordFilePath -Value $pfxFilePassword -NoNewline
    }
    else {
        [System.IO.File]::WriteAllText($pfxPasswordFilePath, $pfxFilePassword, [System.Text.Encoding]::ASCII)
    }

    if (-not $featureFlags.useOpenssLatestVersion) {
        $openSSLExePath = "$PSScriptRoot\ps_modules\VstsAzureHelpers_\opensslv3.5.8\openssl.exe"
        $env:OPENSSL_CONF = "$PSScriptRoot\ps_modules\VstsAzureHelpers_\opensslv3.5.8\openssl.cnf"
    }
    else {
        $openSSLExePath = "$PSScriptRoot\ps_modules\VstsAzureHelpers_\opensslv3.5.9\openssl.exe"
        $env:OPENSSL_CONF = "$PSScriptRoot\ps_modules\VstsAzureHelpers_\opensslv3.5.9\openssl.cnf"
    }
    try {
        $versionOutput = & $openSSLExePath version
        Write-Verbose "OpenSSL version: $versionOutput"
    } catch {
        Write-Host "There was an error while getting the OpenSSL version $_"
    }
    $env:RANDFILE=".rnd"

    $openSSLArgs = "pkcs12 -export -in $pemFilePath -out $pfxFilePath -password file:`"$pfxPasswordFilePath`"  -keypbe PBE-SHA1-3DES -certpbe PBE-SHA1-3DES -macalg sha1"

    Invoke-VstsTool -FileName $openSSLExePath -Arguments $openSSLArgs -RequireExitCodeZero

    return $pfxFilePath, $pfxFilePassword
}

$script:consoleOutputSanitizationFixEnabled = $false
$script:azCopySpnDirectAuthFixEnabled = $false

# Get-ConsoleOutputSanitizationFeatureFlag now lives in the shared Sanitizer module
# (Tasks/Common/Sanitizer/ArgumentsSanitizer.ps1), alongside Get-SourcePathHardeningFeatureFlag,
# instead of being duplicated per AzureFileCopy version.

function ConvertTo-SafeConsoleText
{
    param([Parameter(ValueFromPipeline = $true)][AllowEmptyString()][string]$Text)

    process
    {
        # Delegates to the shared ExternalOutputSanitizer module (Protect-ExternalOutput) so
        # agent command marker neutralization is defined in exactly one place across tasks.
        # The existing on/off gate is preserved by mapping it to blockOnly/disabled.
        $vsoCommandMode = if ($script:consoleOutputSanitizationFixEnabled) { 'blockOnly' } else { 'disabled' }
        $Text | Protect-ExternalOutput -Source childProcess -VsoCommandMode $vsoCommandMode
    }
}

function Get-AzCopySpnDirectAuthFeatureFlag
{
    # Dynamic pipeline task feature flag: reads the DistributedTask.Tasks.<FeatureName> task
    # variable via the SDK's Get-VstsPipelineFeature cmdlet. No server-side FeatureAvailability
    # registration is required; rollout is controlled via Set-PipelineComponentsFeatureFlag.ps1.
    #
    # AzCopy's PSCRED auto-login type spawns a separate process that re-reads the Az PowerShell
    # context from disk. On agents where Az context autosave is disabled/Process-scoped (so the
    # context is never persisted), that spawned process cannot retrieve a token and the copy
    # fails. When this flag is enabled, AzCopy is instead handed the service principal
    # credentials directly (AZCOPY_AUTO_LOGIN_TYPE=SPN) so no shared/persisted Az context is
    # required.
    try
    {
        return (Get-VstsPipelineFeature -FeatureName 'AzureFileCopy.AzCopySpnDirectAuthFixEnabled' -ErrorAction Stop) -eq $true
    }
    catch
    {
        Write-Warning 'Failed to read the AzureFileCopy.AzCopySpnDirectAuthFixEnabled feature flag. Defaulting to disabled.'
        return $false
    }
}

function Upload-FilesToAzureContainer
{
    param([string][Parameter(Mandatory=$true)]$sourcePath,
          [object][Parameter(Mandatory=$true)]$endPoint,
          [string][Parameter(Mandatory=$true)]$storageAccountName,
          [string][Parameter(Mandatory=$true)]$containerName,
          [string]$blobPrefix,
		  [string]$blobStorageEndpoint,
          [string][Parameter(Mandatory=$true)]$azCopyLocation,
          [string]$additionalArguments,
          [string][Parameter(Mandatory=$true)]$destinationType,
          [bool]$useDefaultArguments,
          [bool]$cleanTargetBeforeCopy,
          [bool]$useSanitizerActivate = $false,
          [bool]$useSourcePathHardening = $false
    )

    # AzCopy SPN direct-auth environment variables. Captured up-front so they can be restored
    # (or removed, if previously unset) once this invocation completes, regardless of success or
    # failure -- this prevents a prior run's credentials (e.g. a leftover cert path) from leaking
    # into, or being left behind for, a different auth mode or a different task invocation.
    $azCopySpnEnvVarNames = @(
        'AZCOPY_ACTIVE_DIRECTORY_ENDPOINT',
        'AZCOPY_AUTO_LOGIN_TYPE',
        'AZCOPY_TENANT_ID',
        'AZCOPY_SPA_APPLICATION_ID',
        'AZCOPY_SPA_CERT_PATH',
        'AZCOPY_SPA_CERT_PASSWORD',
        'AZCOPY_SPA_CLIENT_SECRET'
    )
    $azCopySpnEnvVarSnapshot = @{}
    foreach ($envVarName in $azCopySpnEnvVarNames) {
        $azCopySpnEnvVarSnapshot[$envVarName] = [System.Environment]::GetEnvironmentVariable($envVarName)
    }

    try
    {
        $aadAuthorityUrl = "https://login.microsoftonline.com/"
        if ($endpoint.Data.EnvironmentAuthorityUrl -ne $null) {
            $aadAuthorityUrl = $endpoint.Data.EnvironmentAuthorityUrl
        }

        Write-Verbose "AAD autority URL = $aadAuthorityUrl"
        Write-Host " mime: $PSScriptRoot\MimeMapping.json"
        $env:AZCOPY_CONTENT_TYPE_MAP ="$PSScriptRoot\MimeMapping.json"

        if ($endPoint.Auth.Scheme -eq 'ServicePrincipal') {
            try {
                $azCopySpnDirectAuthFixEnabled = $script:azCopySpnDirectAuthFixEnabled

                if($endPoint.Auth.Parameters.AuthenticationType -eq 'SPNCertificate') {
                    $pemFileContent = $endPoint.Auth.Parameters.ServicePrincipalCertificate
                    $pfxFilePath, $pfxFilePassword = ConvertTo-Pfx -pemFileContent $pemFileContent

                    if ($azCopySpnDirectAuthFixEnabled) {
                        # Direct SPN auth: AzCopy authenticates with the certificate credentials
                        # itself and does not depend on a persisted/shared Az PowerShell context.
                        $env:AZCOPY_AUTO_LOGIN_TYPE = "SPN"
                        $env:AZCOPY_ACTIVE_DIRECTORY_ENDPOINT = $aadAuthorityUrl
                        $env:AZCOPY_TENANT_ID = $endPoint.Auth.Parameters.TenantId
                        $env:AZCOPY_SPA_APPLICATION_ID = $endPoint.Auth.Parameters.ServicePrincipalId
                        $env:AZCOPY_SPA_CERT_PATH = $pfxFilePath
                        $env:AZCOPY_SPA_CERT_PASSWORD = $pfxFilePassword
                        # No client secret is used for certificate auth; clear it so a value left
                        # behind by a prior key-auth run cannot be picked up instead.
                        Remove-Item Env:\AZCOPY_SPA_CLIENT_SECRET -ErrorAction SilentlyContinue
                    }
                    else {
                        $env:AZCOPY_AUTO_LOGIN_TYPE = "PSCRED"
                        $env:AZCOPY_SPA_CERT_PASSWORD = $pfxFilePassword
                    }
                }
                else {
                    if ($azCopySpnDirectAuthFixEnabled) {
                        # Direct SPN auth: AzCopy authenticates with the client secret itself and
                        # does not depend on a persisted/shared Az PowerShell context.
                        $env:AZCOPY_AUTO_LOGIN_TYPE = "SPN"
                        $env:AZCOPY_ACTIVE_DIRECTORY_ENDPOINT = $aadAuthorityUrl
                        $env:AZCOPY_TENANT_ID = $endPoint.Auth.Parameters.TenantId
                        $env:AZCOPY_SPA_APPLICATION_ID = $endPoint.Auth.Parameters.ServicePrincipalId
                        $env:AZCOPY_SPA_CLIENT_SECRET = $endPoint.Auth.Parameters.ServicePrincipalKey
                        # A certificate path/password inherited from a prior certificate-auth run
                        # would otherwise take priority over the client secret in AzCopy.
                        Remove-Item Env:\AZCOPY_SPA_CERT_PATH -ErrorAction SilentlyContinue
                        Remove-Item Env:\AZCOPY_SPA_CERT_PASSWORD -ErrorAction SilentlyContinue
                    }
                    else {
                        $env:AZCOPY_AUTO_LOGIN_TYPE = "PSCRED"
                        $env:AZCOPY_SPA_CLIENT_SECRET = $endPoint.Auth.Parameters.ServicePrincipalKey
                    }
                }
            }
            catch {
                # Provide an additional, custom, credentials-related error message.
                $exceptionMessage = $_.Exception.Message.ToString()
                Write-Verbose "ExceptionMessage: $exceptionMessage"
                throw (New-Object System.Exception((Get-VstsLocString -Key ServicePrincipalError), $_.Exception))
            }
        }
        elseif ($endPoint.Auth.Scheme -eq 'ManagedServiceIdentity' -or $endPoint.Auth.Scheme -eq 'WorkloadIdentityFederation') {
            $env:AZCOPY_AUTO_LOGIN_TYPE = "PSCRED"
        }
        else {
            throw (Get-VstsLocString -Key UnsupportedAuthScheme -ArgumentList $endPoint.Auth.Scheme)
        }

        Write-Output (ConvertTo-SafeConsoleText -Text (Get-VstsLocString -Key "AFC_UploadFilesStorageAccount" -ArgumentList $sourcePath, $storageAccountName, $containerName, $blobPrefix))

        $blobPrefix = $blobPrefix.Trim()
        $trailingChars = [regex]::Escape("/") + '+$'
        $blobPrefix = $blobPrefix -replace $trailingChars, "/"
        $containerURL = [string]::Format("{0}/{1}/{2}", $blobStorageEndpoint.Trim("/"), $containerName, $blobPrefix.TrimStart("/"))

        $rawContainerURL = $containerURL
        $containerURL = $containerURL.Replace('$','`$')
        $azCopyExeLocation = Join-Path -Path $azCopyLocation -ChildPath "AzCopy.exe"
        if($cleanTargetBeforeCopy)
        {

            if ($useSourcePathHardening) {
                Write-Output ("##[command]" + (ConvertTo-SafeConsoleText -Text " & `"$azCopyExeLocation`" rm `"$rawContainerURL`" --recursive=true"))
                if ($script:consoleOutputSanitizationFixEnabled) {
                    & $azCopyExeLocation rm $rawContainerURL --recursive=true | ConvertTo-SafeConsoleText
                } else {
                    & $azCopyExeLocation rm $rawContainerURL --recursive=true
                }
            } else {
                Write-Output ("##[command]" + (ConvertTo-SafeConsoleText -Text " & `"$azCopyExeLocation`" rm `"$containerURL`" --recursive=true"))
                $cleanToBlobCommand = "& `"$azCopyExeLocation`" rm `"$containerURL`" --recursive=true"
                if ($script:consoleOutputSanitizationFixEnabled) {
                    Invoke-Expression $cleanToBlobCommand | ConvertTo-SafeConsoleText
                } else {
                    Invoke-Expression $cleanToBlobCommand
                }
            }

        }
        if ($useSourcePathHardening) {
            $splitArguments = @(Split-AdditionalArguments -additionalArguments $additionalArguments)
            Write-Output ("##[command]" + (ConvertTo-SafeConsoleText -Text " & `"$azCopyExeLocation`" copy `"$sourcePath`" `"$rawContainerURL`" $splitArguments"))
            if ($script:consoleOutputSanitizationFixEnabled) {
                & $azCopyExeLocation copy $sourcePath $rawContainerURL @splitArguments | ConvertTo-SafeConsoleText
            } else {
                & $azCopyExeLocation copy $sourcePath $rawContainerURL @splitArguments
            }
        } elseif ($useSanitizerActivate) {
            # Splitting arguments on space, but not on space inside quotes
            $sanitizedArguments = [regex]::Split($additionalArguments, ' (?=(?:[^"]|"[^"]*")*$)')
            Write-Output ("##[command]" + (ConvertTo-SafeConsoleText -Text " & `"$azCopyExeLocation`" copy `"$sourcePath`" `"$containerURL`" $sanitizedArguments"))
            $uploadCommand = "& `"$azCopyExeLocation`" copy `"$sourcePath`" `"$containerURL`" $sanitizedArguments"
            if ($script:consoleOutputSanitizationFixEnabled) {
                Invoke-Expression $uploadCommand | ConvertTo-SafeConsoleText
            } else {
                Invoke-Expression $uploadCommand
            }
        } else {

            Write-Output ("##[command]" + (ConvertTo-SafeConsoleText -Text " & `"$azCopyExeLocation`" copy `"$sourcePath`" `"$containerURL`"  $additionalArguments"))
            $uploadToBlobCommand = "& `"$azCopyExeLocation`" copy `"$sourcePath`" `"$containerURL`" $additionalArguments"
            if ($script:consoleOutputSanitizationFixEnabled) {
                Invoke-Expression $uploadToBlobCommand | ConvertTo-SafeConsoleText
            } else {
                Invoke-Expression $uploadToBlobCommand
            }
        }

        if($LASTEXITCODE -eq 0)
        {
            Write-Output (ConvertTo-SafeConsoleText -Text (Get-VstsLocString -Key "AFC_UploadFileSuccessful" -ArgumentList $sourcePath, $storageAccountName, $containerName, $blobPrefix))
        }
        else
        {
            throw (Get-VstsLocString -Key "AFC_AzCopyBlobUploadNonZeroExitCode")
        }
    }
    catch
    {
        # deletes container only if we have created temporary container
        if ($destinationType -ne "AzureBlob")
        {
            Remove-AzureContainer -containerName $containerName -storageContext $storageContext
        }

        $exceptionMessage = $_.Exception.Message.ToString()
        Write-Verbose "ExceptionMessage: $exceptionMessage"

        $errorMessage = (Get-VstsLocString -Key "AFC_UploadContainerStorageAccount" -ArgumentList $containerName, $storageAccountName, $blobPrefix, $exceptionMessage)
        Write-Telemetry "Task_InternalError" "BlobUploadFailed"
        ThrowError -errorMessage $errorMessage
    }
    finally
    {
        Import-Module "$PSScriptRoot\ps_modules\VstsAzureHelpers_"
        Remove-EndpointSecrets

        # Restore the AzCopy SPN environment variables to their pre-call state (or remove them if
        # they were unset) so credentials/config from this call never leak into a later one.
        foreach ($envVarName in $azCopySpnEnvVarNames) {
            [System.Environment]::SetEnvironmentVariable($envVarName, $azCopySpnEnvVarSnapshot[$envVarName])
        }
    }
}

function Does-AzureVMMatchTagFilterCriteria
{
    param([object]$azureVMResource,
          [string]$filter)

    if($azureVMResource)
    {
        # If no filters are provided, by default operations are performed on all azure resources
        if([string]::IsNullOrEmpty($filter))
        {
            return $true
        }

        $tagsFilterArray = $filter.Split(';').Trim()
        foreach($tag in $tagsFilterArray)
        {
            $tagKeyValue = $tag.Split(':').Trim()
            $tagKey =  $tagKeyValue[0]
            $tagValues = $tagKeyValue[1]

            if($tagKeyValue.Length -ne 2 -or [string]::IsNullOrWhiteSpace($tagKey) -or [string]::IsNullOrWhiteSpace($tagValues))
            {
                Write-Telemetry "Input_Validation" "FILTERING_IncorrectFormat"
                throw (Get-VstsLocString -Key "AFC_IncorrectTags")
            }

            $tagValueArray = $tagValues.Split(',').Trim()

            if($azureVMResource.Tags)
            {
                foreach($azureVMResourceTag in $azureVMResource.Tags.GetEnumerator())
                {
                    if($azureVMResourceTag.Key -contains $tagKey)
                    {
                        $azureVMTagValueArray = $azureVMResourceTag.Value.Split(",").Trim()
                        foreach($tagValue in $tagValueArray)
                        {
                            if($azureVMTagValueArray -contains $tagValue)
                            {
                                return $true
                            }
                        }
                    }
                }
            }
        }

        return $false
    }
}

function Get-TagBasedFilteredAzureVMs
{
    param([object]$azureVMResources,
          [string]$filter)

    if($azureVMResources)
    {
        $filteredAzureVMResources = @()
        foreach($azureVMResource in $azureVMResources)
        {
            if(Does-AzureVMMatchTagFilterCriteria -azureVMResource $azureVMResource -filter $filter)
            {
                Write-Verbose "azureVM with name: $($azureVMResource.Name) matches filter criteria"
                $filteredAzureVMResources += $azureVMResource
            }
        }

        return $filteredAzureVMResources
    }
}

function Get-MachineBasedFilteredAzureVMs
{
    param([object]$azureVMResources,
          [string]$filter)

    if($azureVMResources -and -not [string]::IsNullOrEmpty($filter))
    {
        $filteredAzureVMResources = @()

        $machineFilterArray = $filter.Split(',').Trim()
        $machineFilterArray = $machineFilterArray | % {$_.ToLower()} | Select -Uniq
        foreach($machine in $machineFilterArray)
        {
            $azureVMResource = $azureVMResources | Where-Object {$_.Name -contains $machine}
            if($azureVMResource)
            {
                $filteredAzureVMResources += $azureVMResource
            }
            else
            {
                $commaSeparatedMachinesNotPresentInRG += ($(if($commaSeparatedMachinesNotPresentInRG){", "}) + $machine)
            }

            if($commaSeparatedMachinesNotPresentInRG -ne $null)
            {
                Write-Telemetry "Input_Validation" "FILTERING_MachinesNotPresentInRG"
                throw (Get-VstsLocString -Key "AFC_MachineDoesNotExist" -ArgumentList $commaSeparatedMachinesNotPresentInRG)
            }
        }

        return $filteredAzureVMResources
    }
}

function Get-FilteredAzureVMsInResourceGroup
{
    param([object]$azureVMResources,
          [string]$resourceFilteringMethod,
          [string]$filter)

    if($azureVMResources -and -not [string]::IsNullOrEmpty($resourceFilteringMethod))
    {
        if($resourceFilteringMethod -eq "tags" -or [string]::IsNullOrEmpty($filter))
        {
            $filteredAzureVMResources = Get-TagBasedFilteredAzureVMs -azureVMResources $azureVMResources -filter $filter
        }
        else
        {
            $filteredAzureVMResources = Get-MachineBasedFilteredAzureVMs -azureVMResources $azureVMResources -filter $filter
        }

        return $filteredAzureVMResources
    }
}

function Get-FilteredAzureClassicVMsInResourceGroup
{
    param([object]$azureClassicVMResources,
          [string]$resourceFilteringMethod,
          [string]$filter)

    if($azureClassicVMResources -and -not [string]::IsNullOrEmpty($resourceFilteringMethod))
    {
        Write-Verbose "Filtering azureClassicVM resources with filtering option:'$resourceFilteringMethod' and filters:'$filter'"
        $filteredAzureClassicVMResources = Get-FilteredAzureVMsInResourceGroup -azureVMResources $azureClassicVMResources -resourceFilteringMethod $resourceFilteringMethod -filter $filter

        return $filteredAzureClassicVMResources
    }
}

function Get-FilteredAzureRMVMsInResourceGroup
{
    param([object]$azureRMVMResources,
          [string]$resourceFilteringMethod,
          [string]$filter)

    if($azureRMVMResources -and -not [string]::IsNullOrEmpty($resourceFilteringMethod))
    {
        Write-Verbose "Filtering azureRMVM resources with filtering option:$resourceFilteringMethod and filters:$filter"
        $filteredAzureRMVMResources = Get-FilteredAzureVMsInResourceGroup -azureVMResources $azureRMVMResources -resourceFilteringMethod $resourceFilteringMethod -filter $filter

        return $filteredAzureRMVMResources
    }
}

function Get-MachineNameFromId
{
    param([string]$resourceGroupName,
          [System.Collections.Hashtable]$map,
          [string]$mapParameter,
          [Object]$azureRMVMResources,
          [boolean]$throwOnTotalUnavailability,
          [string]$debugLogsFlag)

    if($map)
    {
        if($debugLogsFlag -eq "true")
        {
            Write-Verbose "Map for $mapParameter : " -verbose
            Write-Verbose ($map | Format-List | Out-String) -verbose

            Write-Verbose "azureRMVMResources: " -verbose
            Write-Verbose ($azureRMVMResources | Format-List | Out-String) -verbose
        }

        Write-Verbose "throwOnTotalUnavailability: $throwOnTotalUnavailability"

        $errorCount = 0
        foreach($vm in $azureRMVMResources)
        {
            $value = $map[$vm.Id.ToLower()]
            $resourceName = $vm.Name
            if(-not [string]::IsNullOrEmpty($value))
            {
                Write-Verbose "$mapParameter value for resource $resourceName is $value"
                $map.Remove($vm.Id.ToLower())
                $map[$resourceName] = $value
            }
            else
            {
                $errorCount = $errorCount + 1
                Write-Verbose "Unable to find $mapParameter for resource $resourceName"
            }
        }

        if($throwOnTotalUnavailability -eq $true)
        {
            if($errorCount -eq $azureRMVMResources.Count -and $azureRMVMResources.Count -ne 0)
            {
                throw (Get-VstsLocString -Key "AFC_MachineNameFromIdErrorAllResources" -ArgumentList $mapParameter, $resourceGroupName)
            }
            else
            {
                if($errorCount -gt 0 -and $errorCount -ne $azureRMVMResources.Count)
                {
                    Write-Warning (Get-VstsLocString -Key "AFC_MachineNameFromIdError" -ArgumentList $mapParameter, $errorCount, $resourceGroupName)
                }
            }
        }

        return $map
    }
}

function Get-MachinesFqdnsForPublicIP
{
    param([string]$resourceGroupName,
          [Object]$publicIPAddressResources,
          [Object]$networkInterfaceResources,
          [Object]$azureRMVMResources,
          [System.Collections.Hashtable]$fqdnMap,
          [string]$debugLogsFlag)

    if(-not [string]::IsNullOrEmpty($resourceGroupName)-and $publicIPAddressResources -and $networkInterfaceResources)
    {
        Write-Verbose "Trying to get FQDN for the azureRM VM resources under public IP from resource Group $resourceGroupName"

        #Map the ipc to the fqdn
        foreach($publicIp in $publicIPAddressResources)
        {
            if(-not [string]::IsNullOrEmpty($publicIp.IpConfiguration.Id))
            {
                $publicIPKey = $publicIp.IpConfiguration.Id.ToLower()
                Write-Verbose "Adding entry to FQDN map with key $publicIPKey"

                if(-not [string]::IsNullOrEmpty($publicIP.DnsSettings.Fqdn))
                {
                    Write-Verbose "Inserting to FQDN map with value (FQDN) : $publicIPKey"
                    $fqdnMap[$publicIPKey] =  $publicIP.DnsSettings.Fqdn
                }
                elseif(-not [string]::IsNullOrEmpty($publicIP.IpAddress))
                {
                    Write-Verbose "Inserting to FQDN map with value (IP Address) : $publicIPKey"
                    $fqdnMap[$publicIPKey] =  $publicIP.IpAddress
                }
            }
        }

        if($debugLogsFlag -eq "true")
        {
            Write-Verbose "fqdnMap for MachinesFqdnsForPublicIP after mapping ip configuration to fqdn: " -Verbose
            Write-Verbose ($fqdnMap | Format-List | Out-String) -Verbose
        }

        #Find out the NIC, and thus the VM corresponding to a given ipc
        foreach($nic in $networkInterfaceResources)
        {
            foreach($ipc in $nic.IpConfigurations)
            {
                $fqdn =  $fqdnMap[$ipc.Id.ToLower()]
                if(-not [string]::IsNullOrEmpty($fqdn))
                {
                    $fqdnMap.Remove($ipc.Id.ToLower())
                    if($nic.VirtualMachine)
                    {
                        $vmId = $nic.VirtualMachine.Id.ToLower()
                        Write-Verbose "Adding entry to FQDN map with key $vmId"
                        $fqdnMap[$vmId] = $fqdn
                    }
                }
            }
        }

        if($debugLogsFlag -eq "true")
        {
            Write-Verbose "final fqdnMap for MachinesFqdnsForPublicIP after finding vm id corresponding to ip configuration: " -Verbose
            Write-Verbose ($fqdnMap | Format-List | Out-String) -Verbose
        }
    }

    Write-Verbose "Got FQDN for the azureRM VM resources under public IP from resource Group $resourceGroupName"

    return $fqdnMap
}

function Get-MachinesFqdnsForLB
{
    param([string]$resourceGroupName,
          [Object]$publicIPAddressResources,
          [Object]$networkInterfaceResources,
          [Object]$frontEndIPConfigs,
          [System.Collections.Hashtable]$fqdnMap,
          [string]$debugLogsFlag)

    if(-not [string]::IsNullOrEmpty($resourceGroupName) -and $publicIPAddressResources -and $networkInterfaceResources -and $frontEndIPConfigs)
    {
        Write-Verbose "Trying to get FQDN for the RM azureVM resources under load balancer from resource group: $resourceGroupName"

        #Map the public ip id to the fqdn
        foreach($publicIp in $publicIPAddressResources)
        {
            if(-not [string]::IsNullOrEmpty($publicIp.IpConfiguration.Id))
            {
                if(-not [string]::IsNullOrEmpty($publicIP.DnsSettings.Fqdn))
                {
                    $fqdnMap[$publicIp.Id.ToLower()] =  $publicIP.DnsSettings.Fqdn
                }
                elseif(-not [string]::IsNullOrEmpty($publicIP.IpAddress))
                {
                    $fqdnMap[$publicIp.Id.ToLower()] =  $publicIP.IpAddress
                }
            }
        }

        if($debugLogsFlag -eq "true")
        {
            Write-Verbose "fqdnMap for MachinesFqdnsForLB after mapping ip configuration to fqdn: " -Verbose
            Write-Verbose ($fqdnMap | Format-List | Out-String) -Verbose
        }

        #Get the NAT rule for a given ip id
        foreach($config in $frontEndIPConfigs)
        {
            if(-not [string]::IsNullOrEmpty($config.PublicIpAddress.Id))
            {
                $fqdn = $fqdnMap[$config.PublicIpAddress.Id.ToLower()]
                if(-not [string]::IsNullOrEmpty($fqdn))
                {
                    $fqdnMap.Remove($config.PublicIpAddress.Id.ToLower())
                    foreach($rule in $config.InboundNatRules)
                    {
                        $fqdnMap[$rule.Id.ToLower()] =  $fqdn
                    }
                }
            }
        }

        if($debugLogsFlag -eq "true")
        {
            Write-Verbose "fqdnMap for MachinesFqdnsForLB after getting NAT rule for given ip configuration: " -Verbose
            Write-Verbose ($fqdnMap | Format-List | Out-String) -Verbose
        }

        #Find out the NIC, and thus the corresponding machine to which the NAT rule belongs
        foreach($nic in $networkInterfaceResources)
        {
            foreach($ipc in $nic.IpConfigurations)
            {
                foreach($rule in $ipc.LoadBalancerInboundNatRules)
                {
                    $fqdn = $fqdnMap[$rule.Id.ToLower()]
                    if(-not [string]::IsNullOrEmpty($fqdn))
                    {
                        $fqdnMap.Remove($rule.Id.ToLower())
                        if($nic.VirtualMachine)
                        {
                            $fqdnMap[$nic.VirtualMachine.Id.ToLower()] = $fqdn
                        }
                    }
                }
            }
        }

        if($debugLogsFlag -eq "true")
        {
            Write-Verbose "final fqdnMap for MachinesFqdnsForLB after getting vm id corresponding to NAT rule for given ip configuration: " -Verbose
            Write-Verbose ($fqdnMap | Format-List | Out-String) -Verbose
        }
    }

    Write-Verbose "Got FQDN for the RM azureVM resources under load balancer from resource Group $resourceGroupName"

    return $fqdnMap
}

function Get-FrontEndPorts
{
    param([string]$backEndPort,
          [System.Collections.Hashtable]$portList,
          [Object]$networkInterfaceResources,
          [Object]$inboundRules,
          [string]$debugLogsFlag)

    if(-not [string]::IsNullOrEmpty($backEndPort) -and $networkInterfaceResources -and $inboundRules)
    {
        Write-Verbose "Trying to get front end ports for $backEndPort"

        $filteredRules = $inboundRules | Where-Object {$_.BackendPort -eq $backEndPort}

        #Map front end port to back end ipc
        foreach($rule in $filteredRules)
        {
            if($rule.BackendIPConfiguration)
            {
                $portList[$rule.BackendIPConfiguration.Id.ToLower()] = $rule.FrontendPort
            }
        }

        if($debugLogsFlag -eq "true")
        {
            Write-Verbose "portList for FrontEndPorts after mapping front end port to backend ip configuration: " -Verbose
            Write-Verbose ($portList | Format-List | Out-String) -Verbose
        }

        #Get the nic, and the corresponding machine id for a given back end ipc
        foreach($nic in $networkInterfaceResources)
        {
            foreach($ipConfig in $nic.IpConfigurations)
            {
                $frontEndPort = $portList[$ipConfig.Id.ToLower()]
                if(-not [string]::IsNullOrEmpty($frontEndPort))
                {
                    $portList.Remove($ipConfig.Id.ToLower())
                    if($nic.VirtualMachine)
                    {
                        $portList[$nic.VirtualMachine.Id.ToLower()] = $frontEndPort
                    }
                }
            }
        }

        if($debugLogsFlag -eq "true")
        {
            Write-Verbose "portList for FrontEndPorts after getting vm id corresponding to given backend ip configuration, after finding nic: " -Verbose
            Write-Verbose ($portList | Format-List | Out-String) -Verbose
        }
    }

    Write-Verbose "Got front end ports for $backEndPort"
    return $portList
}

function Get-AzureRMVMsConnectionDetailsInResourceGroup
{
    param([string]$resourceGroupName,
          [object]$azureRMVMResources,
          [string]$enableCopyPrerequisites,
          [string]$connectedServiceName)

    [hashtable]$fqdnMap = @{}
    $winRMHttpsPortMap = New-Object 'System.Collections.Generic.Dictionary[string, string]'
    [hashtable]$azureRMVMsDetails = @{}
    $debugLogsFlag= $env:system_debug

    # Getting endpoint used for the task
    if($connectedServiceName)
    {
        $endpoint = Get-Endpoint -connectedServiceName $connectedServiceName
    }

    $isAzureStackEnvironment = $false
    if($endpoint -and $endpoint.Data -and $endpoint.Data.Environment) {
        $environmentName = $Endpoint.Data.Environment
        if($environmentName -eq $azureStackEnvironment)
        {
            $isAzureStackEnvironment = $true
        }
    }

    if (-not [string]::IsNullOrEmpty($resourceGroupName) -and $azureRMVMResources)
    {

        if($isAzureStackEnvironment)
        {
            Write-Verbose "Fetching resource group resources details for Azure Stack environment."
            $azureRGResourcesDetails = Get-AzureRMResourceGroupResourcesDetailsForAzureStack -resourceGroupName $resourceGroupName `
                -azureRMVMResources $azureRMVMResources -endpoint $endpoint -connectedServiceNameARM $connectedServiceName
        }
        else
        {
            Write-Verbose "Fetching resource group resources details for Azure/National cloud environments."
            $azureRGResourcesDetails = Get-AzureRMResourceGroupResourcesDetails -resourceGroupName $resourceGroupName -azureRMVMResources $azureRMVMResources
        }

        $networkInterfaceResources = $azureRGResourcesDetails["networkInterfaceResources"]
        $publicIPAddressResources = $azureRGResourcesDetails["publicIPAddressResources"]
        $loadBalancerResources = $azureRGResourcesDetails["loadBalancerResources"]

        if($loadBalancerResources)
        {
            foreach($lbName in $loadBalancerResources.Keys)
            {
                $lbDetails = $loadBalancerResources[$lbName]
                $frontEndIPConfigs = $lbDetails["frontEndIPConfigs"]
                $inboundRules = $lbDetails["inboundRules"]

                $fqdnMap = Get-MachinesFqdnsForLB -resourceGroupName $resourceGroupName -publicIPAddressResources $publicIPAddressResources -networkInterfaceResources $networkInterfaceResources `
                                                  -frontEndIPConfigs $frontEndIPConfigs -fqdnMap $fqdnMap -debugLogsFlag $debugLogsFlag
                $winRMHttpsPortMap = Get-FrontEndPorts -BackEndPort "5986" -PortList $winRMHttpsPortMap -networkInterfaceResources $networkInterfaceResources `
                                                       -inboundRules $inboundRules -debugLogsFlag $debugLogsFlag
            }

            $winRMHttpsPortMap = Get-MachineNameFromId -Map $winRMHttpsPortMap -MapParameter "Front End port" -azureRMVMResources $azureRMVMResources `
                                                       -throwOnTotalUnavailability $false -debugLogsFlag $debugLogsFlag
        }

        $fqdnMap = Get-MachinesFqdnsForPublicIP -resourceGroupName $resourceGroupName -publicIPAddressResources $publicIPAddressResources -networkInterfaceResources $networkInterfaceResources `
                                                -azureRMVMResources $azureRMVMResources -fqdnMap $fqdnMap -debugLogsFlag $debugLogsFlag
        $fqdnMap = Get-MachineNameFromId -resourceGroupName $resourceGroupName -Map $fqdnMap -MapParameter "FQDN" -azureRMVMResources $azureRMVMResources `
                                         -throwOnTotalUnavailability $true -debugLogsFlag $debugLogsFlag

        foreach ($resource in $azureRMVMResources)
        {
            $resourceName = $resource.Name
            $resourceId = $resource.Id
            $resourceFQDN = $fqdnMap[$resourceName]
            $resourceWinRMHttpsPort = $winRMHttpsPortMap[$resourceName]
            if([string]::IsNullOrWhiteSpace($resourceWinRMHttpsPort))
            {
                Write-Verbose "Defaulting WinRmHttpsPort of $resourceName to 5986"
                $resourceWinRMHttpsPort = "5986"
            }

            $resourceProperties = @{}
            $resourceProperties.Name = $resourceName
            $resourceProperties.fqdn = $resourceFQDN
            $resourceProperties.winRMHttpsPort = $resourceWinRMHttpsPort

            $azureRMVMsDetails.Add($resourceName, $resourceProperties)

            if ($enableCopyPrerequisites -eq "true")
            {
                Write-Verbose "Enabling winrm for virtual machine $resourceName" -Verbose
                Add-AzureVMCustomScriptExtension -resourceGroupName $resourceGroupName -vmId $resourceId -vmName $resourceName -dnsName $resourceFQDN `
                    -location $resource.Location -connectedServiceName $connectedServiceName
            }
        }

        return $azureRMVMsDetails
    }
}

function Get-AzureVMResourcesProperties
{
    param([string]$resourceGroupName,
          [string]$resourceFilteringMethod,
          [string]$machineNames,
          [string]$enableCopyPrerequisites,
          [string]$connectedServiceName)

    $machineNames = $machineNames.Trim()
    if(-not [string]::IsNullOrEmpty($resourceGroupName))
    {
        $azureRMVMResources = Get-AzureRMVMsInResourceGroup -resourceGroupName  $resourceGroupName
        $filteredAzureRMVMResources = Get-FilteredAzureRMVMsInResourceGroup -azureRMVMResources $azureRMVMResources -resourceFilteringMethod $resourceFilteringMethod -filter $machineNames
        $azureVMsDetails = Get-AzureRMVMsConnectionDetailsInResourceGroup -resourceGroupName $resourceGroupName -azureRMVMResources $filteredAzureRMVMResources `
            -enableCopyPrerequisites $enableCopyPrerequisites -connectedServiceName $connectedServiceName

        # throw if no azure VMs found in resource group or due to filtering
        if($azureVMsDetails.Count -eq 0)
        {
            if([string]::IsNullOrEmpty($machineNames))
            {
                Write-Telemetry "Input_Validation" "PREREQ_NoRMVMResources"
                throw (Get-VstsLocString -Key "AFC_NoARMVMResources" -ArgumentList $resourceGroupName, $connectedServiceName)
            }
            else
            {
                Write-Telemetry "Input_Validation" "FILTERING_NoVMResources"
                throw (Get-VstsLocString -Key "AFC_FilteringNoVMResources" -ArgumentList $resourceGroupName, $resourceFilteringMethod, $machineNames)
            }
        }

        return $azureVMsDetails
    }
}

function Get-AzureVMsCredentials
{
    param([string][Parameter(Mandatory=$true)]$vmsAdminUserName,
          [string][Parameter(Mandatory=$true)]$vmsAdminPassword)

    Write-Verbose "Azure VMs Admin Username: $vmsAdminUserName"
    $azureVmsCredentials = New-Object 'System.Net.NetworkCredential' -ArgumentList $vmsAdminUserName, $vmsAdminPassword

    return $azureVmsCredentials
}

function Copy-FilesParallellyToAzureVMs
{
    param(
        [string[]]$targetMachineNames,
        [pscredential]$credential,
        [string]$protocol,
        [object]$remoteScriptJobArguments,
        [object]$sessionOption,
        [bool]$enableDetailedLogging
    )

    Write-Verbose "Starting parallel file copy"

    try
    {
        $parallelCopyJobResults = Invoke-RemoteScript -targetMachineNames $targetMachineNames `
                                                      -credential $credential `
                                                      -protocol $protocol `
                                                      -remoteScriptJobArguments $remoteScriptJobArguments `
                                                      -sessionOption $sessionOption `
                                                      -uploadLogFiles:$enableDetailedLogging

        Write-Verbose "Parallel file copy: Invoke-RemoteScript completed"
    }
    catch
    {
        Write-Verbose "Parallel file copy: Invoke-RemoteScript threw exception"
        throw
    }

    # Write job status for every VM
    $isFileCopyFailed = $false
    $parallelCopyJobResults | ForEach-Object {
        if($_.ExitCode -eq 0)
        {
            Write-Verbose "Copy source files status for $($_.ComputerName): Successful"
        }
        else
        {
            $isFileCopyFailed = $true
            Write-Verbose "Copy source files status for $($_.ComputerName): Failed"
        }
    }

    # Throw if any of the remote jobs failed
    if($isFileCopyFailed)
    {
        ThrowError -errorMessage (Get-VstsLocString -Key "AFC_ParallelCopyFailed")
    }

    Write-Verbose "Successfully finished parallel file copy"
}

function Copy-FilesSequentiallyToAzureVMs
{
    param(
        [string[]]$targetMachineNames,
        [pscredential]$credential,
        [string]$protocol,
        [object]$remoteScriptJobArguments,
        [object]$sessionOption,
        [bool]$enableDetailedLogging
    )

    Write-Verbose "Starting sequential file copy"

    $targetMachineNames | ForEach-Object {
        Write-Output (Get-VstsLocString -Key "AFC_CopyStarted" -ArgumentList $_)
        $targetMachineName = @($_)

        try
        {
            $copyJobResult = Invoke-RemoteScript -targetMachineNames $targetMachineName `
                                                 -credential $credential `
                                                 -protocol $protocol `
                                                 -remoteScriptJobArguments $remoteScriptJobArguments `
                                                 -sessionOption $sessionOption `
                                                 -uploadLogFiles:$enableDetailedLogging

             Write-Verbose "Sequential file copy: Invoke-RemoteScript completed"
        }
        catch
        {
            Write-Verbose "Sequential file copy: Invoke-RemoteScript threw exception"
            throw
        }

        if($copyJobResult.ExitCode -eq 0)
        {
            Write-Verbose "Copy source files status for $_ : Successful"
        }
        else
        {
            Write-Verbose "Copy source files status for $_ : Failed"
            ThrowError -errorMessage (Get-VstsLocString -Key "AFC_CopyFailed" -ArgumentList $_)
        }
    }

    Write-Verbose "Successfully finished sequential file copy"
}

function Copy-FilesToAzureVMsFromStorageContainer
{
    param(
        [string[]]$targetMachineNames,
        [pscredential]$credential,
        [string]$protocol,
        [object]$sessionOption,
        [string]$blobStorageEndpoint,
        [string]$containerName,
        [string]$targetPath,
        [bool]$cleanTargetBeforeCopy,
        [bool]$copyFilesInParallel,
        [string]$additionalArguments,
        [string]$azCopyToolLocation,
        [scriptblock]$fileCopyJobScript,
        [bool]$enableDetailedLogging,
        [bool]$useSanitizerActivate = $false,
        [bool]$useSourcePathHardening = $false,
        [bool]$useSecureAzCopy = $false
    )

    # Generate storage container URL
    $containerURL = [string]::Format("{0}/{1}", $blobStorageEndpoint.Trim("/"), $containerName)

    $azCopyToolFileNames = Get-ChildItem $azCopyToolLocation | Select-Object -ExpandProperty Name
    $azCopyToolFilePaths = Get-ChildItem $azCopyToolLocation | Select-Object -ExpandProperty FullName

    $azCopyToolFileContents = @()

    foreach ($file in $azCopyToolFilePaths)
    {
        $azCopyToolFileContents += [Convert]::ToBase64String([System.IO.File]::ReadAllBytes($file))
    }

    $inlineScriptText = $fileCopyJobScript.ToString()

    try
    {
        $disableTargetPathHardening = (Get-VstsPipelineFeature -FeatureName 'AzureFileCopyV6.DisableTargetPathHardening' -ErrorAction Stop) -eq $true
    }
    catch
    {
        Write-Warning 'Failed to read the AzureFileCopyV6.DisableTargetPathHardening feature flag. Defaulting to disabled.'
        $disableTargetPathHardening = $false
    }
    if (-not $disableTargetPathHardening)
    {
        # PowerShell accepts typographic single quotes too, so ASCII-only escaping is insufficient.
        $escapedContainerURL = [System.Management.Automation.Language.CodeGeneration]::EscapeSingleQuotedStringContent($containerURL)
        $escapedTargetPath = [System.Management.Automation.Language.CodeGeneration]::EscapeSingleQuotedStringContent($targetPath)
        $escapedAdditionalArguments = [System.Management.Automation.Language.CodeGeneration]::EscapeSingleQuotedStringContent($additionalArguments)
        $scriptBlockArgs = " -containerURL '$escapedContainerURL' -targetPath '$escapedTargetPath' -additionalArguments '$escapedAdditionalArguments'"
    }
    else
    {
        $scriptBlockArgs = " -containerURL '$containerURL' -targetPath '$targetPath' -additionalArguments '$additionalArguments' -disableTargetPathHardening"
    }
    if($cleanTargetBeforeCopy)
    {
        $scriptBlockArgs += " -CleanTargetBeforeCopy"
    }
    if($enableDetailedLogging)
    {
        $scriptBlockArgs += " -EnableDetailedLogging"
    }
    if($useSanitizerActivate)
    {
        $scriptBlockArgs += " -useSanitizerActivate"
    }
    if($useSourcePathHardening)
    {
        $scriptBlockArgs += " -useSourcePathHardening"
    }

    # Rollback preserves the original parser dependency: only SourcePath hardening needs it.
    if (!$disableTargetPathHardening -or $useSourcePathHardening)
    {
        $splitAdditionalArgumentsFunctionInfo = Get-Item -Path function:Split-AdditionalArguments -ErrorAction SilentlyContinue
        if(!$splitAdditionalArgumentsFunctionInfo)
        {
            throw "Split-AdditionalArguments function was not found. Ensure the Sanitizer module is imported."
        }
        $inlineScriptText = $inlineScriptText.Replace('# Split-AdditionalArguments-Placeholder', $splitAdditionalArgumentsFunctionInfo.ScriptBlock.ToString())
    }
    if($useSecureAzCopy)
    {
        $scriptBlockArgs += " -useSecureAzCopy"
        $secureAzCopyFunctionInfo = Get-Item -Path function:Get-SecureAzCopyCommandPath -ErrorAction SilentlyContinue
        if(!$secureAzCopyFunctionInfo)
        {
            throw "Get-SecureAzCopyCommandPath function was not found. Ensure the AzureFileCopyRemoteJob module is imported when secure AzCopy provisioning is enabled."
        }
        $inlineScriptText = $inlineScriptText.Replace('# Get-SecureAzCopyCommandPath-Placeholder', $secureAzCopyFunctionInfo.ScriptBlock.ToString())
    }

    $remoteScriptJobArguments = @{
        inline = $true;
        inlineScript = $inlineScriptText;
        scriptArguments = $scriptBlockArgs;
        errorActionPreference = "Stop";
        failOnStdErr = $true;
    }

    if($copyFilesInParallel)
    {
        Copy-FilesParallellyToAzureVMs -targetMachineNames $targetMachineNames `
                                       -credential $credential `
                                       -protocol $protocol `
                                       -remoteScriptJobArguments $remoteScriptJobArguments `
                                       -sessionOption $sessionOption `
                                       -enableDetailedLogging $enableDetailedLogging
    }
    else
    {
        Copy-FilesSequentiallyToAzureVMs -targetMachineNames $targetMachineNames `
                                         -credential $credential `
                                         -protocol $protocol `
                                         -remoteScriptJobArguments $remoteScriptJobArguments `
                                         -sessionOption $sessionOption `
                                         -enableDetailedLogging $enableDetailedLogging
    }
}

function Validate-CustomScriptExecutionStatus
{
    param([string]$resourceGroupName,
        [string]$vmName,
        [string]$extensionName,
        [object]$endpoint,
        [string]$connectedServiceNameARM)

    Write-Verbose "Validating the winrm configuration custom script extension status"

    $isScriptExecutionPassed = $true
    try
    {
        $status = Get-AzureMachineStatus -resourceGroupName $resourceGroupName -Name $vmName

        # For AzurePS < 1.0.4 $_.ExtensionType is applicable.
        $customScriptExtension = $status.Extensions | Where-Object { ($_.ExtensionType -eq "Microsoft.Compute.CustomScriptExtension" -or $_.Type -eq "Microsoft.Compute.CustomScriptExtension") -and $_.Name -eq $extensionName }

        if($customScriptExtension)
        {
            $subStatuses = $customScriptExtension.SubStatuses
            $subStatusesStr = $subStatuses | Out-String

            Write-Verbose "Custom script extension execution statuses: $subStatusesStr"

            if($subStatuses)
            {
                foreach($subStatus in $subStatuses)
                {
                    if($subStatus.Code.Contains("ComponentStatus/StdErr") -and (-not [string]::IsNullOrEmpty($subStatus.Message)))
                    {
                        $isScriptExecutionPassed = $false
                        $errMessage = $subStatus.Message
                        break
                    }
                }
            }
            else
            {
                $isScriptExecutionPassed = $false
                $errMessage = "No execution status exists for the custom script extension '$extensionName'"
            }
        }
        else
        {
            $isScriptExecutionPassed = $false
            $errMessage = "No custom script extension '$extensionName' exists"
        }
    }
    catch
    {
        $isScriptExecutionPassed = $false
        $errMessage = $_.Exception.Message
    }

    if(-not $isScriptExecutionPassed)
    {
        $response = Remove-AzureMachineCustomScriptExtension -resourceGroupName $resourceGroupName -vmName $vmName -name $extensionName `
            -endpoint $endpoint -connectedServiceNameARM $connectedServiceNameARM
        throw (Get-VstsLocString -Key "AFC_SetCustomScriptExtensionFailed" -ArgumentList $extensionName, $vmName, $errMessage)
    }

    Write-Verbose "Validated the script execution successfully"
}

function Is-WinRMCustomScriptExtensionExists
{
    param([string]$resourceGroupName,
          [string]$vmName,
          [string]$extensionName,
          [string]$connectedServiceName)

    $isExtensionExists = $true
    $removeExtension = $false

    try
    {
        $serviceEndpoint = Get-Endpoint $connectedServiceName
        $customScriptExtension = Get-AzureMachineCustomScriptExtension -resourceGroupName $resourceGroupName -vmName $vmName -name $extensionName `
            -endpoint $serviceEndpoint -connectedServiceNameARM $connectedServiceName

        if($customScriptExtension)
        {
            if($customScriptExtension.ProvisioningState -ne "Succeeded")
            {
                $removeExtension = $true
            }
            else
            {
                try
                {
                    Validate-CustomScriptExecutionStatus -resourceGroupName $resourceGroupName -vmName $vmName -extensionName $extensionName -endpoint $serviceEndpoint
                }
                catch
                {
                    $isExtensionExists = $false
                }
            }
        }
        else
        {
            $isExtensionExists = $false
        }
    }
    catch
    {
        $isExtensionExists = $false
    }

    if($removeExtension)
    {
        $response = Remove-AzureMachineCustomScriptExtension -resourceGroupName $resourceGroupName -vmName $vmName -name $extensionName `
            -endpoint $serviceEndpoint -connectedServiceNameARM $connectedServiceName

        try
        {
            $index = 1
            $maxCount = 45   # Setting timeout for deleting extension as 15 mins.

            while($index -le $maxCount) {
                Write-Verbose "Checking WinRM custom script extension status $index times"

                $customScriptExtension = Get-AzureMachineCustomScriptExtension -resourceGroupName $resourceGroupName -vmName $vmName -name $extensionName `
                    -endpoint $serviceEndpoint -connectedServiceNameARM $connectedServiceName

                if(-not $customScriptExtension -or $customScriptExtension.ProvisioningState -ne "deleting")
                {
                    break
                }

                start-sleep -s 20
                $index = $index + 1
            }
        }
        catch
        {
            Write-Verbose ("Failed to get extension with error : " + $_.exception.message)
        }

        if ($index -gt $maxCount)
        {
            Write-Warning (Get-VstsLocString -Key AFC_UninstallWinRMCustomScriptExtension)
        }

        $isExtensionExists = $false
    }

    $isExtensionExists
}

function Get-TargetUriFromFwdLink {
    param(
        [string]$fwdLink
    )
    Write-Verbose "Trying to get the target uri from the fwdLink: $fwdLink"
    $proxy = Get-VstsWebProxy
    Add-Type -AssemblyName System.Net.Http
    $validHttpRedirectCodes = @(
        [System.Net.HttpStatusCode]::Moved,
        [System.Net.HttpStatusCode]::MovedPermanently,
        [System.Net.HttpStatusCode]::Found,
        [System.Net.HttpStatusCode]::Redirect,
        [System.Net.HttpStatusCode]::RedirectKeepVerb,
        [System.Net.HttpStatusCode]::TemporaryRedirect
    )
    $HttpClientHandler = New-Object System.Net.Http.HttpClientHandler
    $HttpClientHandler.Proxy = $proxy
    $HttpClientHandler.AllowAutoRedirect = $false
    $HttpClient = New-Object System.Net.Http.HttpClient -ArgumentList $HttpClientHandler
    $response = $HttpClient.GetAsync($fwdLink)
    $response.Wait()
    if($validHttpRedirectCodes.IndexOf($response.Result.StatusCode) -eq -1) {
        Write-Verbose "The http response code: $([int]$response.Result.StatusCode) is not a valid redirect response code."
        throw (Get-VstsLocString -Key "AFC_RedirectResponseInvalidStatusCode" -ArgumentList $([int]$response.Result.StatusCode))
    }
    $targetUri =  $response.Result.Headers.Location.AbsoluteUri
    if([string]::IsNullOrEmpty($targetUri)) {
        Write-Verbose "The target uri is null"
        throw (Get-VstsLocString -Key "AFC_RedirectResponseLocationHeaderIsNull")
    }
    Write-Verbose "The target uri is: $targetUri"
    return $targetUri
}

function Add-WinRMHttpsNetworkSecurityRuleConfig
{
    param([string]$resourceGroupName,
          [string]$vmId,
          [string]$ruleName,
          [string]$rulePriotity,
          [string]$winrmHttpsPort)

    Write-Verbose "Trying to add a network security group rule"

    try
    {
        $securityGroups = Get-NetworkSecurityGroups -resourceGroupName $resourceGroupName -vmId $vmId

        if($securityGroups.Count -gt 0)
        {
            Add-NetworkSecurityRuleConfig -resourceGroupName $resourceGroupName -securityGroups $securityGroups -ruleName $ruleName -rulePriotity $rulePriotity -winrmHttpsPort $winrmHttpsPort
        }
    }
    catch
    {
        Write-Telemetry "Task_InternalError" "NetworkSecurityRuleConfigFailed"
        Write-Warning (Get-VstsLocString -Key "AFC_AddNetworkSecurityRuleFailed" -ArgumentList $_.exception.message)
    }
}

function Add-AzureVMCustomScriptExtension
{
    param([string]$resourceGroupName,
          [string]$vmId,
          [string]$vmName,
          [string]$dnsName,
          [string]$location,
          [string]$connectedServiceName)

    $configWinRMScriptFileFwdLink ="https://aka.ms/vstsconfigurewinrm"
    $makeCertFileFwdLink ="https://aka.ms/vstsmakecertexe"
    $scriptToRun="ConfigureWinRM.ps1"
    $extensionName="WinRMCustomScriptExtension"
    $ruleName = "VSO-Custom-WinRM-Https-Port"
    $rulePriotity="3986"
    $winrmHttpsPort = "5986"

    Write-Verbose "Adding custom script extension '$extensionName' for virtual machine '$vmName'"
    Write-Verbose "VM Location : $location"
    Write-Verbose "VM DNS : $dnsName"

    try
    {
        $endpoint = Get-Endpoint $connectedServiceName
        $isExtensionExists = Is-WinRMCustomScriptExtensionExists -resourceGroupName $resourceGroupName -vmName $vmName -extensionName $extensionName `
            -connectedServiceName $connectedServiceName
        Write-Verbose -Verbose "IsExtensionExists: $isExtensionExists"

        if($isExtensionExists)
        {
            Add-WinRMHttpsNetworkSecurityRuleConfig -resourceGroupName $resourceGroupName -vmId $vmId -ruleName $ruleName -rulePriotity $rulePriotity -winrmHttpsPort $winrmHttpsPort

            Write-Verbose "Skipping the addition of custom script extension '$extensionName' as it already exists"
            return
        }

        $configWinRMScriptFile = Get-TargetUriFromFwdLink -fwdLink $configWinRMScriptFileFwdLink
        $makeCertFile = Get-TargetUriFromFwdLink -fwdLink $makeCertFileFwdLink

        $result = Set-AzureMachineCustomScriptExtension -resourceGroupName $resourceGroupName -vmName $vmName -name $extensionName -fileUri $configWinRMScriptFile, $makeCertFile  -run $scriptToRun -argument $dnsName -location $location
        $resultDetails = $result | ConvertTo-Json
        Write-Verbose "Set-AzureMachineCustomScriptExtension completed with response : $resultDetails"

        if($result.Status -ne "Succeeded")
        {
            Write-Telemetry "Task_InternalError" "ProvisionVmCustomScriptFailed"

            $response = Remove-AzureMachineCustomScriptExtension -resourceGroupName $resourceGroupName -vmName $vmName -name $extensionName `
                -endpoint $endpoint -connectedServiceNameARM $connectedServiceName
            throw (Get-VstsLocString -Key "AFC_UnableToSetCustomScriptExtension" -ArgumentList $extensionName, $vmName, $result.Error.Message)
        }

        Validate-CustomScriptExecutionStatus -resourceGroupName $resourceGroupName -vmName $vmName -extensionName $extensionName -endpoint $endpoint
        Add-WinRMHttpsNetworkSecurityRuleConfig -resourceGroupName $resourceGroupName -vmId $vmId -ruleName $ruleName -rulePriotity $rulePriotity -winrmHttpsPort $winrmHttpsPort
    }
    catch
    {
         Write-Telemetry "Task_InternalError" "ExecutionOfVmCustomScriptFailed:$exceptionType"
         throw (Get-VstsLocString -Key "AFC_CopyPrereqsFailed" -ArgumentList $_.exception.message)
    }

    Write-Verbose "Successfully added the custom script extension '$extensionName' for virtual machine '$vmName'"
}

function Check-ContainerNameAndArgs
{
    param([string]$containerName,
          [string]$additionalArguments)

    $additionalArguments = ' ' + $additionalArguments + ' '
    if($containerName -eq '$root' -and $additionalArguments -like '* --recursive *')
    {
        Write-Warning (Get-vstsLocString -Key "AFC_RootContainerAndDirectory")
    }
}

function Get-InvokeRemoteScriptParameters
{
    param([object][Parameter(Mandatory=$true)]$azureVMResourcesProperties,
          [object]$networkCredentials,
          [bool]$skipCACheck)

    $sessionOption = New-PSSessionOption -SkipCACheck:$skipCACheck

    $psCredentials = New-Object PSCredential($networkCredentials.UserName, (ConvertTo-SecureString $networkCredentials.Password -AsPlainText -Force))

    $targetMachines = @()
    foreach($vm in $azureVMResourcesProperties.Values)
    {
        $targetMachines += [string]::Format("{0}:{1}", $vm.fqdn, $vm.winRMHttpsPort)
    }

    $protocol = 'https'

    return @{
        targetMachineNames = $targetMachines;
        credential = $psCredentials;
        protocol = $protocol;
        sessionOption = $sessionOption
    }
}

function CleanUp-PSModulePathForHostedAgent {

    # Define the module paths to clean up
    $modulePaths = @(
        "C:\Modules\azurerm_2.1.0",
        "C:\\Modules\azurerm_2.1.0",
        "C:\Modules\azure_2.1.0",
        "C:\\Modules\azure_2.1.0"
    )
    
    # Clean up PSModulePath for hosted agent
    $newEnvPSModulePath = $env:PSModulePath
   
    foreach ($modulePath in $modulePaths) {
        if ($newEnvPSModulePath.split(";") -contains $modulePath) {
            $newEnvPSModulePath = (($newEnvPSModulePath).Split(";") | ? { $_ -ne $modulePath }) -join ";"
            Write-Verbose "$modulePath removed. Restart the prompt for the changes to take effect."
        }
        else {
            Write-Verbose "$modulePath is not present in $newEnvPSModulePath"
        }
    }
   
    if (Test-Path "C:\Modules\az_*") {
        $azPSModulePath = (Get-ChildItem "C:\Modules\az_*" -Directory `
            | Sort-Object { [version]$_.Name.Split('_')[-1] } `
            | Select-Object -Last 1).FullName

        Write-Verbose "Found Az module path $azPSModulePath, will be used"
        $env:PSModulePath = ($azPSModulePath + ";" + $newEnvPSModulePath).Trim(";")
    }
}