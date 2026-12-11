Trace-VstsEnteringInvocation $MyInvocation
Import-VstsLocStrings "$PSScriptRoot\Task.json"

function Write-Exception
{
    param (
        $exception,
        $errorRecord
    )

    if ($null -ne $errorRecord)
    {
        throw $errorRecord
    }

    if ($null -ne $exception)
    {
        $currentException = $exception
        while ($null -ne $currentException)
        {
            Write-Error $currentException -ErrorAction Continue
            $currentException = $currentException.InnerException
        }

        throw $exception
    }
}

function Get-SingleFile
{
    param (
        [string]$pattern
    )

    Write-Verbose "Finding files with pattern $pattern"
    $files = Find-VstsFiles -LegacyPattern "$pattern"
    Write-Verbose "Matched files = $files"

    if ($files -is [system.array])
    {
        throw (Get-VstsLocString -Key "Foundmorethanonefiletodeploywithsearchpattern0Therecanbeonlyone" -ArgumentList $pattern)
    }
    else
    {
        if (!$files)
        {
            throw (Get-VstsLocString -Key "Nofileswerefoundtodeploywithsearchpattern0" -ArgumentList $pattern)
        }
        return $files
    }
}

function New-SqlBatchFilesDestDirectory
{
    param (
        [string]$directoryName
    )

    if ((Test-Path -Path $directoryName) -eq $true) 
    {
        
        Get-ChildItem -Path $directoryName -Force -Recurse |
            Sort-Object -Property FullName -Descending |
            Remove-Item -Recurse -Force | Out-Null

        Remove-Item -Path $directoryName -Force | Out-Null
    }

    New-Item -Path $directoryName -ItemType Directory | Out-Null
}

$taskType = Get-VstsInput -Name "TaskType" -Require
$dacpacFile = Get-VstsInput -Name "dacpacFile"
$sqlFiles = Get-VstsInput -Name "sqlFile" 
$executeInTransaction = Get-VstsInput -Name "ExecuteInTransaction" -AsBool
$exclusiveLock = Get-VstsInput -Name "ExclusiveLock" -AsBool
$appLockName = Get-VstsInput -Name "AppLockName" 
$inlineSql = Get-VstsInput -Name "inlineSql"
$targetMethod = Get-VstsInput -Name "targetMethod"
$serverName = Get-VstsInput -Name "serverName"
$databaseName = Get-VstsInput -Name "databaseName"
$authscheme = Get-VstsInput -Name "authscheme"
$sqlUsername = Get-VstsInput -Name "sqlUsername"
$sqlPassword = Get-VstsInput -Name "sqlPassword"
$connectionString = Get-VstsInput -Name "connectionString"
$publishProfile = Get-VstsInput -Name "publishProfile"
$additionalArguments = Get-VstsInput -Name "additionalArguments"
$additionalArgumentsSql = Get-VstsInput -Name "additionalArgumentsSql"


Import-Module $PSScriptRoot\ps_modules\TaskModuleSqlUtility
Import-Module $PSScriptRoot\ps_modules\Sanitizer
Import-Module $PSScriptRoot\ps_modules\ExternalOutputSanitizer

# Dot-source TaskModuleSqlUtility's helper scripts: the module only exports
# Invoke-DacpacDeployment / Invoke-SqlQueryDeployment, so V2 functions in Utility.ps1 need these in task scope.
$sqlPackageHelpersPath = "$PSScriptRoot\ps_modules\TaskModuleSqlUtility\SqlPackageOnTargetMachines.ps1"
$sqlQueryHelpersPath = "$PSScriptRoot\ps_modules\TaskModuleSqlUtility\SqlQueryOnTargetMachines.ps1"
if (Test-Path $sqlPackageHelpersPath) {
    . $sqlPackageHelpersPath
}
if (Test-Path $sqlQueryHelpersPath) {
    . $sqlQueryHelpersPath
}

. "$PSScriptRoot\Utility.ps1"
. "$PSScriptRoot\GenerateSqlBatchFiles.ps1"

$encodedServerName = GetSHA256String($serverName)
$encodedDatabaseName = GetSHA256String($databaseName)
$telemetryJsonContent = -join("{`"serverName`": `"$encodedServerName`",",
                              "`"databaseName`": `"$encodedDatabaseName`"}")
Write-Host "##vso[telemetry.publish area=SqlDacpacDeploymentOnMachineGroup;feature=SqlDacpacDeploymentOnMachineGroup]$telemetryJsonContent"

Try
{
    # Output of the deployment is written to the log as plain text; other output is handled in Utility.ps1.
    . {

    if ($taskType -ne "dacpac")
    {
        $additionalArguments = $additionalArgumentsSql
        $targetMethod = "server"
    }

    if($sqlUsername -and $sqlPassword)
    {
        $secureAdminPassword = "$sqlPassword" | ConvertTo-SecureString  -AsPlainText -Force
        $sqlServerCredentials = New-Object System.Management.Automation.PSCredential ("$sqlUserName", $secureAdminPassword)
    }

    if ($taskType -eq "dacpac")
    {
        $dacpacFile = Get-SingleFile -pattern $dacpacFile
        if (Should-UseSanitizedArguments) {
            Invoke-DacpacDeploymentV2 -dacpacFile $dacpacFile -targetMethod $targetMethod -serverName $serverName -databaseName $databaseName -authscheme $authscheme -sqlServerCredentials $sqlServerCredentials -connectionString $connectionString -publishProfile $publishProfile -additionalArguments $additionalArguments
        } else {
            Invoke-DacpacDeployment -dacpacFile $dacpacFile -targetMethod $targetMethod -serverName $serverName -databaseName $databaseName -authscheme $authscheme -sqlServerCredentials $sqlServerCredentials -connectionString $connectionString -publishProfile $publishProfile -additionalArguments $additionalArguments
        }
    }
    else
    {
        if ($taskType -eq "sqlQuery")
        {
            if ($executeInTransaction)
            {
                if ($exclusiveLock -and ($appLockName.Length -eq 0))
                {
                    Write-Error "Invalid Applock name. exclusiveLock: $exclusiveLock, appLockName: $appLockName"
                }
                
                $batch = 1
                $destPath = [System.IO.Path]::Combine($env:SYSTEM_DEFAULTWORKINGDIRECTORY, "batchdir")
                New-SqlBatchFilesDestDirectory -directoryName $destPath

                $sqlScriptsWithExpandedPath = ""
                $sqlScriptFiles = $sqlFiles -split ";"
                foreach ($sqlScript in $sqlScriptFiles) 
                {
                    $sqlScript = $sqlScript.Trim()
                    if (-not [string]::IsNullOrEmpty($sqlScript)) 
                    {
                        $sqlScript = Get-SingleFile -pattern $sqlScript
                        $batchFiles = Create-BatchFilesForSqlFile -sqlFilePath $sqlScript -destPath $destPath -batch $batch
                        $sqlScriptsWithExpandedPath = $sqlScriptsWithExpandedPath + $batchFiles + "; "
                        $batch = [int]$batch + 1
                    }
                }
                Write-Verbose "Executing sql scripts $sqlScriptsWithExpandedPath under transaction using app lock $appLockName"
                if (Should-UseSanitizedArguments) {
                    Invoke-SqlScriptsInTransactionV2 -serverName $serverName -databaseName $databaseName -appLockName $appLockName -sqlscriptFiles $sqlScriptsWithExpandedPath -authscheme $authscheme -sqlServerCredentials $sqlServerCredentials -additionalArguments $additionalArguments
                } else {
                    Invoke-SqlScriptsInTransaction -serverName $serverName -databaseName $databaseName -appLockName $appLockName -sqlscriptFiles $sqlScriptsWithExpandedPath -authscheme $authscheme -sqlServerCredentials $sqlServerCredentials -additionalArguments $additionalArguments
                }

                if ($env:system_debug -eq $false)
                {
                    #Leave the batch files if in debug mode. Remove otherwise.
                    Get-ChildItem -Path $destPath -Force -Recurse |
                        Sort-Object -Property FullName -Descending |
                        Remove-Item -Recurse -Force | Out-Null
                    Remove-Item -Path $destPath -Force
                }
                
            } 
            else 
            {
                $sqlScriptFiles = $sqlFiles -split ";"
                foreach ($sqlScript in $sqlScriptFiles) 
                {
                    $sqlScript = $sqlScript.Trim()
                    if (-not [string]::IsNullOrEmpty($sqlScript)) 
                    {
                        $sqlScript = Get-SingleFile -pattern $sqlScript
                        if (Should-UseSanitizedArguments) {
                            Invoke-SqlQueryDeploymentV2 -taskType $taskType -sqlFile $sqlScript -serverName $serverName -databaseName $databaseName -authscheme $authscheme -sqlServerCredentials $sqlServerCredentials -additionalArguments $additionalArguments
                        } else {
                            Invoke-SqlQueryDeployment -taskType $taskType -sqlFile $sqlScript -serverName $serverName -databaseName $databaseName -authscheme $authscheme -sqlServerCredentials $sqlServerCredentials -additionalArguments $additionalArguments
                        }
                    }
                }
            }
        }
        else 
        {
            if (Should-UseSanitizedArguments) {
                $enableVerboseLogging = Get-VstsPipelineFeature -FeatureName "EnableVerboseLogging"
                Invoke-SqlQueryDeploymentV2 -taskType $taskType -inlineSql $inlineSql -serverName $serverName -databaseName $databaseName -authscheme $authscheme -sqlServerCredentials $sqlServerCredentials -additionalArguments $additionalArguments -enableVerboseLogging $enableVerboseLogging
            } else {
                $enableVerboseLogging = Get-VstsPipelineFeature -FeatureName "EnableVerboseLogging"
                & {
                    # Plain-text Write-Host for this call only (Write-HostAsPlainText in Utility.ps1).
                    Set-Alias -Name Write-Host -Value Write-HostAsPlainText
                    Invoke-SqlQueryDeployment -taskType $taskType -inlineSql $inlineSql -serverName $serverName -databaseName $databaseName -authscheme $authscheme -sqlServerCredentials $sqlServerCredentials -additionalArguments $additionalArguments -enableVerboseLogging $enableVerboseLogging
                }
            }
        }
    }
    } | Out-String -Stream | Protect-ExternalOutput -Source 'remote'
}
Catch [System.Management.Automation.CommandNotFoundException]
{
    if ($_.Exception.CommandName -ieq "Invoke-Sqlcmd")
    {
        Write-Error (Get-VstsLocString -Key "SQLPowershellModuleisnotinstalledonyouragentmachine")
        Write-Error (Get-VstsLocString -Key "InstallPowershellToolsharedManagementObjectsdependency")
        Write-Error (Get-VstsLocString -Key "RestartagentmachineafterinstallingtoolstoregisterModulepathupdates")
        Write-Error (Get-VstsLocString -Key "RunImportModuleSQLPSonyouragentPowershellprompt")
    }

    Write-Exception -exception $_.Exception -errorRecord $_
}
Catch [Exception]
{
    Write-Exception -exception $_.Exception -errorRecord $_
}
