<#
.SYNOPSIS
Provides the feature-read and secure AzCopy provisioning boundary for AzureFileCopy VM copies.

.DESCRIPTION
The helper keeps feature-off behavior inert, validates existing AzCopy executables before
running them, and provisions version-isolated task-owned caches with an
Administrators/SYSTEM-only ACL under a machine-global lock.

.NOTES
This exists because the legacy cache inherits writable root-drive permissions and is
referenced from the machine PATH, allowing an untrusted executable to be selected.
Version isolation and locking prevent concurrent V4/V5/V6 provisioning from purging
another major's executable.
#>

function Get-SecureAzCopyCommandPath
{
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)]
        [string]$CacheRoot,

        [Parameter(Mandatory = $true)]
        [version]$MinimumVersion,

        [Parameter(Mandatory = $true)]
        [string]$DownloadUrl,

        [ValidateRange(1, 3600000)]
        [int]$LockWaitMilliseconds = 600000
    )

    function New-SecureAzCopyDirectorySecurity
    {
        $security = New-Object System.Security.AccessControl.DirectorySecurity
        $security.SetAccessRuleProtection($true, $false)

        $administratorsSid = New-Object System.Security.Principal.SecurityIdentifier('S-1-5-32-544')
        $systemSid = New-Object System.Security.Principal.SecurityIdentifier('S-1-5-18')
        $currentSid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
        $security.SetOwner($currentSid)

        $rights = [System.Security.AccessControl.FileSystemRights]::FullControl
        $inheritance = [System.Security.AccessControl.InheritanceFlags]::ContainerInherit -bor `
            [System.Security.AccessControl.InheritanceFlags]::ObjectInherit
        $propagation = [System.Security.AccessControl.PropagationFlags]::None
        $allow = [System.Security.AccessControl.AccessControlType]::Allow

        $administratorRule = New-Object System.Security.AccessControl.FileSystemAccessRule(
            $administratorsSid, $rights, $inheritance, $propagation, $allow)
        $systemRule = New-Object System.Security.AccessControl.FileSystemAccessRule(
            $systemSid, $rights, $inheritance, $propagation, $allow)
        $currentIdentityRule = New-Object System.Security.AccessControl.FileSystemAccessRule(
            $currentSid, $rights, $inheritance, $propagation, $allow)

        $security.AddAccessRule($administratorRule)
        $security.AddAccessRule($systemRule)
        $security.AddAccessRule($currentIdentityRule)
        return $security
    }

    function Get-FileSystemSecurity
    {
        param(
            [Parameter(Mandatory = $true)]
            [string]$Path
        )

        $item = Get-Item -LiteralPath $Path -Force
        $extensionType = [AppDomain]::CurrentDomain.GetAssemblies() |
            ForEach-Object { $_.GetType('System.IO.FileSystemAclExtensions', $false, $false) } |
            Where-Object { $_ } |
            Select-Object -First 1
        if ($extensionType)
        {
            $getMethod = $extensionType.GetMethods() |
                Where-Object {
                    $_.Name -eq 'GetAccessControl' -and
                    $_.GetParameters().Count -eq 1 -and
                    $_.GetParameters()[0].ParameterType -eq $item.GetType()
                } |
                Select-Object -First 1
            if ($getMethod)
            {
                return $getMethod.Invoke($null, @($item))
            }
        }

        $getMethod = $item.GetType().GetMethods() |
            Where-Object {
                $_.Name -eq 'GetAccessControl' -and
                $_.GetParameters().Count -eq 0
            } |
            Select-Object -First 1
        if ($getMethod)
        {
            return $getMethod.Invoke($item, @())
        }

        $staticType = if ($item.PSIsContainer) { [System.IO.Directory] } else { [System.IO.File] }
        $getMethod = $staticType.GetMethods() |
            Where-Object {
                $_.Name -eq 'GetAccessControl' -and
                $_.GetParameters().Count -eq 1 -and
                $_.GetParameters()[0].ParameterType -eq [string]
            } |
            Select-Object -First 1
        if ($getMethod)
        {
            return $getMethod.Invoke($null, @($Path))
        }

        throw "Unable to read the filesystem ACL for '$Path'."
    }

    function Set-DirectorySecurity
    {
        param(
            [Parameter(Mandatory = $true)]
            [string]$Path,

            [Parameter(Mandatory = $true)]
            [System.Security.AccessControl.DirectorySecurity]$Security
        )

        $extensionType = [AppDomain]::CurrentDomain.GetAssemblies() |
            ForEach-Object { $_.GetType('System.IO.FileSystemAclExtensions', $false, $false) } |
            Where-Object { $_ } |
            Select-Object -First 1
        if ($extensionType)
        {
            $setMethod = $extensionType.GetMethods() |
                Where-Object {
                    $_.Name -eq 'SetAccessControl' -and
                    $_.GetParameters().Count -eq 2 -and
                    $_.GetParameters()[0].ParameterType -eq [System.IO.DirectoryInfo]
                } |
                Select-Object -First 1
            if ($setMethod)
            {
                $directoryInfo = [System.IO.DirectoryInfo](Get-Item -LiteralPath $Path -Force)
                $nativeSecurity = $Security
                if ($Security.PSObject.BaseObject -is [System.Security.AccessControl.DirectorySecurity])
                {
                    $nativeSecurity = $Security.PSObject.BaseObject
                }
                $null = $setMethod.Invoke($null, @($directoryInfo, $nativeSecurity))
                return
            }
        }

        $directoryInfo = Get-Item -LiteralPath $Path -Force
        $setMethod = $directoryInfo.GetType().GetMethods() |
            Where-Object {
                $_.Name -eq 'SetAccessControl' -and
                $_.GetParameters().Count -eq 1
            } |
            Select-Object -First 1
        if ($setMethod)
        {
            $nativeSecurity = $Security
            if ($Security.PSObject.BaseObject -is [System.Security.AccessControl.DirectorySecurity])
            {
                $nativeSecurity = $Security.PSObject.BaseObject
            }
            $null = $setMethod.Invoke($directoryInfo, @($nativeSecurity))
            return
        }

        $setMethod = [System.IO.Directory].GetMethods() |
            Where-Object {
                $_.Name -eq 'SetAccessControl' -and
                $_.GetParameters().Count -eq 2 -and
                $_.GetParameters()[0].ParameterType -eq [string] -and
                $_.GetParameters()[1].ParameterType -eq [System.Security.AccessControl.DirectorySecurity]
            } |
            Select-Object -First 1
        if ($setMethod)
        {
            $nativeSecurity = $Security
            if ($Security.PSObject.BaseObject -is [System.Security.AccessControl.DirectorySecurity])
            {
                $nativeSecurity = $Security.PSObject.BaseObject
            }
            $null = $setMethod.Invoke($null, @($Path, $nativeSecurity))
            return
        }

        throw "Unable to set the filesystem ACL for '$Path'."
    }

    function Test-SecureAzCopyPath
    {
        param(
            [Parameter(Mandatory = $true)]
            [string]$Path,

            [switch]$AllowCreateEntries
        )

        try
        {
            if (-not (Test-Path -LiteralPath $Path))
            {
                return $false
            }

            $item = Get-Item -LiteralPath $Path -Force
            if (($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0)
            {
                return $false
            }

            $acl = Get-FileSystemSecurity -Path $Path
            $securityIdentifierType = [System.Security.Principal.SecurityIdentifier]
            $ownerSid = $acl.GetOwner($securityIdentifierType).Value
            $trustedSids = @(
                'S-1-5-18',
                'S-1-5-32-544',
                'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464'
            )
            $currentIdentity = [System.Security.Principal.WindowsIdentity]::GetCurrent()
            $trustedSids += $currentIdentity.User.Value

            if ($trustedSids -notcontains $ownerSid)
            {
                return $false
            }

            $unsafeRights = [System.Security.AccessControl.FileSystemRights]::Delete -bor `
                [System.Security.AccessControl.FileSystemRights]::DeleteSubdirectoriesAndFiles -bor `
                [System.Security.AccessControl.FileSystemRights]::ChangePermissions -bor `
                [System.Security.AccessControl.FileSystemRights]::TakeOwnership
            if (-not $AllowCreateEntries)
            {
                $unsafeRights = $unsafeRights -bor [System.Security.AccessControl.FileSystemRights]::Write
            }

            foreach ($rule in $acl.GetAccessRules($true, $true, $securityIdentifierType))
            {
                if ($rule.AccessControlType -ne [System.Security.AccessControl.AccessControlType]::Allow)
                {
                    continue
                }

                if (($rule.PropagationFlags -band [System.Security.AccessControl.PropagationFlags]::InheritOnly) -ne 0)
                {
                    continue
                }

                if ($trustedSids -contains $rule.IdentityReference.Value)
                {
                    continue
                }

                if (([long]$rule.FileSystemRights -band [long]$unsafeRights) -ne 0)
                {
                    return $false
                }
            }

            return $true
        }
        catch
        {
            return $false
        }
    }

    function Test-SecureAzCopyExecutable
    {
        param(
            [Parameter(Mandatory = $true)]
            [string]$Path
        )

        if (-not (Test-SecureAzCopyPath -Path $Path))
        {
            return $false
        }

        $directory = Split-Path -Path $Path -Parent
        $isImmediateParent = $true
        while (-not [string]::IsNullOrWhiteSpace($directory))
        {
            if (-not (Test-SecureAzCopyPath -Path $directory -AllowCreateEntries:(-not $isImmediateParent)))
            {
                return $false
            }

            $parent = Split-Path -Path $directory -Parent
            if ([string]::IsNullOrWhiteSpace($parent) -or
                [string]::Equals($parent, $directory, [System.StringComparison]::OrdinalIgnoreCase))
            {
                break
            }

            $directory = $parent
            $isImmediateParent = $false
        }

        return $true
    }

    function Get-AzCopyVersionAtPath
    {
        param(
            [Parameter(Mandatory = $true)]
            [string]$Path
        )

        try
        {
            $versionText = (& $Path --version 2>$null | Out-String).Trim()
            $match = [regex]::Match($versionText, '\b\d+\.\d+(?:\.\d+){0,2}\b')
            if (-not $match.Success)
            {
                return $null
            }

            return [version]$match.Value
        }
        catch
        {
            return $null
        }
    }

    function Remove-AzCopyCacheContents
    {
        param(
            [Parameter(Mandatory = $true)]
            [string]$Path
        )

        foreach ($entry in @(Get-ChildItem -LiteralPath $Path -Force -ErrorAction Stop))
        {
            if (($entry.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0)
            {
                if ($entry.PSIsContainer)
                {
                    [System.IO.Directory]::Delete($entry.FullName, $false)
                }
                else
                {
                    [System.IO.File]::Delete($entry.FullName)
                }
            }
            else
            {
                Remove-Item -LiteralPath $entry.FullName -Force -Recurse -ErrorAction Stop
            }
        }
    }

    function Set-SecureAzCopyCacheAcl
    {
        param(
            [Parameter(Mandatory = $true)]
            [string]$Path,

            [Parameter(Mandatory = $true)]
            [System.Security.AccessControl.DirectorySecurity]$Security
        )

        if (-not (Test-Path -LiteralPath $Path))
        {
            $createWithSecurity = [System.IO.Directory].GetMethods() |
                Where-Object {
                    $_.Name -eq 'CreateDirectory' -and
                    $_.GetParameters().Count -eq 2 -and
                    $_.GetParameters()[1].ParameterType -eq [System.Security.AccessControl.DirectorySecurity]
                } |
                Select-Object -First 1

            if ($createWithSecurity)
            {
                $null = $createWithSecurity.Invoke($null, @($Path, $Security))
            }
            else
            {
                $null = [System.IO.Directory]::CreateDirectory($Path)
                Set-DirectorySecurity -Path $Path -Security $Security
            }
        }
        else
        {
            $rootItem = Get-Item -LiteralPath $Path -Force
            if (($rootItem.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0 -or
                -not $rootItem.PSIsContainer)
            {
                if ($rootItem.PSIsContainer)
                {
                    [System.IO.Directory]::Delete($Path, $false)
                }
                else
                {
                    [System.IO.File]::Delete($Path)
                }
                $createWithSecurity = [System.IO.Directory].GetMethods() |
                    Where-Object {
                        $_.Name -eq 'CreateDirectory' -and
                        $_.GetParameters().Count -eq 2 -and
                        $_.GetParameters()[1].ParameterType -eq [System.Security.AccessControl.DirectorySecurity]
                    } |
                    Select-Object -First 1

                if ($createWithSecurity)
                {
                    $null = $createWithSecurity.Invoke($null, @($Path, $Security))
                }
                else
                {
                    $null = [System.IO.Directory]::CreateDirectory($Path)
                    Set-DirectorySecurity -Path $Path -Security $Security
                }
            }
            else
            {
                $existingSecurity = Get-FileSystemSecurity -Path $Path
                $securityIdentifierType = [System.Security.Principal.SecurityIdentifier]
                $existingOwner = $existingSecurity.GetOwner($securityIdentifierType).Value
                $currentSid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
                $trustedOwners = @(
                    'S-1-5-18',
                    'S-1-5-32-544',
                    'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464',
                    $currentSid
                )

                if ($trustedOwners -notcontains $existingOwner)
                {
                    $existingSecurity.SetOwner($Security.GetOwner($securityIdentifierType))
                }

                $existingSecurity.SetAccessRuleProtection($true, $false)
                foreach ($rule in @($existingSecurity.GetAccessRules($true, $true, $securityIdentifierType)))
                {
                    $existingSecurity.RemoveAccessRuleAll($rule)
                }
                foreach ($rule in @($Security.GetAccessRules($true, $false, $securityIdentifierType)))
                {
                    $existingSecurity.AddAccessRule($rule)
                }
                Set-DirectorySecurity -Path $Path -Security $existingSecurity
            }
        }

        if (-not (Test-SecureAzCopyPath -Path $Path))
        {
            throw "Failed to establish a restricted ACL on '$Path'."
        }
    }

    $lockName = 'Global\AzurePipelines_AzCopyV10_Cache'
    $cacheMutex = New-Object -TypeName System.Threading.Mutex -ArgumentList @($false, $lockName)
    $lockTaken = $false
    try
    {
        try
        {
            $lockTaken = $cacheMutex.WaitOne($LockWaitMilliseconds)
        }
        catch [System.Threading.AbandonedMutexException]
        {
            $lockTaken = $true
        }

        if (-not $lockTaken)
        {
            throw "Timed out waiting for the secure AzCopy cache lock '$lockName'."
        }

        $cacheSecurity = New-SecureAzCopyDirectorySecurity
        $managedVersionRoot = Join-Path -Path $CacheRoot -ChildPath $MinimumVersion.ToString()
        $managedAzCopyDirectory = Join-Path -Path $managedVersionRoot -ChildPath 'AzCopy'
        $managedAzCopyPath = Join-Path -Path $managedAzCopyDirectory -ChildPath 'azcopy.exe'
        $managedZipPath = Join-Path -Path $managedVersionRoot -ChildPath 'AzCopy.zip'

        if ((Test-Path -LiteralPath $CacheRoot) -and
            -not (Test-SecureAzCopyPath -Path $CacheRoot))
        {
            Set-SecureAzCopyCacheAcl -Path $CacheRoot -Security $cacheSecurity
            Remove-AzCopyCacheContents -Path $CacheRoot
        }

        if ((Test-Path -LiteralPath $managedVersionRoot) -and
            -not (Test-SecureAzCopyPath -Path $managedVersionRoot))
        {
            Set-SecureAzCopyCacheAcl -Path $managedVersionRoot -Security $cacheSecurity
            Remove-AzCopyCacheContents -Path $managedVersionRoot
        }

        if ((Test-Path -LiteralPath $managedAzCopyPath -PathType Leaf) -and
            -not (Test-SecureAzCopyExecutable -Path $managedAzCopyPath))
        {
            Set-SecureAzCopyCacheAcl -Path $managedVersionRoot -Security $cacheSecurity
            Remove-AzCopyCacheContents -Path $managedVersionRoot
        }

        $managedVersion = $null
        if ((Test-Path -LiteralPath $managedAzCopyPath -PathType Leaf) -and
            (Test-SecureAzCopyExecutable -Path $managedAzCopyPath))
        {
            $managedVersion = Get-AzCopyVersionAtPath -Path $managedAzCopyPath
            if ($managedVersion -and $managedVersion -ge $MinimumVersion)
            {
                return [pscustomobject]@{
                    Path = $managedAzCopyPath
                    Source = 'ManagedCache'
                }
            }
        }

        $managedFullPath = $null
        if (Test-Path -LiteralPath $managedAzCopyPath -PathType Leaf)
        {
            $managedFullPath = [System.IO.Path]::GetFullPath($managedAzCopyPath)
        }

        foreach ($command in @(Get-Command -Name azcopy -CommandType Application -All -ErrorAction SilentlyContinue))
        {
            $candidatePath = $command.Path
            if ([string]::IsNullOrWhiteSpace($candidatePath) -or
                -not (Test-Path -LiteralPath $candidatePath -PathType Leaf))
            {
                continue
            }

            $candidateFullPath = [System.IO.Path]::GetFullPath($candidatePath)
            if ($managedFullPath -and
                [string]::Equals($candidateFullPath, $managedFullPath, [System.StringComparison]::OrdinalIgnoreCase))
            {
                continue
            }

            if (-not (Test-SecureAzCopyExecutable -Path $candidateFullPath))
            {
                continue
            }

            $candidateVersion = Get-AzCopyVersionAtPath -Path $candidateFullPath
            if ($candidateVersion -and $candidateVersion -ge $MinimumVersion)
            {
                return [pscustomobject]@{
                    Path = $candidateFullPath
                    Source = 'TrustedPath'
                }
            }
        }

        Set-SecureAzCopyCacheAcl -Path $CacheRoot -Security $cacheSecurity
        Set-SecureAzCopyCacheAcl -Path $managedVersionRoot -Security $cacheSecurity
        Remove-AzCopyCacheContents -Path $managedVersionRoot

        $webClient = New-Object System.Net.WebClient
        try
        {
            $webClient.DownloadFile($DownloadUrl, $managedZipPath)
        }
        finally
        {
            $webClient.Dispose()
        }

        if (-not ('System.IO.Compression.ZipFile' -as [type]))
        {
            Add-Type -AssemblyName System.IO.Compression.FileSystem -ErrorAction Stop
        }
        [System.IO.Compression.ZipFile]::ExtractToDirectory($managedZipPath, $managedVersionRoot)

        if (-not (Test-SecureAzCopyExecutable -Path $managedAzCopyPath))
        {
            throw "The downloaded AzCopy executable is not protected by a restricted ACL."
        }

        $downloadedVersion = Get-AzCopyVersionAtPath -Path $managedAzCopyPath
        if (-not $downloadedVersion -or $downloadedVersion -lt $MinimumVersion)
        {
            throw "The downloaded AzCopy version '$downloadedVersion' is older than the required version '$MinimumVersion'."
        }

        return [pscustomobject]@{
            Path = $managedAzCopyPath
            Source = 'ManagedCache'
        }
    }
    finally
    {
        if ($lockTaken)
        {
            $cacheMutex.ReleaseMutex()
        }
        $cacheMutex.Dispose()
    }
}

function Publish-SecureAzCopyTelemetry
{
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)]
        [string]$TaskRoot,

        [Parameter(Mandatory = $true)]
        [ValidateSet('Succeeded', 'Failed')]
        [string]$Outcome,

        [bool]$InspectionComplete = $false
    )

    try
    {
        $taskMetadata = Get-Content -LiteralPath (Join-Path -Path $TaskRoot -ChildPath 'task.json') -Raw -ErrorAction Stop |
            ConvertFrom-Json
        $event = @{
            taskName = [string]$taskMetadata.name
            taskMajor = [int]$taskMetadata.version.Major
            taskMinor = [int]$taskMetadata.version.Minor
            taskPatch = [int]$taskMetadata.version.Patch
            hostType = [string]$env:SYSTEM_HOSTTYPE
            jobId = [string]$env:SYSTEM_JOBID
            taskInstanceId = [string]$env:SYSTEM_TASKINSTANCEID
            implementation = 'SecureAzCopyProvisioning'
            flagState = 'On'
            outcome = $Outcome
            inspectionComplete = $InspectionComplete
        }

        $eventJson = $event | ConvertTo-Json -Compress
        Write-Host "##vso[telemetry.publish area=TaskEndpointId;feature=AzureFileCopySecureAzCopy]$eventJson"
    }
    catch
    {
        Write-Verbose 'Unable to publish Secure AzCopy telemetry; the task outcome is unchanged.'
    }
}
