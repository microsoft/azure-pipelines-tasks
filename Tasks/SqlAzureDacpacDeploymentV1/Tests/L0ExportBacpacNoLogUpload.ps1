# Verifies that Export-Bacpac keeps the exported file on the agent and does not attach it to the build logs,
# while Extract-Dacpac (schema only) still does.
[CmdletBinding()]
param()

. $PSScriptRoot\..\..\..\Tests\lib\Initialize-Test.ps1
. $PSScriptRoot\MockVariable.ps1

$ENV:SYSTEM_DEFAULTWORKINGDIRECTORY = "C:\DefaultWorkingDirectory"

Register-Mock Get-VstsPipelineFeature { return $false }
. $PSScriptRoot\..\SqlAzureActions.ps1
. $PSScriptRoot\..\..\Common\ExternalOutputSanitizer\ExternalOutputSanitizer.ps1

Register-Mock Get-SqlPackageCommandArguments { return "SqlPackage.exe command" }
Register-Mock Execute-SqlPackage { }

Register-Mock Get-VstsLocString { return "loc" }

# Test 1 - with the legacy feature flag off (default), Export-Bacpac must not emit the uploadfile logging command
$script:writtenLines = @(Export-Bacpac -serverName $serverName -databaseName $databaseName -sqlUsername $sqlUsername -sqlPassword $sqlPassword -sqlpackageAdditionalArguments $sqlpackageAdditionalArguments 6>&1 | ForEach-Object { "$_" })
Assert-AreEqual 0 @($script:writtenLines | Where-Object { $_.Contains("task.uploadfile") }).Count "Export-Bacpac: the exported file must not be uploaded to the logs"
Assert-WasCalled Get-VstsLocString -Times 1 -ParametersEvaluator { $Key -eq "SAD_GeneratedFileNotUploaded" }
Assert-WasCalled Get-VstsLocString -Times 0 -ParametersEvaluator { $Key -eq "SAD_GeneratedFile" }

# Test 1b - an unset flag ($null) behaves like off
$featureFlags.enableLegacyBacpacLogUpload = $null
$script:writtenLines = @(Export-Bacpac -serverName $serverName -databaseName $databaseName -sqlUsername $sqlUsername -sqlPassword $sqlPassword -sqlpackageAdditionalArguments $sqlpackageAdditionalArguments 6>&1 | ForEach-Object { "$_" })
Assert-AreEqual 0 @($script:writtenLines | Where-Object { $_.Contains("task.uploadfile") }).Count "Export-Bacpac: an unset legacy flag must not upload the file"
Assert-WasCalled Get-VstsLocString -Times 2 -ParametersEvaluator { $Key -eq "SAD_GeneratedFileNotUploaded" }

# Test 2 - the output variable is still set so later steps can publish the file
Assert-AreEqual 1 @($script:writtenLines | Where-Object { $_.StartsWith("##vso[task.setVariable variable=SqlDeploymentOutputFile]") -and $_.EndsWith(".bacpac") }).Count "Export-Bacpac: should still set SqlDeploymentOutputFile"

# Test 3 - Extract-Dacpac (schema only) is unchanged
$script:writtenLines = @(Extract-Dacpac -serverName $serverName -databaseName $databaseName -sqlUsername $sqlUsername -sqlPassword $sqlPassword -sqlpackageAdditionalArguments $sqlpackageAdditionalArguments 6>&1 | ForEach-Object { "$_" })
Assert-AreEqual 1 @($script:writtenLines | Where-Object { $_.StartsWith("##vso[task.uploadfile]") -and $_.EndsWith(".dacpac") }).Count "Extract-Dacpac: schema-only file is still uploaded"

# Test 4 - with the legacy feature flag on, Export-Bacpac uploads the file as before
$featureFlags.enableLegacyBacpacLogUpload = $true
$script:writtenLines = @(Export-Bacpac -serverName $serverName -databaseName $databaseName -sqlUsername $sqlUsername -sqlPassword $sqlPassword -sqlpackageAdditionalArguments $sqlpackageAdditionalArguments 6>&1 | ForEach-Object { "$_" })
Assert-AreEqual 1 @($script:writtenLines | Where-Object { $_.StartsWith("##vso[task.uploadfile]") -and $_.EndsWith(".bacpac") }).Count "Export-Bacpac: legacy flag on should upload the file"
Assert-WasCalled Get-VstsLocString -Times 2 -ParametersEvaluator { $Key -eq "SAD_GeneratedFileNotUploaded" }
Assert-WasCalled Get-VstsLocString -Times 2 -ParametersEvaluator { $Key -eq "SAD_GeneratedFile" }

# Test 5 - flag on: the output variable is still set
Assert-AreEqual 1 @($script:writtenLines | Where-Object { $_.StartsWith("##vso[task.setVariable variable=SqlDeploymentOutputFile]") -and $_.EndsWith(".bacpac") }).Count "Export-Bacpac: legacy flag on should still set SqlDeploymentOutputFile"

# Test 6 - the flag is read from the real pipeline feature name (guards against a typo in the name)
Unregister-Mock Get-VstsPipelineFeature
Register-Mock Get-VstsPipelineFeature { return $true } -ParametersEvaluator { $FeatureName -eq 'SqlAzureDacpac.EnableLegacyBacpacLogUpload' }
. $PSScriptRoot\..\SqlAzureActions.ps1
$script:writtenLines = @(Export-Bacpac -serverName $serverName -databaseName $databaseName -sqlUsername $sqlUsername -sqlPassword $sqlPassword -sqlpackageAdditionalArguments $sqlpackageAdditionalArguments 6>&1 | ForEach-Object { "$_" })
Assert-AreEqual 1 @($script:writtenLines | Where-Object { $_.StartsWith("##vso[task.uploadfile]") -and $_.EndsWith(".bacpac") }).Count "Export-Bacpac: enabling SqlAzureDacpac.EnableLegacyBacpacLogUpload should upload the file"

# Test 7 - a different feature being on must not enable the legacy upload
Unregister-Mock Get-VstsPipelineFeature
Register-Mock Get-VstsPipelineFeature { return $true } -ParametersEvaluator { $FeatureName -eq 'SqlAzureDacpac.EnableUserOutputPath' }
. $PSScriptRoot\..\SqlAzureActions.ps1
$script:writtenLines = @(Export-Bacpac -serverName $serverName -databaseName $databaseName -sqlUsername $sqlUsername -sqlPassword $sqlPassword -sqlpackageAdditionalArguments $sqlpackageAdditionalArguments 6>&1 | ForEach-Object { "$_" })
Assert-AreEqual 0 @($script:writtenLines | Where-Object { $_.Contains("task.uploadfile") }).Count "Export-Bacpac: unrelated features must not enable the legacy upload"
