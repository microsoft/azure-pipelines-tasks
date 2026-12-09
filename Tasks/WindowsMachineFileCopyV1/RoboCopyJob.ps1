$CopyJob = {
param (
    [string]$fqdn, 
    [string]$sourcePath,
    [string]$targetPath,
    [object]$credential,
    [string]$cleanTargetBeforeCopy,
    $additionalArguments,
    [string]$useSanitizerActivate,
    [bool]$enableWindowsMachineFileCopyArgumentsHardening,
    [string]$scriptRoot,
    [bool]$enableLegacyWindowsMachineFileCopyNetUseCommand = $false,
    [string]$outputEncodingWebName = ""
    )

    # The parallel-copy path runs this scriptblock through Start-Job in a separate
    # process, where the calling script's imports are not present. VstsTaskSdk is
    # (re-)imported further below, after the legacy modules, to avoid a Get-TaskVariable
    # name collision (see comment there). ExternalOutputSanitizer has no such collision,
    # so it is imported unconditionally right away.
    Import-Module "$scriptRoot\ps_modules\ExternalOutputSanitizer"

    # Protect-ExternalOutput's own [Console]::OutputEncoding auto-detection is only correct in
    # the process that will actually write the final, agent-monitored console bytes. A Start-Job
    # background process (parallel copy) is a separate, console-less process whose own default
    # encoding is unrelated to that; $outputEncodingWebName carries the correct value in from the
    # caller's process instead. Falls back to $null (the function's own auto-detect) if absent,
    # e.g. from callers/tests that do not pass it.
    $outputEncoding = $null
    if (-not [string]::IsNullOrEmpty($outputEncodingWebName))
    {
        try { $outputEncoding = [System.Text.Encoding]::GetEncoding($outputEncodingWebName) } catch { $outputEncoding = $null }
    }

    $sourcePath = $sourcePath.Trim().TrimEnd('\', '/')
    $targetPath = $targetPath.Trim().TrimEnd('\', '/')    

    $isFileCopy = Test-Path -Path $sourcePath -PathType Leaf
    $doCleanUp = $cleanTargetBeforeCopy -eq "true"

    $sourceDirectory = $sourcePath
    $filesToCopy = ""
    if($isFileCopy)
    {
        $sourceDirectory = Split-Path $sourcePath
        $filesToCopy = Split-Path $sourcePath -Leaf
    }

    if(Test-Path "$env:AGENT_HOMEDIRECTORY\Agent\Worker")
    {
        Get-ChildItem $env:AGENT_HOMEDIRECTORY\Agent\Worker\*.dll | % {
        [void][reflection.assembly]::LoadFrom( $_.FullName )
        Write-Verbose "Loading .NET assembly:`t$($_.name)" -Verbose
        }
    }
    else
    {
        if(Test-Path "$env:AGENT_HOMEDIRECTORY\externals\vstshost")
        {
            [void][reflection.assembly]::LoadFrom("$env:AGENT_HOMEDIRECTORY\externals\vstshost\Microsoft.TeamFoundation.DistributedTask.Task.LegacySDK.dll")
        }
    }
    
    import-module "Microsoft.TeamFoundation.DistributedTask.Task.Common"

    # Microsoft.TeamFoundation.DistributedTask.Task.Common also exports a cmdlet named
    # Get-TaskVariable, which shadows VstsTaskSdk's own Get-TaskVariable function of the same
    # name (used internally by Write-VstsTaskError/Write-VstsSetResult below). Re-import
    # VstsTaskSdk (-Force) after the legacy module so its functions win the name collision.
    if ($enableWindowsMachineFileCopyArgumentsHardening)
    {
        Import-Module "$scriptRoot\ps_modules\VstsTaskSdk" -Force -ArgumentList @{ NonInteractive = $true }
    }

    function ThrowError
    {
        param(
            [string]$errorMessage,
            [string]$fqdn
        )
        
        # $fqdn is a Deployment Group resource property, not this task's own validated input;
        # sanitize once here since every caller embeds it in the thrown (and ultimately
        # console-visible) message. $outputEncoding resolves via the enclosing scope (see top).
        $sanitizedFqdn = $fqdn | Protect-ExternalOutput -Source 'remote' -VsoCommandMode 'blockAndTelemetry' -Encoding $outputEncoding
        $failMessage = "Copying failed for resource : $sanitizedFqdn"
        throw "$failMessage`n$errorMessage"
    }
    
    function Validate-Null(
        [string]$value,
        [string]$variableName
        )
    {
        $value = $value.Trim()    
        if(-not $value)
        {
            ThrowError -errorMessage (Get-LocalizedString -Key "Parameter '{0}' cannot be null or empty." -ArgumentList $variableName)
        }
    }
    
    function Validate-Credential(
        [object]$credential)
    {
        if($credential)
        {
            Validate-Null $credential.UserName "Username"
            Validate-Null $credential.Password "Password"                        
        }
        else
        {
            ThrowError -errorMessage (Get-LocalizedString -Key "Parameter '{0}' cannot be null or empty." -ArgumentList "credential")
        }   
    }

    function Get-DownLevelLogonName(
        [string]$fqdn,
        [string]$userName
        )
    {
        if($userName  -like '.\*') {
            $userName = $userName.replace(".\","\")
            $userName = $fqdn+$userName
        }
        return $userName
    }

    function Replace-First(
        [string]$text,
        [string]$search, 
        [string]$replace
        )
    {
        $pos = $text.IndexOf($search);
        if ($pos -le 0)
        {
            return $text;
        }

        return $text.Substring(0, $pos) + $replace + $text.Substring($pos + $search.Length);
    }

    function Get-DestinationNetworkPath(
        [string]$targetPath,
        [string]$machineShare
    )
    {
        if(-not $machineShare)
        {
            return $targetPath
        }

        $targetSpecificPath = Replace-First $targetPath ":" '$'    
        return [io.path]::Combine($machineShare, $targetSpecificPath)    
    }    

    function Get-RoboCopyParameters(
        $additionalArguments,
        [switch]$fileCopy,
        [switch]$clean,
        [switch]$AsArray)
    {
        if ($AsArray.IsPresent)
        {
            $fixedFlags = @("/COPY:DAT")

            if(-not $fileCopy.IsPresent)
            {
                if($clean.IsPresent)
                {
                    $fixedFlags += "/MIR"
                }
                else
                {
                    $fixedFlags += "/E"
                }
            }

            $additionalArgumentArray = @($additionalArguments)
            if ($additionalArgumentArray.Count -eq 1 -and [string]::IsNullOrWhiteSpace($additionalArgumentArray[0]))
            {
                $additionalArgumentArray = @()
            }

            return $fixedFlags + $additionalArgumentArray
        }

        $robocopyParameters = "/COPY:DAT"

        if(-not $fileCopy.IsPresent)
        {
            if($clean.IsPresent)
            {
                $robocopyParameters += " /MIR"
            }
            else
            {
                $robocopyParameters += " /E"
            }
        }       
        
        if (-not [string]::IsNullOrWhiteSpace($additionalArguments))
        {
            $robocopyParameters += " $additionalArguments"
        }

        return $robocopyParameters.Trim()
    }

    function Get-MachineShare(
        [string]$fqdn,
        [string]$targetPath
        )
    {
        if([bool]([uri]$targetPath).IsUnc)
        {
            return $targetPath
        }
        if($fqdn)
        {
            return [IO.Path]::DirectorySeparatorChar + [IO.Path]::DirectorySeparatorChar + $fqdn
        }

        return ""
    }
    
    function Get-NetExeCommand
    {
        $netExePath = Join-Path -path (get-item env:\windir).value -ChildPath system32\net.exe
        if(Test-Path $netExePath)
        {
            Write-Verbose "Found the net exe path $netExePath. Net command will be $netExePath"
            return $netExePath
        }
        
        Write-Verbose "Unable to get the path for net.exe. Net command will be 'net'"
        return 'net'
    }

    function Get-Win32QuotedArgument(
        [string]$argument
        )
    {
        if ($argument.Length -gt 0 -and $argument -notmatch '[\s"]')
        {
            return $argument
        }

        $quoted = New-Object System.Text.StringBuilder
        [void]$quoted.Append('"')

        $charIndex = 0
        while ($charIndex -lt $argument.Length)
        {
            $backslashCount = 0
            while ($charIndex -lt $argument.Length -and $argument[$charIndex] -eq '\')
            {
                $backslashCount++
                $charIndex++
            }

            if ($charIndex -eq $argument.Length)
            {
                [void]$quoted.Append('\' * ($backslashCount * 2))
            }
            elseif ($argument[$charIndex] -eq '"')
            {
                [void]$quoted.Append('\' * ($backslashCount * 2 + 1))
                [void]$quoted.Append('"')
                $charIndex++
            }
            else
            {
                [void]$quoted.Append('\' * $backslashCount)
                [void]$quoted.Append($argument[$charIndex])
                $charIndex++
            }
        }

        [void]$quoted.Append('"')
        return $quoted.ToString()
    }

    function Invoke-NetExeCommand(
        [string]$netExeCommand,
        [string[]]$netExeArguments
        )
    {
        $startInfo = New-Object System.Diagnostics.ProcessStartInfo
        $startInfo.FileName = $netExeCommand
        $startInfo.Arguments = (($netExeArguments | ForEach-Object { Get-Win32QuotedArgument $_ }) -join ' ')
        $startInfo.RedirectStandardOutput = $true
        $startInfo.RedirectStandardError = $true
        $startInfo.UseShellExecute = $false

        $process = [System.Diagnostics.Process]::Start($startInfo)
        $output = $process.StandardOutput.ReadToEnd() + $process.StandardError.ReadToEnd()
        $process.WaitForExit()
        $global:LASTEXITCODE = $process.ExitCode

        return $output
    }
    
    $machineShare = Get-MachineShare -fqdn $fqdn -targetPath $targetPath    
    $destinationNetworkPath = Get-DestinationNetworkPath -targetPath $targetPath -machineShare $machineShare
    
    Validate-Credential $credential
    $userName = Get-DownLevelLogonName -fqdn $fqdn -userName $($credential.UserName)
    $password = $($credential.Password) 
    
    $netExeCommand = Get-NetExeCommand

    if($machineShare)
    {
        if ($enableLegacyWindowsMachineFileCopyNetUseCommand)
        {
            $command = "$netExeCommand use `"$machineShare`""
            if($userName)
            {
                $command += " /user:`"$userName`" `'$($password -replace "['`]", '$&$&')`'"
            }
            $command += " 2>&1"

            $dtl_mapOut = iex $command
        }
        else
        {
            $netUseArgs = @('use', $machineShare)
            if($userName)
            {
                $netUseArgs += @("/user:$userName", $password)
            }

            $dtl_mapOut = Invoke-NetExeCommand -netExeCommand $netExeCommand -netExeArguments $netUseArgs
        }

        if ($LASTEXITCODE -ne 0) 
        {
            # $machineShare embeds $fqdn (resource-property-derived, "remote"); $dtl_mapOut is
            # net.exe's own console output ("childProcess", same class as robocopy's). Sanitize
            # each at its own source before they reach the thrown (console-visible) message.
            $connectFailureMessage = (Get-LocalizedString -Key "Failed to connect to the path {0} with the user {1} for copying.`n" -ArgumentList $machineShare, $($credential.UserName)) | Protect-ExternalOutput -Source 'remote' -VsoCommandMode 'blockAndTelemetry' -Encoding $outputEncoding
            $sanitizedMapOut = "$dtl_mapOut" | Protect-ExternalOutput -Source 'childProcess' -VsoCommandMode 'blockAndTelemetry' -Encoding $outputEncoding
            $errorMessage = $connectFailureMessage + $sanitizedMapOut
            ThrowError -errorMessage $errorMessage -fqdn $fqdn
        }
    }

    try
    {
        if($isFileCopy -and $doCleanUp -and (Test-Path -path $destinationNetworkPath -pathtype container))
        {
            # Deliberately NOT capturing this one with 2>&1: on the legacy PowerShell3 host, an
            # uncaptured error record reaches the runspace's own error stream, which the host reads
            # directly (not by scanning console text) and uses to fail the task - the same way it
            # already does on master. Capturing it here would hide a real delete failure (and the
            # stale files it leaves behind) without any sanitization benefit, since this path was
            # never exposed to the agent's untrusted-stdout VSO-command scan in the first place.
            Get-ChildItem -Path $destinationNetworkPath -Recurse -force | Remove-Item -force -recurse;
            $output = Remove-Item -path $destinationNetworkPath -force -recurse 2>&1
            $err = $output | ?{$_.gettype().Name -eq "ErrorRecord"}
            if($err)
            {
                $sanitizedErr = "$err" | Protect-ExternalOutput -Source 'childProcess' -VsoCommandMode 'blockAndTelemetry' -Encoding $outputEncoding
                Write-Verbose -Verbose "Error occurred while deleting the destination folder: $sanitizedErr"
            }
        }

        if (-not $enableWindowsMachineFileCopyArgumentsHardening)
        {
            $robocopyParameters = Get-RoboCopyParameters -additionalArguments $additionalArguments -fileCopy:$isFileCopy -clean:$doCleanUp
        }
        
        if ($enableWindowsMachineFileCopyArgumentsHardening)
        {
            $robocopyExtraArguments = Get-RoboCopyParameters -additionalArguments $additionalArguments -fileCopy:$isFileCopy -clean:$doCleanUp -AsArray
            $robocopyArguments = @($sourceDirectory, $destinationNetworkPath, $filesToCopy) + $robocopyExtraArguments
            # Unconditional: production telemetry for this same filter on sibling RM tasks showed
            # zero real-customer matches over 90 days, so this ships directly as always-blocking
            # rather than behind a rollout flag.
            & robocopy @robocopyArguments | Protect-ExternalOutput -Source 'childProcess' -VsoCommandMode 'blockAndTelemetry' -Encoding $outputEncoding
        }
        elseif ($useSanitizerActivate -eq "true")
        {
            # Splitting arguments on space, but not on space inside quotes
            $sanitizedArguments = [regex]::Split($robocopyParameters, ' (?=(?:[^"]|"[^"]*")*$)')
            & robocopy "$sourceDirectory" "$destinationNetworkPath" "$filesToCopy" $sanitizedArguments | Protect-ExternalOutput -Source 'childProcess' -VsoCommandMode 'blockAndTelemetry' -Encoding $outputEncoding
        }
        else
        {
            $command = "robocopy `"`$sourceDirectory`" `"`$destinationNetworkPath`" `"`$filesToCopy`" $robocopyParameters"
            Invoke-Expression $command | Protect-ExternalOutput -Source 'childProcess' -VsoCommandMode 'blockAndTelemetry' -Encoding $outputEncoding
        }

        if ($LASTEXITCODE -ge 8)
        {
            $errorMessage = Get-LocalizedString -Key "Copying failed. Consult the robocopy logs for more details."            
            ThrowError -errorMessage $errorMessage -fqdn $fqdn            
        }
        else
        {            
            $message = (Get-LocalizedString -Key "Copying recursively from {0} to {1} on machine {2} succeeded" -ArgumentList $sourcePath, $targetPath, $fqdn) | Protect-ExternalOutput -Source 'remote' -VsoCommandMode 'blockAndTelemetry' -Encoding $outputEncoding
            Write-Output $message            
        }        
    }
    catch {
        Write-VstsTaskError -Message $_.Exception.Message
        Write-VstsSetResult -Result 'Failed' -Message "Error detected" -DoNotThrow
    }
    finally
    {
        if($machineShare)
        {            
            if ($enableLegacyWindowsMachineFileCopyNetUseCommand)
            {
                $dtl_deleteMap = iex "$netExeCommand use `"$machineShare`" /D /Y";
            }
            else
            {
                $dtl_deleteMap = Invoke-NetExeCommand -netExeCommand $netExeCommand -netExeArguments @('use', $machineShare, '/D', '/Y')
            }
        }
    }
}
