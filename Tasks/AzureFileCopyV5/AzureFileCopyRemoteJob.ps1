$AzureFileCopyRemoteJob = {
    param(
        [string]$containerURL,
        [string]$targetPath,
        [string]$containerSasToken,
        [string]$additionalArguments,
        [switch]$CleanTargetBeforeCopy,
        [switch]$EnableDetailedLogging,
        [switch]$useSanitizerActivate,
        [switch]$useSourcePathHardening,
        [switch]$disableTargetPathHardening,
        [switch]$useSecureAzCopy
    )

    function Write-DetailLogs
    {
        [CmdletBinding()]
        param(
            [string]$message
        )

        if($EnableDetailedLogging)
        {
            Write-Verbose $message
        }
    }

    function Split-AdditionalArguments
    {
        # Split-AdditionalArguments-Placeholder
    }

    function Get-SecureAzCopyCommandPath
    {
        # Get-SecureAzCopyCommandPath-Placeholder
    }

    function Set-SecureAzCopySearchPath
    {
        param(
            [string]$LegacyPath,
            [string]$ManagedPath
        )

        function Get-UpdatedPath
        {
            param(
                [string]$Path
            )

            $entries = if ([string]::IsNullOrEmpty($Path)) { @() } else { @($Path -split ';') }
            $entries = @($entries | Where-Object {
                -not [string]::Equals($_, $LegacyPath, [System.StringComparison]::OrdinalIgnoreCase) -and
                ([string]::IsNullOrEmpty($ManagedPath) -or
                    -not [string]::Equals($_, $ManagedPath, [System.StringComparison]::OrdinalIgnoreCase))
            })
            if (-not [string]::IsNullOrEmpty($ManagedPath))
            {
                $entries = @($ManagedPath) + $entries
            }
            return $entries -join ';'
        }

        $machinePath = [Environment]::GetEnvironmentVariable("Path", [System.EnvironmentVariableTarget]::Machine)
        $updatedMachinePath = Get-UpdatedPath -Path $machinePath
        if (-not [string]::Equals($updatedMachinePath, $machinePath, [System.StringComparison]::Ordinal))
        {
            [Environment]::SetEnvironmentVariable("Path", $updatedMachinePath, [System.EnvironmentVariableTarget]::Machine)
        }

        $updatedProcessPath = Get-UpdatedPath -Path $env:Path
        if (-not [string]::Equals($updatedProcessPath, $env:Path, [System.StringComparison]::Ordinal))
        {
            $env:Path = $updatedProcessPath
        }
    }

    # Expand only environment references, once; their values are never evaluated as PowerShell.
    function Expand-EnvironmentReferences
    {
        param([string]$text)

        return [regex]::Replace($text,
            '(?i)\$(?:env:(?<n>[A-Za-z_][A-Za-z0-9_]*)|\{env:(?<n>[^}]+)\})',
            { param($m) [string][Environment]::GetEnvironmentVariable($m.Groups['n'].Value) })
    }

    try
    {
        $useDefaultArguments = ($additionalArguments -eq "")

        if($CleanTargetBeforeCopy)
        {
            if (Test-Path $targetPath -PathType Container)
            {
                Get-ChildItem -Path $targetPath -Recurse -Force | Remove-Item -Force -Recurse
                Write-DetailLogs "Destination location cleaned"
            }
            else
            {
                Write-DetailLogs "Folder at path $targetPath not found for cleanup."
            }
        }

        $azCopyExecutablePath = $null
        if ($useSecureAzCopy)
        {
            try
            {
                $legacyAzCopyFolderPath = Join-Path -Path $env:systemdrive -ChildPath "ADO_AzCopyV10"
                $azCopyFolderPath = Join-Path -Path $env:systemdrive -ChildPath "ADO_AzCopyV10_Secure"
                $azCopySelection = Get-SecureAzCopyCommandPath -CacheRoot $azCopyFolderPath `
                    -MinimumVersion ([version]"10.12.2") `
                    -DownloadUrl 'https://vstsagenttools.blob.core.windows.net/tools/azcopy/10.12/AzCopy.zip'
                $azCopyExecutablePath = $azCopySelection.Path
                $managedAzCopyFolderPath = if ($azCopySelection.Source -eq 'ManagedCache') {
                    Split-Path -Path $azCopyExecutablePath -Parent
                } else {
                    $null
                }
                Set-SecureAzCopySearchPath `
                    -LegacyPath (Join-Path -Path $legacyAzCopyFolderPath -ChildPath 'AzCopy') `
                    -ManagedPath $managedAzCopyFolderPath
            }
            catch
            {
                $exceptionMessage = $_.Exception.Message.ToString()
                throw "Failed while securing azcopy.exe from the URL with exception $exceptionMessage. Please download azcopy.exe 10.12.2 and place it in a restricted path."
            }
        }
        else
        {
            # Argument to check whether azcopy.exe needs to be downloaded on VM or it is already present on VM
            $shouldDownload = $false

            try
            {
                $azCopyVersionCommand = azcopy --version
                $azCopyVersion = $azCopyVersionCommand.split(' ')[2]
                if([version]$azCopyVersion -lt [version]"10.12.2")
                {
                    $shouldDownload = $true
                }
            }
            catch
            {
                $shouldDownload = $true
            }

            if($shouldDownload)
            {
                try
                {
                    $azCopyFolderName = "ADO_AzCopyV10"
                    $azCopyFolderPath = Join-Path -Path $env:systemdrive -ChildPath $azCopyFolderName

                    New-Item -ItemType Directory -Force -Path $azCopyFolderPath
                    $azCopyZipPath = Join-Path -Path $azCopyFolderPath -ChildPath "AzCopy.zip"

                    # Downloading AzCopy from URL and copying it in $azcopyZipPath
                    $webclient = New-Object System.Net.WebClient
                    $webclient.DownloadFile('https://vstsagenttools.blob.core.windows.net/tools/azcopy/10.12/AzCopy.zip',$azCopyZipPath)

                    #Unzipping the azcopy zip to $azcopyFolderPath
                    Expand-Archive $azCopyZipPath -DestinationPath $azCopyFolderPath -Force

                    $azCopyFolderEnvPath = Join-Path -Path $azCopyFolderPath -ChildPath "AzCopy"

                    #setting path at machine level so that when user again do copy on VM, there is no need to download the azcopy.exe again
                    [Environment]::SetEnvironmentVariable("Path", $azCopyFolderEnvPath + ';' + $env:Path, [System.EnvironmentVariableTarget]::Machine)

                    #setting $env:Path at user level to include azcopy.exe path as the above command used do set the path at machine level and not at user level
                    $env:Path = $azCopyFolderEnvPath + ';' + $env:Path
                }
                catch
                {
                    $exceptionMessage = $_.Exception.Message.ToString()
                    throw "Failed while downloading azcopy.exe from the URL with exception $exceptionMessage. Please download azcopy.exe 10.12.2 and set this extracted path in env:Path"
                }
            }
        }

        if($useDefaultArguments)
        {
            # Adding default optional arguments:
            # log-level: Defines the log verbosity for the log file. Default is INFO(all requests/responses)
            # recursive: Recursive copy

            Write-DetailLogs "Using default AzCopy arguments for dowloading to VM"
            $additionalArguments = "--recursive --log-level=INFO"
        }
        if (-not $containerSasToken.StartsWith("?"))
        {
            $containerSasToken = '?' + $containerSasToken
        }
        if ($useSourcePathHardening) {
            $sanitizedArguments = @(Split-AdditionalArguments -additionalArguments $additionalArguments)
            Write-DetailLogs "##[command] & azcopy copy `"$containerURL*****`" `"$targetPath`" $sanitizedArguments"
            if ($useSecureAzCopy) {
                & $azCopyExecutablePath copy "$containerURL/*$containerSasToken" "$targetPath" @sanitizedArguments
            } else {
                & azcopy copy "$containerURL/*$containerSasToken" "$targetPath" @sanitizedArguments
            }
        } elseif ($useSanitizerActivate) {
            # Splitting arguments on space, but not on space inside quotes
            $sanitizedArguments = [regex]::Split($additionalArguments, ' (?=(?:[^"]|"[^"]*")*$)')
            Write-DetailLogs "##[command] & azcopy copy `"$containerURL*****`" `"$targetPath`" $sanitizedArguments"
            if ($useSecureAzCopy) {
                & $azCopyExecutablePath copy "$containerURL/*$containerSasToken" "$targetPath" $sanitizedArguments
            } else {
                & azcopy copy "$containerURL/*$containerSasToken" "$targetPath" $sanitizedArguments
            }
        } elseif (-not $disableTargetPathHardening) {
            # Keep all input as data. Only documented environment references are expanded.
            $expandedTargetPath = Expand-EnvironmentReferences $targetPath
            [string[]]$argumentTokens = @(@(Split-AdditionalArguments -additionalArguments $additionalArguments) |
                ForEach-Object { Expand-EnvironmentReferences $_ })
            [string[]]$azCopyArguments = @('copy', "$containerURL/*$containerSasToken", $expandedTargetPath) + $argumentTokens
            Write-DetailLogs "##[command] & azcopy copy `"$containerURL*****`" `"$expandedTargetPath`" $argumentTokens"
            if ($useSecureAzCopy) {
                & $azCopyExecutablePath @azCopyArguments
            } else {
                & azcopy @azCopyArguments
            }
        } else {
            Write-DetailLogs "##[command] & azcopy copy `"$containerURL*****`" `"$targetPath`" $additionalArguments"
            if ($useSecureAzCopy) {
                $escapedAzCopyExecutablePath = [System.Management.Automation.Language.CodeGeneration]::EscapeSingleQuotedStringContent($azCopyExecutablePath)
                $azCopyCommand = "& '$escapedAzCopyExecutablePath' copy `"$containerURL/*$containerSasToken`" `"$targetPath`" $additionalArguments"
            } else {
                $azCopyCommand = "& azcopy copy `"$containerURL/*$containerSasToken`" `"$targetPath`" $additionalArguments"
            }
            Invoke-Expression $azCopyCommand
        }
    }
    catch
    {
        Write-Verbose "AzureFileCopyRemoteJob threw exception"
        throw
    }
}