/// <reference path="../../../definitions/mocha.d.ts"/>
/// <reference path="../../../definitions/node.d.ts"/>
/// <reference path="../../../definitions/Q.d.ts"/>


import Q = require('q');
import assert = require('assert');
import path = require('path');

var psm = require('../../../Tests/lib/psRunner');
var psr = null;

describe('WindowsMachineFileCopy Suite', function () {
    this.timeout(20000);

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
        it('Throw error if Source Path is invalid or empty', (done) => {
            psr.run(path.join(__dirname, 'L0ValidateSourcePath.ps1'), done);
        });
        it('Throw error if Destination Path is invalid or empty', (done) => {
            psr.run(path.join(__dirname, 'L0ValidateDestinationPath.ps1'), done);
        });
        it('Should copy on local machine when no machine name is given', (done) => {
            psr.run(path.join(__dirname, 'L0ShouldCopyOnLocalMachine.ps1'), done);
        });
        it('Validate Get-ResourcesProperties Utility', (done) => {
            psr.run(path.join(__dirname, 'L0GetResourcesProperties.ps1'), done);
        });
        it('Validate Get-ResourceConnectionDetails Utility', (done) => {
            psr.run(path.join(__dirname, 'L0GetResourceConnectionDetails.ps1'), done);
        });
        it('Throw Error for invalid machine names', (done) => {
            psr.run(path.join(__dirname, 'L0InvalidEnvironmentResource.ps1'), done);
        });
        it('Throw Error if Copy Files To Target Machine fails', (done) => {
            psr.run(path.join(__dirname, 'L0SequentialCopyFail.ps1'), done);
        });
        it('Performs Sequential copy on all machines and works correctly for valid input', (done) => {
            psr.run(path.join(__dirname, 'L0ValidInputSequentialCopy.ps1'), done);
        });
        it('Performs Parallel copy on all machines and works correctly for valid input', (done) => {
            psr.run(path.join(__dirname, 'L0ValidInputParallelCopy.ps1'), done);
        });
        it('Throw error if job fails for resource in Parallel Copy', (done) => {
           psr.run(path.join(__dirname, 'L0ParallelCopyFail.ps1'), done);
        });
        it('Uses legacy and structured Robocopy arguments based on pipeline feature state', (done) => {
            psr.run(path.join(__dirname, 'L0RoboCopyArguments.ps1'), done);
        });
        it('Round-trips sanitized Robocopy arguments without altering any token', (done) => {
            psr.run(path.join(__dirname, 'L0RoboCopyArgumentsRoundTrip.ps1'), done);
        });
        it('Filters robocopy output without changing robocopy exit-code handling', (done) => {
            psr.run(path.join(__dirname, 'L0RoboCopyOutput.ps1'), done);
        });
        it('Imports VstsTaskSdk non-interactively so unset variables never prompt through Read-Host', (done) => {
            psr.run(path.join(__dirname, 'L0VstsTaskSdkNonInteractiveImport.ps1'), done);
        });
        it('Does not execute a crafted AdminUserName as code when mapping the net use share, unless the legacy rollback feature is on', (done) => {
            psr.run(path.join(__dirname, 'L0NetUseCommandInjection.ps1'), done);
        });
        it('Passes the resource FQDN to the net-use mapping and robocopy invocation as literal data', (done) => {
            psr.run(path.join(__dirname, 'L0TreatsResourceFqdnAsData.ps1'), done);
        });
        it('Preserves argument boundaries when invoking net.exe for the use-mapping and cleanup commands', (done) => {
            psr.run(path.join(__dirname, 'L0NetUseArgumentBoundaries.ps1'), done);
        });
        it('Filters the destination-folder deletion-failure diagnostic without changing cleanup behavior', (done) => {
            psr.run(path.join(__dirname, 'L0DeletionFailureOutputSanitization.ps1'), done);
        });
        it('Filters the Copy-started message echoing targetPath or the resolved machine FQDN', (done) => {
            psr.run(path.join(__dirname, 'L0CopyStartedMessageVsoSanitization.ps1'), done);
        });
        it('Filters the copy-completion and net-use connection-failure messages echoing targetPath or fqdn', (done) => {
            psr.run(path.join(__dirname, 'L0CopyJobDiagnosticMessageSanitization.ps1'), done);
        });
    }
    else {
        console.warn('Cannot run tests for WindowsMachineFileCopy on Non-Windows Platform');
    }
});