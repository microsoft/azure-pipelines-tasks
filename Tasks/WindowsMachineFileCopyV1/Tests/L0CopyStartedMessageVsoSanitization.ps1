[CmdletBinding()]
param()

. $PSScriptRoot\..\..\..\Tests\lib\Initialize-Test.ps1
. $PSScriptRoot\..\..\Common\Sanitizer\ArgumentsSanitizer.ps1
. $PSScriptRoot\..\..\Common\ExternalOutputSanitizer\ExternalOutputSanitizer.ps1
. $PSScriptRoot\MockVariable.ps1 -Force
. $PSScriptRoot\MockHelper.ps1 -Force

# The "Copy started for - '<value>'" message echoes targetPath (local copy) or the resolved
# machine FQDN (Deployment Group copy) directly; neither is this task's own sanitized input.
$payload = '##vso[task.setvariable variable=PWNED]untrusted'
$expected = $payload -replace '##vso\[', '##_vso['

function Assert-CopyStartedMessageSanitized([object[]]$output, [string]$because) {
    $text = ($output | ForEach-Object { "$_" }) -join "`n"
    Assert-AreEqual $true ($text.Contains($expected)) "$because : expected neutralized marker not found."
    Assert-AreEqual $false ($text.Contains($payload)) "$because : raw marker must not reach the log."
}

# --- Scenario 1: local copy (no environment) - targetPath is echoed directly ---
$localOutput = & "$copyFilesToMachinesPath" -environmentName "" -adminUserName $userName -adminPassword $password -sourcePath $validSourcePackage -targetPath $payload -cleanTargetBeforeCopy $false -copyFilesInParallel $false 6>&1
Assert-CopyStartedMessageSanitized $localOutput 'Local copy (targetPath echo)'

# --- Scenario 2: Deployment Group copy, sequential - the resolved machine FQDN is echoed directly ---
Register-Mock Register-Environment { return GetEnvironmentWithStandardProvider $validEnvironmentName } -ParametersEvaluator {$EnvironmentName -eq $validEnvironmentName}
Register-Mock Get-EnvironmentResources { return $validResources } -ParametersEvaluator {$EnvironmentName -eq $validEnvironmentName}
Register-Mock Get-EnvironmentProperty { return $payload } -ParametersEvaluator {$Key -eq $resourceFQDNKeyName}
Register-Mock Get-SanitizerCallStatus { return $false }
Register-Mock Get-SanitizerActivateStatus { return $false }

$sequentialOutput = & "$copyFilesToMachinesPath" -environmentName $validEnvironmentName -machineNames $validMachineNames -sourcePath $validSourcePackage -targetPath $validApplicationPath -cleanTargetBeforeCopy $true -copyFilesInParallel $false 6>&1
Assert-CopyStartedMessageSanitized $sequentialOutput 'Deployment Group copy, sequential (FQDN echo)'

# --- Scenario 3: Deployment Group copy, parallel - same echo, via the Start-Job dispatch path ---
$global:startedJobs = New-Object System.Collections.Generic.List[object]
$global:jobCounter = 0
Register-Mock Start-Job {
    $global:jobCounter++
    $newJob = [PSCustomObject]@{ Id = "$global:jobCounter"; State = 'Completed' }
    $global:startedJobs.Add($newJob)
    return $newJob
}
Register-Mock Get-Job { return $global:startedJobs.ToArray() }
Register-Mock Start-Sleep { }
Register-Mock Receive-Job { return $JobPassResponse }
Register-Mock Remove-Job { param($Job) $global:startedJobs.Remove($Job) | Out-Null }
Register-Mock Import-Module { }

$parallelOutput = & "$copyFilesToMachinesPath" -environmentName $validEnvironmentName -machineNames $validMachineNames -sourcePath $validSourcePackage -targetPath $validApplicationPath -cleanTargetBeforeCopy $true -copyFilesInParallel $true 6>&1
Assert-CopyStartedMessageSanitized $parallelOutput 'Deployment Group copy, parallel (FQDN echo)'
