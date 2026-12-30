[CmdletBinding()]
param()

. $PSScriptRoot\..\..\..\Tests\lib\Initialize-Test.ps1
. $PSScriptRoot\..\..\Common\Sanitizer\ArgumentsSanitizer.ps1
. $PSScriptRoot\..\..\Common\ExternalOutputSanitizer\ExternalOutputSanitizer.ps1
. $PSScriptRoot\..\..\Common\AzureFileCopyRemoteJob\SecureAzCopy.ps1
. $PSScriptRoot\..\Utility.ps1
. $PSScriptRoot\..\AzureFileCopyRemoteJob.ps1
. $PSScriptRoot\MockHelper.ps1

function New-TestAzCopyExecutable
{
    param(
        [string]$OutputPath,
        [string]$SourcePath,
        [string]$Version = '10.25.1',
        [switch]$RecordAnyInvocation
    )

    $className = 'FakeAzCopy' + [guid]::NewGuid().ToString('N')
    $markerStatement = ''
    if ($RecordAnyInvocation)
    {
        $markerStatement = 'var marker = Environment.GetEnvironmentVariable("AFC_SECURE_TEST_ANY_MARKER"); if (!string.IsNullOrEmpty(marker)) File.WriteAllText(marker, "executed");'
    }

    $source = @(
        'using System;',
        'using System.IO;',
        "public static class $className",
        '{',
        '    public static int Main(string[] args)',
        '    {',
        $markerStatement,
        '        if (args.Length > 0 && args[0] == "--version")',
        '        {',
        "            Console.WriteLine(`"azcopy version $Version`");",
        '        }',
        '        else',
        '        {',
        '            var capture = Environment.GetEnvironmentVariable("AFC_SECURE_TEST_CAPTURE");',
        '            if (!string.IsNullOrEmpty(capture))',
        '            {',
        '                File.WriteAllText(capture, string.Join(Environment.NewLine, args));',
        '            }',
        '        }',
        '        return 0;',
        '    }',
        '}'
    ) -join [Environment]::NewLine
    $source | Set-Content -LiteralPath $SourcePath -Encoding ASCII

    $cscCandidates = @(
        (Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'),
        (Join-Path $env:SystemRoot 'Microsoft.NET\Framework\v4.0.30319\csc.exe')
    )
    $cscPath = $cscCandidates | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
    if (-not $cscPath)
    {
        throw 'The .NET Framework C# compiler is required for the AzCopy executable fixture.'
    }

    & $cscPath /nologo /target:exe /out:$OutputPath $SourcePath
    if ($LASTEXITCODE -ne 0)
    {
        throw "Failed to compile the AzCopy fixture with exit code $LASTEXITCODE."
    }
}

function Get-TestDirectorySecurity
{
    param(
        [Parameter(Mandatory = $true)]
        [string]$Path
    )

    $directoryInfo = New-Object System.IO.DirectoryInfo($Path)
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
                $_.GetParameters()[0].ParameterType -eq [System.IO.DirectoryInfo]
            } |
            Select-Object -First 1
        if ($getMethod)
        {
            return $getMethod.Invoke($null, @($directoryInfo))
        }
    }

    $getMethod = $directoryInfo.GetType().GetMethods() |
        Where-Object {
            $_.Name -eq 'GetAccessControl' -and
            $_.GetParameters().Count -eq 0
        } |
        Select-Object -First 1
    if ($getMethod)
    {
        return $getMethod.Invoke($directoryInfo, @())
    }

    throw "Unable to read the test directory ACL for '$Path'."
}

$tempRoot = Join-Path $env:TEMP ('afc-secure-l0-' + [guid]::NewGuid().ToString('N'))
$savedPath = $env:Path
$savedSystemDrive = $env:SystemDrive
$savedCapture = [Environment]::GetEnvironmentVariable('AFC_SECURE_TEST_CAPTURE')
$savedMarker = [Environment]::GetEnvironmentVariable('AFC_SECURE_TEST_ANY_MARKER')
$savedHostType = [Environment]::GetEnvironmentVariable('SYSTEM_HOSTTYPE')
$savedJobId = [Environment]::GetEnvironmentVariable('SYSTEM_JOBID')
$savedTaskInstanceId = [Environment]::GetEnvironmentVariable('SYSTEM_TASKINSTANCEID')
$junctionPath = $null

try
{
    if (-not ('System.IO.Compression.ZipFile' -as [type]))
    {
        Add-Type -AssemblyName System.IO.Compression.FileSystem -ErrorAction Stop
    }

    Register-Mock Get-VstsPipelineFeature {
        if ($FeatureName -eq 'AzureFileCopyV6.DisableTargetPathHardening')
        {
            return $global:targetPathRollback
        }
        if ($FeatureName -eq 'AzureFileCopyV6.EnableSecureAzCopyProvisioning')
        {
            if ($global:secureFeatureThrows)
            {
                throw 'synthetic feature-read failure'
            }
            return $global:secureFeatureValue
        }
        return $false
    }
    Register-Mock Copy-FilesSequentiallyToAzureVMs { $global:capturedRemoteArgs = $args }
    Register-Mock Copy-FilesParallellyToAzureVMs { $global:capturedRemoteArgs = $args }
    Register-Mock Import-Module { $global:secureModuleImports += 1 }

    foreach ($featureValue in @($null, $false, $true))
    {
        $global:secureFeatureValue = $featureValue
        $global:secureFeatureThrows = $false
        $global:secureModuleImports = 0
        $enabled = Initialize-AzureFileCopySecureAzCopy -TaskRoot (Join-Path $PSScriptRoot '..') `
            -FeatureName 'AzureFileCopyV6.EnableSecureAzCopyProvisioning'
        Assert-AreEqual ([bool]($featureValue -eq $true)) `
            $enabled `
            'Undefined, false and true must map to the exact feature state.'
        Assert-AreEqual ([int]($featureValue -eq $true)) $global:secureModuleImports `
            'The secure module must be imported only when the entry-point flag is enabled.'
    }
    $global:secureFeatureThrows = $true
    $global:secureModuleImports = 0
    Assert-AreEqual $false `
        (Initialize-AzureFileCopySecureAzCopy -TaskRoot (Join-Path $PSScriptRoot '..') `
            -FeatureName 'AzureFileCopyV6.EnableSecureAzCopyProvisioning') `
        'A feature-read failure must remain fail-safe and disabled.'
    Assert-AreEqual 0 $global:secureModuleImports 'A failed feature read must not import the secure module.'
    $global:secureFeatureThrows = $false
    $entryPoint = Get-Content -LiteralPath (Join-Path $PSScriptRoot '..\AzureFileCopy.ps1') -Raw
    Assert-AreEqual $true $entryPoint.Contains("'AzureFileCopyV6.EnableSecureAzCopyProvisioning'") 'Entry point must use the V6 feature name.'

    $stagingRoot = Join-Path $tempRoot 'trusted-package'
    $stagingAzCopy = Join-Path $stagingRoot 'AzCopy'
    $packageZip = Join-Path $tempRoot 'AzCopy.zip'
    New-Item -ItemType Directory -Force -Path $stagingAzCopy | Out-Null
    New-TestAzCopyExecutable -OutputPath (Join-Path $stagingAzCopy 'azcopy.exe') `
        -SourcePath (Join-Path $tempRoot 'trusted.cs')
    [System.IO.Compression.ZipFile]::CreateFromDirectory($stagingRoot, $packageZip)
    $packageUri = (New-Object System.Uri($packageZip)).AbsoluteUri

    $trustedCacheRoot = Join-Path $tempRoot 'trusted-cache'
    $trustedSelection = Get-SecureAzCopyCommandPath -CacheRoot $trustedCacheRoot `
        -MinimumVersion ([version]'10.25.1') -DownloadUrl $packageUri
    Assert-AreEqual 'ManagedCache' $trustedSelection.Source 'A missing cache must be provisioned from the existing download source.'

    $cachedSelection = Get-SecureAzCopyCommandPath -CacheRoot $trustedCacheRoot `
        -MinimumVersion ([version]'10.25.1') -DownloadUrl 'file:///C:/missing-azcopy.zip'
    Assert-AreEqual $trustedSelection.Path $cachedSelection.Path 'A restricted valid cache must be reusable without download.'

    $mixedCacheRoot = Join-Path $tempRoot 'mixed-version-cache'
    $originalPath = $env:Path
    $env:Path = ''
    try
    {
        $v4Selection = Get-SecureAzCopyCommandPath -CacheRoot $mixedCacheRoot `
            -MinimumVersion ([version]'10.8.0') -DownloadUrl $packageUri
        $v6Selection = Get-SecureAzCopyCommandPath -CacheRoot $mixedCacheRoot `
            -MinimumVersion ([version]'10.25.1') -DownloadUrl $packageUri
    }
    finally
    {
        $env:Path = $originalPath
    }
    Assert-AreNotEqual $v4Selection.Path $v6Selection.Path 'Mixed task majors must use different managed cache paths.'
    Assert-AreEqual $true (Test-Path -LiteralPath $v4Selection.Path -PathType Leaf) `
        'Provisioning V6 must not purge an already provisioned V4 executable.'
    Assert-AreEqual $true $v4Selection.Path.Contains('\10.8.0\') 'V4 cache entries must be version-isolated.'
    Assert-AreEqual $true $v6Selection.Path.Contains('\10.25.1\') 'V6 cache entries must be version-isolated.'

    $cacheMutex = New-Object -TypeName System.Threading.Mutex `
        -ArgumentList @($false, 'Global\AzurePipelines_AzCopyV10_Cache')
    $cacheMutexTaken = $false
    $lockJob = $null
    try
    {
        $cacheMutexTaken = $cacheMutex.WaitOne(1000)
        Assert-AreEqual $true $cacheMutexTaken 'The lock-contention test must acquire the cache mutex.'
        $lockJob = Start-Job -ScriptBlock {
            param($HelperPath, $CacheRoot, $DownloadUrl)
            . $HelperPath
            Get-SecureAzCopyCommandPath -CacheRoot $CacheRoot `
                -MinimumVersion ([version]'10.25.1') `
                -DownloadUrl $DownloadUrl `
                -LockWaitMilliseconds 100
        } -ArgumentList (Join-Path $PSScriptRoot '..\..\Common\AzureFileCopyRemoteJob\SecureAzCopy.ps1'), `
            (Join-Path $tempRoot 'lock-timeout-cache'), $packageUri
        $null = Wait-Job -Job $lockJob -Timeout 10
        $lockReason = $lockJob.ChildJobs[0].JobStateInfo.Reason
        Assert-AreEqual ([System.Management.Automation.JobState]::Failed) $lockJob.State `
            'A concurrent provisioner must fail explicitly when the cache lock cannot be acquired.'
        Assert-AreEqual $true $lockReason.Message.Contains('Timed out waiting for the secure AzCopy cache lock') `
            'The cache lock timeout must be observable.'
    }
    finally
    {
        if ($lockJob)
        {
            Remove-Job -Job $lockJob -Force -ErrorAction SilentlyContinue
        }
        if ($cacheMutexTaken)
        {
            $cacheMutex.ReleaseMutex()
        }
        $cacheMutex.Dispose()
    }

    & icacls.exe $trustedCacheRoot /grant '*S-1-5-11:(OI)(CI)M' | Out-Null
    Assert-AreEqual 0 $LASTEXITCODE 'The test must be able to create a writable cache ACL.'
    $repairedSelection = Get-SecureAzCopyCommandPath -CacheRoot $trustedCacheRoot `
        -MinimumVersion ([version]'10.25.1') -DownloadUrl $packageUri
    Assert-AreEqual $trustedSelection.Path $repairedSelection.Path 'An unsafe existing cache must be repaired in place.'
    $unsafeRules = (Get-TestDirectorySecurity $trustedCacheRoot).Access | Where-Object {
        $_.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value -eq 'S-1-5-11' -and
        $_.AccessControlType -eq [System.Security.AccessControl.AccessControlType]::Allow
    }
    Assert-AreEqual 0 @($unsafeRules).Count 'Authenticated Users must not retain write access after repair.'

    $junctionPackageRoot = Join-Path $tempRoot 'junction-package'
    $junctionPackageAzCopy = Join-Path $junctionPackageRoot 'AzCopy'
    $junctionPackageZip = Join-Path $tempRoot 'junction-AzCopy.zip'
    New-Item -ItemType Directory -Force -Path $junctionPackageAzCopy | Out-Null
    New-TestAzCopyExecutable -OutputPath (Join-Path $junctionPackageAzCopy 'azcopy.exe') `
        -SourcePath (Join-Path $tempRoot 'junction.cs') -Version '99.0.0' -RecordAnyInvocation
    [System.IO.Compression.ZipFile]::CreateFromDirectory($junctionPackageRoot, $junctionPackageZip)
    $junctionSelection = Get-SecureAzCopyCommandPath -CacheRoot (Join-Path $tempRoot 'junction-cache') `
        -MinimumVersion ([version]'10.25.1') `
        -DownloadUrl (New-Object System.Uri($junctionPackageZip)).AbsoluteUri
    $junctionPath = Join-Path $tempRoot 'azcopy-junction'
    New-Item -ItemType Junction -Path $junctionPath `
        -Target (Split-Path -Path $junctionSelection.Path -Parent) | Out-Null

    $untrustedDirectory = Join-Path $tempRoot 'untrusted-path'
    New-Item -ItemType Directory -Force -Path $untrustedDirectory | Out-Null
    New-TestAzCopyExecutable -OutputPath (Join-Path $untrustedDirectory 'azcopy.exe') `
        -SourcePath (Join-Path $tempRoot 'untrusted.cs') -Version '99.0.0' -RecordAnyInvocation
    & icacls.exe $untrustedDirectory /grant '*S-1-5-11:(OI)(CI)M' | Out-Null
    Assert-AreEqual 0 $LASTEXITCODE 'The test must be able to make the untrusted PATH candidate writable.'

    $remoteSystemDrive = Join-Path $tempRoot 'remote-system-drive'
    $legacyAzCopyDirectory = Join-Path $remoteSystemDrive 'ADO_AzCopyV10\AzCopy'
    New-Item -ItemType Directory -Force -Path $legacyAzCopyDirectory | Out-Null
    New-TestAzCopyExecutable -OutputPath (Join-Path $legacyAzCopyDirectory 'azcopy.exe') `
        -SourcePath (Join-Path $tempRoot 'legacy.cs') -Version '99.0.0' -RecordAnyInvocation
    & icacls.exe $legacyAzCopyDirectory /grant '*S-1-5-11:(OI)(CI)M' | Out-Null
    Assert-AreEqual 0 $LASTEXITCODE 'The test must be able to model the legacy writable cache.'

    $trustedExecutableDirectory = Split-Path -Path $trustedSelection.Path -Parent
    $env:Path = "$legacyAzCopyDirectory;$junctionPath;$untrustedDirectory;$trustedExecutableDirectory;$savedPath"
    $anyInvocationMarker = Join-Path $tempRoot 'untrusted-executed.txt'
    $env:AFC_SECURE_TEST_ANY_MARKER = $anyInvocationMarker
    $env:SystemDrive = $remoteSystemDrive
    $capturePath = Join-Path $tempRoot 'azcopy-argv.txt'
    $env:AFC_SECURE_TEST_CAPTURE = $capturePath

    function global:azcopy
    {
        throw 'The secure branch must not invoke AzCopy through PATH lookup.'
    }

    function Get-SecureRemoteJob
    {
        param(
            [bool]$UseSourcePathHardening,
            [bool]$UseSanitizer,
            [bool]$UseTargetPathRollback
        )

        $global:targetPathRollback = $UseTargetPathRollback
        $global:capturedRemoteArgs = $null
        Remove-Item -LiteralPath $capturePath -Force -ErrorAction SilentlyContinue

        Copy-FilesToAzureVMsFromStorageContainer -targetMachineNames @('vm.invalid:5986') `
            -protocol 'https' -sessionOption ([pscustomobject]@{}) `
            -blobStorageEndpoint 'https://storage.invalid' -containerName 'container' `
            -targetPath 'C:\Temp\target' -cleanTargetBeforeCopy $false `
            -copyFilesInParallel $false -additionalArguments '--recursive' `
            -azCopyToolLocation $stagingAzCopy -fileCopyJobScript $AzureFileCopyRemoteJob `
            -enableDetailedLogging $false -useSourcePathHardening $UseSourcePathHardening `
            -useSanitizerActivate $UseSanitizer -useSecureAzCopy $true

        $index = [array]::IndexOf($global:capturedRemoteArgs, '-remoteScriptJobArguments')
        Assert-AreNotEqual -1 $index 'The remote script arguments must be captured.'
        return $global:capturedRemoteArgs[$index + 1]
    }

    foreach ($scenario in @(
        @{ Source = $false; Sanitizer = $false; Rollback = $false },
        @{ Source = $true;  Sanitizer = $false; Rollback = $false },
        @{ Source = $false; Sanitizer = $true;  Rollback = $false },
        @{ Source = $false; Sanitizer = $false; Rollback = $true }
    ))
    {
        $job = Get-SecureRemoteJob -UseSourcePathHardening $scenario.Source `
            -UseSanitizer $scenario.Sanitizer -UseTargetPathRollback $scenario.Rollback
        Assert-AreEqual $true ($job.scriptArguments.Contains('-useSecureAzCopy')) 'The secure switch must cross the remote boundary.'
        Assert-AreEqual $false ($job.inlineScript.Contains('# Get-SecureAzCopyCommandPath-Placeholder')) 'The secure helper must be inlined.'
        Assert-AreEqual $true ($job.inlineScript.Contains('ADO_AzCopyV10_Secure')) 'Secure provisioning must not use the shared legacy cache.'

        $remoteJobScriptBlock = [scriptblock]::Create($job.inlineScript)
        Invoke-Expression "& `$remoteJobScriptBlock $($job.scriptArguments.Trim())"

        $argv = @(Get-Content -LiteralPath $capturePath)
        Assert-AreEqual 'copy' $argv[0] 'The validated executable must receive the copy operation.'
        Assert-AreEqual 'https://storage.invalid/container/*' $argv[1] 'The container URL must remain unchanged.'
        Assert-AreEqual 'C:\Temp\target' $argv[2] 'The target path must remain unchanged.'
        Assert-AreEqual '--recursive' $argv[3] 'Additional arguments must remain compatible.'
        Assert-AreEqual $false (Test-Path -LiteralPath $anyInvocationMarker) 'The untrusted PATH executable must never run, including for version discovery.'
        Assert-AreEqual $true (Test-Path -LiteralPath (Join-Path $legacyAzCopyDirectory 'azcopy.exe') -PathType Leaf) `
            'Secure provisioning must not delete an in-use legacy cache entry.'
        Assert-AreEqual $false (($env:Path -split ';') -contains $legacyAzCopyDirectory) `
            'Secure mode must remove the legacy cache directory from the process PATH.'
    }

    [Environment]::SetEnvironmentVariable('SYSTEM_HOSTTYPE', 'build')
    [Environment]::SetEnvironmentVariable('SYSTEM_JOBID', 'job-test')
    [Environment]::SetEnvironmentVariable('SYSTEM_TASKINSTANCEID', 'task-test')
    $telemetry = @(Publish-SecureAzCopyTelemetry -TaskRoot (Join-Path $PSScriptRoot '..') `
        -Outcome 'Succeeded' -InspectionComplete $true 6>&1) | Out-String
    Assert-AreEqual $true $telemetry.Contains('feature=AzureFileCopySecureAzCopy') 'Telemetry must use the supported task publisher command.'
    Assert-AreEqual $true $telemetry.Contains('"taskMajor":6') 'Telemetry must include task identity.'
    Assert-AreEqual $true $telemetry.Contains('"outcome":"Succeeded"') 'Telemetry must identify the actual outcome.'
    Assert-AreEqual $true $telemetry.Contains('"inspectionComplete":true') 'Telemetry must identify completed inspection.'
    $failedTelemetry = @(Publish-SecureAzCopyTelemetry -TaskRoot (Join-Path $PSScriptRoot '..') `
        -Outcome 'Failed' -InspectionComplete $false 6>&1) | Out-String
    Assert-AreEqual $true $failedTelemetry.Contains('"inspectionComplete":false') 'Failed setup must not claim completed inspection.'
}
finally
{
    $env:Path = $savedPath
    $env:SystemDrive = $savedSystemDrive
    [Environment]::SetEnvironmentVariable('AFC_SECURE_TEST_CAPTURE', $savedCapture)
    [Environment]::SetEnvironmentVariable('AFC_SECURE_TEST_ANY_MARKER', $savedMarker)
    [Environment]::SetEnvironmentVariable('SYSTEM_HOSTTYPE', $savedHostType)
    [Environment]::SetEnvironmentVariable('SYSTEM_JOBID', $savedJobId)
    [Environment]::SetEnvironmentVariable('SYSTEM_TASKINSTANCEID', $savedTaskInstanceId)
    Unregister-Mock Get-VstsPipelineFeature -ErrorAction SilentlyContinue
    Unregister-Mock Import-Module -ErrorAction SilentlyContinue
    Unregister-Mock Copy-FilesSequentiallyToAzureVMs -ErrorAction SilentlyContinue
    Unregister-Mock Copy-FilesParallellyToAzureVMs -ErrorAction SilentlyContinue
    Remove-Item -Path function:global:azcopy -ErrorAction SilentlyContinue
    Remove-Variable secureFeatureValue, secureFeatureThrows, targetPathRollback, capturedRemoteArgs -Scope Global -ErrorAction SilentlyContinue
    if ($junctionPath -and (Test-Path -LiteralPath $junctionPath))
    {
        try
        {
            [System.IO.Directory]::Delete($junctionPath, $false)
        }
        catch
        {
        }
    }
    if (Test-Path -LiteralPath $tempRoot)
    {
        Remove-Item -LiteralPath $tempRoot -Recurse -Force -ErrorAction SilentlyContinue
    }
}
