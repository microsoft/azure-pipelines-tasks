/// <reference path="../../../definitions/mocha.d.ts"/>
/// <reference path="../../../definitions/node.d.ts"/>
/// <reference path="../../../definitions/Q.d.ts"/>

import Q = require('q');
import assert = require('assert');
import path = require('path');

var psm = require('../../../Tests/lib/psRunner');
var psr = null;

describe('AzureFileCopy Suite', function () {
    this.timeout(parseInt(process.env.TASK_TEST_TIMEOUT) || 20000);

    before((done) => {
        if (psm.testSupported()) {
            psr = new psm.PSRunner();
            psr.start();
        }
        done();
    });

    after(function () {
        if (psr) {
            psr.kill();
        }
    });

    if (psm.testSupported()) {
        it('Validate console output safety', (done) => {
            psr.run(path.join(__dirname, 'L0ConsoleOutput.ps1'), done);
        });
        it('Validate AzureFileCopy.Utility Get-AzureUtility', (done) => {
            psr.run(path.join(__dirname, 'L0GetAzureUtility.ps1'), done);
        });
        it('Validate AzureFileCopy.Utility Validate-AzurePowershellVersion', (done) => {
            psr.run(path.join(__dirname, 'L0ValidateAzurePSVersion.ps1'), done);
        });
        it('Validate AzureFileCopy.Utility Get-StorageKey', (done) => {
            psr.run(path.join(__dirname, 'L0GetStorageKey.ps1'), done);
        });
        it('Validate AzureFileCopy.Utility Get-StorageAccountType', (done) => {
            psr.run(path.join(__dirname, 'L0GetStorageAccountType.ps1'), done);
        });
        it('Validate AzureFileCopy.Utility Get-blobStorageEndpoint', (done) => {
            psr.run(path.join(__dirname, 'L0GetblobStorageEndpoint.ps1'), done);
        });
        it('Validate AzureFileCopy.Utility Get-StorageKey', (done) => {
            psr.run(path.join(__dirname, 'L0UtilityThrowError.ps1'), done);
        });
        it('Validate AzureFileCopy.Utility Does-AzureVMMatchTagFilterCriteria', (done) => {
            psr.run(path.join(__dirname, 'L0DoesAzureVMMatchTagFilter.ps1'), done);
        });
        it('Validate AzureFileCopy.Utility Get-TagBasedFilteredAzureVMs', (done) => {
            psr.run(path.join(__dirname, 'L0GetTagBasedFilteredAzureVMs.ps1'), done);
        });
        it('Validate AzureFileCopy.Utility Get-MachineBasedFilteredAzureVMs', (done) => {
            psr.run(path.join(__dirname, 'L0GetMachineBasedFilteredAzureVMs.ps1'), done);
        });
        it('Validate AzureFileCopy.Utility Get-FilteredAzureVMsInResourceGroup', (done) => {
            psr.run(path.join(__dirname, 'L0GetFilteredAzureVmsInResourceGroup.ps1'), done);
        });
        it('Validate AzureFileCopy.Utility Get-FilteredAzureRMVMsInResourceGroup', (done) => {
            psr.run(path.join(__dirname, 'L0GetFilteredAzureRMVmsInResourceGroup.ps1'), done);
        });
        it('Validate AzureFileCopy.Utility Get-MachineNameFromId', (done) => {
            psr.run(path.join(__dirname, 'L0GetMachineNameFromId.ps1'), done);
        });
        it('Validate AzureFileCopy.Utility Get-MachinesFqdnsForLB', (done) => {
            psr.run(path.join(__dirname, 'L0GetMachinesFqdnForLB.ps1'), done);
        });
        it('Validate AzureFileCopy.Utility Get-FrontEndPorts', (done) => {
            psr.run(path.join(__dirname, 'L0GetFrontEndPorts.ps1'), done);
        });
        it('Validate AzureFileCopy.Utility Get-AzureRMVMsConnectionDetailsInResourceGroup', (done) => {
            psr.run(path.join(__dirname, 'L0GetRMVMConnectionDetailsInRG.ps1'), done);
        });
        it('Validate AzureFileCopy.Utility Get-AzureVMResourcesProperties', (done) => {
            psr.run(path.join(__dirname, 'L0GetAzureVMResourcesProperties.ps1'), done);
        });
        it('Validate AzureFileCopy.Utility Get-AzureVMsCredentials', (done) => {
            psr.run(path.join(__dirname, 'L0GetAzureVMsCredentials.ps1'), done);
        });
        it('Validate AzureFileCopy.Utility Copy-FilesParallelyToAzureVMs', (done) => {
            psr.run(path.join(__dirname, 'L0CopyFilesParallelyToAzureVMs.ps1'), done);
        });
        it('Validate AzureFileCopy.Utility Copy-FilesToAzureVMsFromStorageContainer', (done) => {
            psr.run(path.join(__dirname, 'L0CopyFilesToAzureVMsFromStorageContainer.ps1'), done);
        });
        it('Validate AzureFileCopy.Utility Validate-CustomScriptExecutionStatus', (done) => {
            psr.run(path.join(__dirname, 'L0ValidateCustomScriptExecutionStatus.ps1'), done);
        });
        it('Validate AzureFileCopy.Utility Add-AzureVMCustomScriptExtension', (done) => {
            psr.run(path.join(__dirname, 'L0AddAzureVMCustomScriptExtension.ps1'), done);
        });
        it('Validate AzureFileCopy.Utility Is-WinRMCustomScriptExtensionExists', (done) => {
            psr.run(path.join(__dirname, 'L0IsWinRMCustomScriptExtensionExists.ps1'), done);
        });
        it('Validate AzureFileCopy.Utility Copy-FilesSequentiallyToAzureVMs', (done) => {
            psr.run(path.join(__dirname, 'L0CopyFilesSequentiallyToAzureVMs.ps1'), done);
        });
        it('Validate AzureFileCopy.Utility Check-ContainerNameAndArgs', (done) => {
            psr.run(path.join(__dirname, 'L0CheckContainerNameAndArgs.ps1'), done);
        });
        it('Validate AzCopy version selection and E2E upload', (done) => {
            psr.run(path.join(__dirname, 'L0AzCopyVersionSelection.ps1'), done);
        });
        it('Validate secure AzCopy provisioning, PATH trust, fallback and remote invocation', function (done) {
            this.timeout(parseInt(process.env.TASK_TEST_TIMEOUT) || 40000);
            psr.run(path.join(__dirname, 'L0SecureAzCopy.ps1'), done);
        });
        it('Validate Upload-FilesToAzureContainer SourcePath hardening (MSRC 128417)', (done) => {
            psr.run(path.join(__dirname, 'L0UploadFilesToAzureContainer.SourcePathHardening.ps1'), done);
        });
        it('Validate Upload-FilesToAzureContainer SourcePath hardening strips quotes from additionalArguments', (done) => {
            psr.run(path.join(__dirname, 'L0UploadFilesToAzureContainer.SourcePathHardening.QuoteStripping.ps1'), done);
        });
        it('Validate Upload-FilesToAzureContainer SourcePath hardening does not escape containerURL', (done) => {
            psr.run(path.join(__dirname, 'L0UploadFilesToAzureContainer.SourcePathHardening.ContainerUrlEscaping.ps1'), done);
        });
        it('Validate Upload-FilesToAzureContainer SourcePath hardening handles single-quoted additionalArguments', (done) => {
            psr.run(path.join(__dirname, 'L0UploadFilesToAzureContainer.SourcePathHardening.SingleQuoteHandling.ps1'), done);
        });
        it('Validate Upload-FilesToAzureContainer SourcePath hardening combined with the sanitizer preserves quoted values', (done) => {
            psr.run(path.join(__dirname, 'L0UploadFilesToAzureContainer.SourcePathHardening.SanitizerCombined.ps1'), done);
        });
        it('Validate Copy-FilesToAzureVMsFromStorageContainer SourcePath hardening combined with the sanitizer preserves quoted values', (done) => {
            psr.run(path.join(__dirname, 'L0CopyFilesToAzureVMsFromStorageContainer.SourcePathHardening.SanitizerCombined.ps1'), done);
        });
        it('Validate Copy-FilesToAzureVMsFromStorageContainer TargetPath escaping neutralizes ASCII and typographic single quotes', (done) => {
            psr.run(path.join(__dirname, 'L0CopyFilesToAzureVMsFromStorageContainer.TargetPathEscaping.ps1'), done);
        });
        it('Validate Copy-FilesToAzureVMsFromStorageContainer legacy path (feature flags off) passes TargetPath as data and keeps $env: expansion', (done) => {
            psr.run(path.join(__dirname, 'L0CopyFilesToAzureVMsFromStorageContainer.LegacyTargetPath.ps1'), done);
        });
        it('Validate Copy-FilesToAzureVMsFromStorageContainer additionalArguments escaping neutralizes ASCII and typographic single quotes', (done) => {
            psr.run(path.join(__dirname, 'L0CopyFilesToAzureVMsFromStorageContainer.AdditionalArgumentsEscaping.ps1'), done);
        });
        it('Validate Copy-FilesToAzureVMsFromStorageContainer generated arguments survive the real remote runner', (done) => {
            psr.run(path.join(__dirname, 'L0CopyFilesToAzureVMsFromStorageContainer.RemoteRunner.ps1'), done);
        });
        it('Validate Upload-FilesToAzureContainer direct-SPN-auth AzCopy env vars use the endpoint authority and do not leak between cert/secret auth', (done) => {
            psr.run(path.join(__dirname, 'L0UploadFilesToAzureContainer.AzCopySpnDirectAuth.ps1'), done);
        });
    }   
});
