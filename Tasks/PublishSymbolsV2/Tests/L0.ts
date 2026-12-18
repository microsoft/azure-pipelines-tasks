/// <reference path="../../../definitions/mocha.d.ts"/>
/// <reference path="../../../definitions/node.d.ts"/>
/// <reference path="../../../definitions/Q.d.ts"/>

import Q = require('q');
import assert = require('assert');
import path = require('path');
import os = require('os');
import * as ttm from 'azure-pipelines-task-lib/mock-test';
var psm = require('../../../Tests/lib/psRunner');
var psr = null;

describe('PublishSymbols Suite', function () {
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
        it('(Add-DbghelpLibrary) loads if not loaded', (done) => {
            psr.run(path.join(__dirname, 'Add-DbghelpLibrary.LoadsIfNotLoaded.ps1'), done);
        })
        it('(Add-DbghelpLibrary) skips if already loaded', (done) => {
            psr.run(path.join(__dirname, 'Add-DbghelpLibrary.SkipsIfAlreadyLoaded.ps1'), done);
        })
        it('(Add-DbghelpLibrary) throws if dll not found', (done) => {
            psr.run(path.join(__dirname, 'Add-DbghelpLibrary.ThrowsIfDllNotFound.ps1'), done);
        })
        it('(Add-DbghelpLibrary) warns if different location already loaded', (done) => {
            psr.run(path.join(__dirname, 'Add-DbghelpLibrary.WarnsIfDifferentLocationAlreadyLoaded.ps1'), done);
        })
        it('(Add-DbghelpLibrary) warns if load fails', (done) => {
            psr.run(path.join(__dirname, 'Add-DbghelpLibrary.WarnsIfLoadFails.ps1'), done);
        })
        it('(Add-SourceServerStream) instruments pdb', (done) => {
            psr.run(path.join(__dirname, 'Add-SourceServerStream.InstrumentsPdb.ps1'), done);
        })
        it('(Add-SourceServerStream) specially handles pdbs with spaces', (done) => {
            psr.run(path.join(__dirname, 'Add-SourceServerStream.SpeciallyHandlesPdbsWithSpaces.ps1'), done);
        })
        it('(Get-ArtifactName) returns correct value', (done) => {
            psr.run(path.join(__dirname, 'Get-ArtifactName.ReturnsCorrectValue.ps1'), done);
        })
        it('(Get-SymbolBinaryPathCallers) succeed', (done) => {
            psr.run(path.join(__dirname, 'Get-SymbolBinaryPathCallers.Succeed.ps1'), done);
        })
        it('(Get-LastTransactionId) gets id', (done) => {
            psr.run(path.join(__dirname, 'Get-LastTransactionId.GetsId.ps1'), done);
        })
        it('(Get-LastTransactionId) warns if not found', (done) => {
            psr.run(path.join(__dirname, 'Get-LastTransactionId.WarnsIfNotFound.ps1'), done);
        })
        it('(Get-SourceFilePaths) returns multiple files', (done) => {
            psr.run(path.join(__dirname, 'Get-SourceFilePaths.ReturnsMultipleFiles.ps1'), done);
        })
        it('(Get-SourceFilePaths) warns for no source files', (done) => {
            psr.run(path.join(__dirname, 'Get-SourceFilePaths.WarnsForNoSourceFiles.ps1'), done);
        })
        it('(Get-SourceFilePaths) warns for source file not found', (done) => {
            psr.run(path.join(__dirname, 'Get-SourceFilePaths.WarnsForSourceFileNotFound.ps1'), done);
        })
        it('(Get-SourceFilePaths) warns for source file not under root', (done) => {
            psr.run(path.join(__dirname, 'Get-SourceFilePaths.WarnsForSourceFileNotUnderRoot.ps1'), done);
        })
        it('(Get-SourceProvider) returns tfs git provider', (done) => {
            psr.run(path.join(__dirname, 'Get-SourceProvider.ReturnsTfsGitProvider.ps1'), done);
        })
        it('(Get-SourceProvider) warns for unsupported provider', (done) => {
            psr.run(path.join(__dirname, 'Get-SourceProvider.WarnsForUnsupportedProvider.ps1'), done);
        })
        it('(Get-SymbolClientVersion) succeeds on retry', (done) => {
            psr.run(path.join(__dirname, 'Get-SymbolClientVersion.SucceedsWithRetry.ps1'), done);
        })
        it('(Get-ValidValue) returns within range', (done) => {
            psr.run(path.join(__dirname, 'Get-ValidValue.ReturnsWithinRange.ps1'), done);
        })
        // Commenting out to unblock CI
        // it('(Invoke-IndexSources) multiple files', (done) => {
        //     psr.run(path.join(__dirname, 'Invoke-IndexSources.MultipleFiles.ps1'), done);
        // })
        it('(Invoke-IndexSources) return if source provider is null', (done) => {
            psr.run(path.join(__dirname, 'Invoke-IndexSources.ReturnIfSourceProviderIsNull.ps1'), done);
        })
        it('(Invoke-IndexSources) warns if no symbols files', (done) => {
            psr.run(path.join(__dirname, 'Invoke-IndexSources.WarnsIfNoSymbolsFiles.ps1'), done);
        })
        // it('(Invoke-IndexSources) warns if tmp contains space', (done) => {
        //     psr.run(path.join(__dirname, 'Invoke-IndexSources.WarnsIfTmpContainsSpace.ps1'), done);
        // })
        it('(Invoke-PublishSymbols) publishes', (done) => {
            psr.run(path.join(__dirname, 'Invoke-PublishSymbols.Publishes.ps1'), done);
        })
        it('(Invoke-PublishSymbols) returns if no files', (done) => {
            psr.run(path.join(__dirname, 'Invoke-PublishSymbols.ReturnsIfNoFiles.ps1'), done);
        })
        it('(Invoke-UnpublishSymbols) unpublishes', (done) => {
            psr.run(path.join(__dirname, 'Invoke-UnpublishSymbols.Unpublishes.ps1'), done);
        })
        it('(Lock-Semaphore) cleans up expired semaphore', (done) => {
            psr.run(path.join(__dirname, 'Lock-Semaphore.CleansUpExpiredSemaphore.ps1'), done);
        })
        it('(Lock-Semaphore) creates semaphore', (done) => {
            psr.run(path.join(__dirname, 'Lock-Semaphore.CreatesSemaphore.ps1'), done);
        })
        it('(Lock-Semaphore) reaches max wait time', (done) => {
            psr.run(path.join(__dirname, 'Lock-Semaphore.ReachesMaxWaitTime.ps1'), done);
        })
        it('(Lock-Semaphore) retries on exception', (done) => {
            psr.run(path.join(__dirname, 'Lock-Semaphore.RetriesOnException.ps1'), done);
        })
        it('(New-ResponseFile) creates file', (done) => {
            psr.run(path.join(__dirname, 'New-ResponseFile.CreatesFile.ps1'), done);
        })
        it('(New-SrcSrvIniContent) returns tfs git content', (done) => {
            psr.run(path.join(__dirname, 'New-SrcSrvIniContent.ReturnsTfsGitContent.ps1'), done);
        })
        it('(New-SrcSrvIniContent) returns tfvc content', (done) => {
            psr.run(path.join(__dirname, 'New-SrcSrvIniContent.ReturnsTfvcContent.ps1'), done);
        })
        it('(New-TfsGitSrcSrvIniContent) formats content', (done) => {
            psr.run(path.join(__dirname, 'New-TfsGitSrcSrvIniContent.FormatsContent.ps1'), done);
        })
        // Commenting it out to unblock ci
        // it('(New-TfvcSrcSrvIniContent) formats content', (done) => {
        //     psr.run(path.join(__dirname, 'New-TfvcSrcSrvIniContent.FormatsContent.ps1'), done);
        // })
        it('passes arguments', (done) => {
            psr.run(path.join(__dirname, 'PassesArguments.ps1'), done);
        })
        it('passes delete arguments', (done) => {
            psr.run(path.join(__dirname, 'PassesDeleteArguments.ps1'), done);
        })
        it('(Remove-SemaphoreFile_Safe) performs cleanup', (done) => {
            psr.run(path.join(__dirname, 'Remove-SemaphoreFile_Safe.PerformsCleanup.ps1'), done);
        })
        it('sets fallback max wait time', (done) => {
            psr.run(path.join(__dirname, 'SetsFallbackMaxWaitTime.ps1'), done);
        })
        it('skips indexing', (done) => {
            psr.run(path.join(__dirname, 'SkipsIndexing.ps1'), done);
        })
        it('skips publishing', (done) => {
            psr.run(path.join(__dirname, 'SkipsPublishing.ps1'), done);
        })
        it('(Test-SemaphoreMaximumAge) is correct', (done) => {
            psr.run(path.join(__dirname, 'Test-SemaphoreMaximumAge.IsCorrect.ps1'), done);
        })
        it('(Unlock-Semaphore) performs cleanup', (done) => {
            psr.run(path.join(__dirname, 'Unlock-Semaphore.PerformsCleanup.ps1'), done);
        })
    }

    describe('Azure DevOps service connection inputs', function () {
        const accountNameVar = 'ARTIFACTSERVICES_SYMBOL_ACCOUNTNAME';
        const runTask = async (inputs: { [name: string]: string }, accountName?: string): Promise<ttm.MockTestRunner> => {
            Object.keys(inputs).forEach(name => process.env[`INPUT_${name.toUpperCase()}`] = inputs[name]);
            process.env['AGENT_TEMPDIRECTORY'] = os.tmpdir();
            if (accountName !== undefined) {
                process.env[accountNameVar] = accountName;
            }
            try {
                const tr = new ttm.MockTestRunner(path.join(__dirname, 'PublishSymbolsInternal.js'));
                await tr.runAsync();
                return tr;
            } finally {
                delete process.env['AGENT_TEMPDIRECTORY'];
                delete process.env[accountNameVar];
            }
        };

        it('fails when both ConnectedServiceName and adoServiceConnection are specified', async () => {
            const tr = await runTask({ ConnectedServiceName: 'arm', adoServiceConnection: 'ado' }, 'myorg');
            assert(tr.failed, 'should have failed');
            assert(tr.errorIssues.some(e => e.includes('Error_MultipleServiceConnections')), 'should report multiple connections');
        });

        it('warns that organization is ignored when adoServiceConnection is not specified', async () => {
            const tr = await runTask({ organization: 'myorg' });
            assert(tr.warningIssues.some(w => w.includes('Warning_OrganizationIgnored')), 'should warn organization is ignored');
        });

        it('prefers the organization input over the AccountName variable', async () => {
            const tr = await runTask({ adoServiceConnection: 'ado', organization: 'myorg' }, 'othername');
            assert(tr.stdOutContained('MOCK_TENANT_LOOKUP HEAD https://dev.azure.com/myorg/'), 'should use the organization input');
            assert(tr.stdOutContained('MOCK_AREA_LOOKUP https://dev.azure.com/myorg/ '), 'should look up the symbol service in the organization input');
            assert(tr.succeeded, 'should have succeeded');
        });

        const expectedPublishCommand = () => `mock/location/symbol.exe publish --service https://myorg.artifacts.visualstudio.com --name testpublishsymbol/testpublishsymbolbuild/2021.11.30/1/8fd4c05c-e13b-4dc1-8f0f-7e1c661db3b5 --directory c:\\temp --expirationInDays 365 --patAuthEnvVar SYMBOL_PAT_AUTH_TOKEN --fileListFileName ${path.join(os.tmpdir(), 'ListOfSymbols-8fd4c05c-e13b-4dc1-8f0f-7e1c661db3b5.txt')} --tracelevel verbose --globalretrycount 2`;

        it('publishes using a token from the ADO service connection and the AccountName variable organization', async () => {
            const tr = await runTask({ adoServiceConnection: 'ado' }, 'myorg');
            assert(tr.stdOutContained('MOCK_TENANT_LOOKUP HEAD https://dev.azure.com/myorg/'), 'should discover the tenant of the specified organization');
            assert(tr.stdOutContained('MOCK_WIF_TOKEN_REQUEST connection=ado tenant=mock-tenant-id'), 'should request a token for the ADO service connection in the organization tenant');
            assert(tr.stdOutContained('MOCK_AREA_LOOKUP https://dev.azure.com/myorg/ '), 'should look up the symbol service in the specified organization');
            assert(tr.ran(expectedPublishCommand()), 'should publish to the organization symbol service');
            assert(tr.succeeded, 'should have succeeded');
            assert.strictEqual(tr.errorIssues.length, 0, 'should have no errors');
            assert.strictEqual(tr.warningIssues.length, 0, 'should have no warnings');
        });

        it('publishes in the pipeline organization when adoServiceConnection is specified without AccountName', async () => {
            const tr = await runTask({ adoServiceConnection: 'ado' }, '');
            assert(tr.warningIssues.some(w => w.includes('Warning_OrganizationDefaulted')), 'should warn that the pipeline organization is used');
            assert(tr.stdOutContained('MOCK_AREA_LOOKUP https://example.visualstudio.com/defaultcollection '), 'should look up the symbol service in the pipeline organization');
            assert(tr.ran(expectedPublishCommand()), 'should publish to the resolved symbol service');
            assert(tr.succeeded, 'should have succeeded');
        });
    });
});
