param (
    [string]$environmentName,
    [string]$adminUserName,
    [string]$adminPassword,
    [string]$resourceFilteringMethod,
    [string]$machineNames,
    [string]$sourcePath,
    [string]$targetPath,
    $additionalArguments,
    [string]$cleanTargetBeforeCopy,
    [string]$copyFilesInParallel
    )

Write-Verbose "Entering script WindowsMachineFileCopy.ps1"
Write-Verbose "environmentName = $environmentName"
Write-Verbose "adminUserName = $adminUserName"
Write-Verbose "resourceFilteringMethod = $resourceFilteringMethod"
Write-Verbose "machineNames = $machineNames"
Write-Verbose "sourcePath = $sourcePath"
Write-Verbose "targetPath = $targetPath"
Write-Verbose "additionalArguments = $additionalArguments"
Write-Verbose "copyFilesInParallel = $copyFilesInParallel"
Write-Verbose "cleanTargetBeforeCopy = $cleanTargetBeforeCopy"

# Import VstsTaskSdk with NonInteractive, as the PowerShell3 handler does. This task runs on the
# legacy PowerShell host, which does not implement Read-Host; without NonInteractive, looking up a
# variable that is not set (e.g. Get-VstsPipelineFeature for an unset feature) prompts through
# Read-Host and writes a "The method or operation is not implemented." error that fails the task.
Import-Module $PSScriptRoot/ps_modules/VstsTaskSdk -ArgumentList @{ NonInteractive = $true }

. $PSScriptRoot/RoboCopyJob.ps1
. $PSScriptRoot/Utility.ps1

# Sanitizes the machine FQDN / target path echoed below; these are resource properties
# (e.g. a Deployment Group machine's FQDN), not this task's own validated input.
Import-Module $PSScriptRoot\ps_modules\ExternalOutputSanitizer

import-module "Microsoft.TeamFoundation.DistributedTask.Task.Common"
import-module "Microsoft.TeamFoundation.DistributedTask.Task.Internal"
import-module "Microsoft.TeamFoundation.DistributedTask.Task.DevTestLabs"
import-module "Microsoft.TeamFoundation.DistributedTask.Task.Deployment.Internal" -ErrorAction Ignore

# Sanitizer
Import-Module $PSScriptRoot\ps_modules\Sanitizer
$useSanitizerCall = Get-SanitizerCallStatus
$useSanitizerActivate = Get-SanitizerActivateStatus

# Re-import VstsTaskSdk (-Force) here: the legacy Microsoft.TeamFoundation.DistributedTask.Task.Common
# module imported above also exports a cmdlet named Get-TaskVariable, which can shadow VstsTaskSdk's
# own Get-TaskVariable function of the same name and break Get-VstsPipelineFeature (it calls
# Get-TaskVariable internally). Forcing VstsTaskSdk back in ensures its function wins the name collision.
Import-Module $PSScriptRoot/ps_modules/VstsTaskSdk -Force -ArgumentList @{ NonInteractive = $true }
$enableWindowsMachineFileCopyArgumentsHardening = Get-VstsPipelineFeature -FeatureName 'EnableWindowsMachineFileCopyArgumentsHardening'

$enableLegacyWindowsMachineFileCopyNetUseCommand = Get-VstsPipelineFeature -FeatureName 'EnableLegacyWindowsMachineFileCopyNetUseCommand'

if ($useSanitizerCall) {
    $sanitizedArguments = Protect-ScriptArguments -InputArgs $additionalArguments -TaskName "WindowsMachineFileCopyV1"
}

if ($useSanitizerActivate) {
    if ($enableWindowsMachineFileCopyArgumentsHardening) {
        $additionalArguments = $sanitizedArguments
    }
    else {
        $additionalArguments = $sanitizedArguments -join " "
    }
}
elseif ($enableWindowsMachineFileCopyArgumentsHardening -and -not [string]::IsNullOrWhiteSpace($additionalArguments)) {
    $additionalArguments = Split-AdditionalArguments -additionalArguments $additionalArguments
}
# keep machineNames parameter name unchanged due to back compatibility
$machineFilter = $machineNames
$sourcePath = $sourcePath.Trim('"')
$targetPath = $targetPath.Trim('"')

# Default + constants #
$resourceFQDNKeyName = Get-ResourceFQDNTagKey

# Protect-ExternalOutput's encoding round-trip must reflect whatever encoding this process will
# actually use when it writes redirected console output (so the look-alike-character defense
# simulates reality), computed once, here, in the main process. A background job spawned by
# Start-Job (parallel copy) runs as a separate, console-less process with its own unrelated
# default encoding, so it must not re-derive this itself - it inherits this value instead.
$outputEncodingWebName = [Console]::OutputEncoding.WebName

$envOperationStatus = 'Passed'

Validate-SourcePath $sourcePath
Validate-DestinationPath $targetPath $environmentName

if([string]::IsNullOrWhiteSpace($environmentName))
{
    Write-Verbose "No environment found. Copying to destination."

    Write-Output (Get-LocalizedString -Key "Copy started for - '{0}'" -ArgumentList $targetPath | Protect-ExternalOutput -Source 'remote' -VsoCommandMode 'blockAndTelemetry')
    Copy-OnLocalMachine -sourcePath $sourcePath -targetPath $targetPath -adminUserName $adminUserName -adminPassword $adminPassword `
                        -cleanTargetBeforeCopy $cleanTargetBeforeCopy -additionalArguments $additionalArguments -useSanitizerActivate $useSanitizerActivate -enableWindowsMachineFileCopyArgumentsHardening $enableWindowsMachineFileCopyArgumentsHardening -scriptRoot $PSScriptRoot -enableLegacyWindowsMachineFileCopyNetUseCommand $enableLegacyWindowsMachineFileCopyNetUseCommand -outputEncodingWebName $outputEncodingWebName
    Write-Verbose "Files copied to destination successfully."
}
else
{

    $connection = Get-VssConnection -TaskContext $distributedTaskContext

    Write-Verbose "Starting Register-Environment cmdlet call for environment : $environmentName with filter $machineFilter"
    $environment = Register-Environment -EnvironmentName $environmentName -EnvironmentSpecification $environmentName -UserName $adminUserName -Password $adminPassword -Connection $connection -TaskContext $distributedTaskContext -ResourceFilter $machineFilter
    Write-Verbose "Completed Register-Environment cmdlet call for environment : $environmentName"

    $fetchedEnvironmentName = $environment.Name

    Write-Verbose "Starting Get-EnvironmentResources cmdlet call on environment name: $fetchedEnvironmentName"
    $resources = Get-EnvironmentResources -Environment $environment
    Write-Verbose "Completed Get-EnvironmentResources cmdlet call for environment name: $fetchedEnvironmentName"

    if ($resources.Count -eq 0)
    {
         throw (Get-LocalizedString -Key "No machine exists under environment: '{0}' for deployment" -ArgumentList $environmentName)
    }

    $resourcesPropertyBag = Get-ResourcesProperties -envName $fetchedEnvironmentName -resources $resources

    if($copyFilesInParallel -eq "false" -or  ( $resources.Count -eq 1 ))
    {
        foreach($resource in $resources)
        {
            $resourceProperties = $resourcesPropertyBag.Item($resource.Id)
            $machine = $resourceProperties.fqdn        

            Write-Output (Get-LocalizedString -Key "Copy started for - '{0}'" -ArgumentList $machine | Protect-ExternalOutput -Source 'remote' -VsoCommandMode 'blockAndTelemetry')

            Invoke-Command -ScriptBlock $CopyJob -ArgumentList $machine, $sourcePath, $targetPath, $resourceProperties.credential, $cleanTargetBeforeCopy, $additionalArguments, $useSanitizerActivate, $enableWindowsMachineFileCopyArgumentsHardening, $PSScriptRoot, $enableLegacyWindowsMachineFileCopyNetUseCommand, $outputEncodingWebName
        } 
    }
    else
    {
        [hashtable]$Jobs = @{} 

        foreach($resource in $resources)
        {
            $resourceProperties = $resourcesPropertyBag.Item($resource.Id)

            $machine = $resourceProperties.fqdn        

            Write-Output (Get-LocalizedString -Key "Copy started for - '{0}'" -ArgumentList $machine | Protect-ExternalOutput -Source 'remote' -VsoCommandMode 'blockAndTelemetry')

            $job = Start-Job -ScriptBlock $CopyJob -ArgumentList $machine, $sourcePath, $targetPath, $resourceProperties.credential, $cleanTargetBeforeCopy, $additionalArguments, $useSanitizerActivate, $enableWindowsMachineFileCopyArgumentsHardening, $PSScriptRoot, $enableLegacyWindowsMachineFileCopyNetUseCommand, $outputEncodingWebName

            $Jobs.Add($job.Id, $resourceProperties)
        }        

        While ($Jobs.Count -gt 0)
        {
            Start-Sleep 10 
            foreach($job in Get-Job)
            {
                if($Jobs.ContainsKey($job.Id) -and $job.State -ne "Running")
                {
                    Receive-Job -Id $job.Id
                    Remove-Job $Job                 
                    $Jobs.Remove($job.Id)
                } 
            }
        }
    }
}

Write-Verbose "Leaving script WindowsMachineFileCopy.ps1"
