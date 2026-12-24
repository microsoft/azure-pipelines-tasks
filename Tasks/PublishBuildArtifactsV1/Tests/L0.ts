import * as assert from 'assert';
import * as path from 'path';
import * as os from 'os';
import { MockTestRunner } from 'azure-pipelines-task-lib/mock-test';

const validationTelemetryCommand = '##vso[telemetry.publish area=AzurePipelinesAgent;feature=ArtifactNameValidation;]';

function getValidationTelemetry(stdout: string): any[] {
    return stdout.split(/\r?\n/)
        .filter(line => line.startsWith(validationTelemetryCommand))
        .map(line => JSON.parse(line.substring(validationTelemetryCommand.length)));
}

describe('PublishBuildArtifactsV1 Suite', function () {
    this.timeout(10000);

    it('Publish to container', async () => {
        const testPath: string = path.join(__dirname, 'L0PublishToContainer.js');
        const testRunner = new MockTestRunner(testPath);

        await testRunner.runAsync();

        assert(testRunner.stderr.length === 0, 'should not have written to stderr. error: ' + testRunner.stderr);
        assert(testRunner.succeeded, 'task should have succeeded');
        assert(testRunner.stdout.search(/##vso\[artifact.upload artifactType=container;artifactName=drop;containerfolder=drop;localpath=\/bin\/release;\]\/bin\/release/gi) >= 0, 'should publish artifact.');
    });

    if (os.platform() === 'win32') {
        it('Publish to UNC', async () => {
            const testPath: string = path.join(__dirname, 'L0PublishToUnc.js');
            const testRunner = new MockTestRunner(testPath);

            await testRunner.runAsync();

            assert(!testRunner.stderr, 'should not have written to stderr. error: ' + testRunner.stderr);
            assert(testRunner.succeeded, 'task should have succeeded');
            assert(testRunner.stdout.indexOf('test stdout from robocopy (no trailing slashes)') >= 0, 'should copy files.');
            assert(testRunner.stdout.search(/artifact.associate/gi) >= 0, 'should associate artifact.');
        });

        it('Appends . to robocopy source with trailing slash', async () => {
            const testPath: string = path.join(__dirname, 'L0AppendDotToRobocopySource.js');
            const testRunner = new MockTestRunner(testPath);

            await testRunner.runAsync();

            assert(!testRunner.stderr, 'should not have written to stderr. error: ' + testRunner.stderr);
            assert(testRunner.succeeded, 'task should have succeeded');
            assert(testRunner.stdout.indexOf('test stdout from robocopy (source with trailing slash)') >= 0, 'should copy files.');
            assert(testRunner.stdout.search(/artifact.associate/gi) >= 0, 'should associate artifact.');
        });

        it('Appends . to robocopy target with trailing slash', async () => {
            const testPath: string = path.join(__dirname, 'L0AppendDotToRobocopyTarget.js');
            const testRunner = new MockTestRunner(testPath);

            await testRunner.runAsync();

            assert(!testRunner.stderr, 'should not have written to stderr. error: ' + testRunner.stderr);
            assert(testRunner.succeeded, 'task should have succeeded');
            assert(testRunner.stdout.indexOf('test stdout from robocopy (target with trailing slash)') >= 0, 'should copy files.');
            assert(testRunner.stdout.search(/artifact.associate/gi) >= 0, 'should associate artifact.');
        });

        it('Copy single file with robocopy', async () => {
            const testPath: string = path.join(__dirname, 'L0CopySingleFileWithRobocopy.js');
            const testRunner = new MockTestRunner(testPath);

            await testRunner.runAsync();

            assert(!testRunner.stderr, 'should not have written to stderr. error: ' + testRunner.stderr);
            assert(testRunner.succeeded, 'task should have succeeded');
            assert(testRunner.stdout.indexOf('test stdout from robocopy (copy a single file)') >= 0, 'should copy files.');
            assert(testRunner.stdout.search(/artifact.associate/gi) >= 0, 'should associate artifact.');
        });

        it('escapes PowerShell quote-family characters in the target path (folder publish)', async () => {
            const testPath: string = path.join(__dirname, 'L0EscapesQuoteFamilyCharsInTargetPath.js');
            const testRunner = new MockTestRunner(testPath);

            await testRunner.runAsync();

            assert(!testRunner.stderr, 'should not have written to stderr. error: ' + testRunner.stderr);
            assert(testRunner.succeeded, 'task should have succeeded');
            assert(testRunner.stdout.indexOf('test stdout from robocopy (escaped quote-family target)') >= 0, 'should copy files with the exact expected, escaped robocopy command.');
            assert(testRunner.stdout.search(/artifact.associate/gi) >= 0, 'should associate artifact.');
        });

        it('escapes PowerShell quote-family characters in a single published file name', async () => {
            const testPath: string = path.join(__dirname, 'L0EscapesQuoteFamilyCharsInSingleFileName.js');
            const testRunner = new MockTestRunner(testPath);

            await testRunner.runAsync();

            assert(!testRunner.stderr, 'should not have written to stderr. error: ' + testRunner.stderr);
            assert(testRunner.succeeded, 'task should have succeeded');
            assert(testRunner.stdout.indexOf('test stdout from robocopy (escaped quote-family filename, single file)') >= 0, 'should copy the file with the exact expected, correctly escaped -File argument.');
            assert(testRunner.stdout.search(/artifact.associate/gi) >= 0, 'should associate artifact.');
        });

        it('filters a logging command embedded in a robocopy-reported filename', async () => {
            const testPath: string = path.join(__dirname, 'L0FiltersLoggingCommandFromRobocopyOutput.js');
            const testRunner = new MockTestRunner(testPath);

            await testRunner.runAsync();

            assert(!testRunner.stderr, 'should not have written to stderr. error: ' + testRunner.stderr);
            assert(testRunner.succeeded, 'task should have succeeded');
            assert(
                testRunner.stdout.indexOf('##_vso[task.setvariable variable=injected]unsafe') >= 0,
                'the logging command should be neutralized (rewritten to ##_vso[) in the log'
            );
            assert(
                testRunner.stdout.indexOf('##vso[task.setvariable variable=injected]unsafe') < 0,
                'the raw, unneutralized logging command must never reach the log'
            );
            assert(testRunner.stdout.search(/artifact.associate/gi) >= 0, 'should still associate artifact.');
        });

        it('fails if robocopy fails', async () => {
            const testPath: string = path.join(__dirname, 'L0FailsIfRobocopyFails.js');
            const testRunner = new MockTestRunner(testPath);

            await testRunner.runAsync();

            assert(testRunner.failed, 'task should have failed');
            assert(testRunner.stdout.match(/test stdout from robocopy/gi).length === 1, 'should call robocopy.');
            assert(testRunner.stdout.search(/artifact.associate/gi) >= 0, 'should associate artifact.');
        });

        it('creates filepath artifact', async () => {
            const testPath: string = path.join(__dirname, 'L0CreatesFilepathArtifact.js');
            const testRunner = new MockTestRunner(testPath);

            await testRunner.runAsync();

            assert(!testRunner.stderr, 'should not have written to stderr. error: ' + testRunner.stderr);
            assert(testRunner.succeeded, 'task should have succeeded');
            assert(testRunner.stdout.indexOf('##vso[artifact.associate artifacttype=filepath;artifactname=drop;artifactlocation=\\\\UNCShare\\subdir;]\\\\UNCShare\\subdir') >= 0, 'should associate artifact.');
            assert.strictEqual(getValidationTelemetry(testRunner.stdout).length, 0, 'should not report a valid artifact name');
        });

        it('reports invalid artifact names without rejecting them when only telemetry is enabled', async () => {
            const testPath: string = path.join(__dirname, 'L0ReportsInvalidArtifactNameWithoutValidation.js');
            const testRunner = new MockTestRunner(testPath);

            await testRunner.runAsync();

            assert(testRunner.succeeded, 'task should keep its existing behavior');
            assert(testRunner.stdout.indexOf('test stdout from robocopy (nested target)') >= 0, 'should still copy files');
            const events = getValidationTelemetry(testRunner.stdout);
            assert.strictEqual(events.length, 1, 'should report the invalid artifact name once');
            assert.deepStrictEqual(events[0], {
                TaskName: 'PublishBuildArtifacts@1',
                Outcome: 'Invalid',
                InvalidCharacters: '/',
                EnforcementEnabled: 'False',
                PlanId: 'plan-id',
                JobId: 'job-id'
            });
        });

        it('reports and rejects invalid artifact names when validation and telemetry are enabled', async () => {
            const testPath: string = path.join(__dirname, 'L0ReportsAndRejectsInvalidArtifactName.js');
            const testRunner = new MockTestRunner(testPath);

            await testRunner.runAsync();

            assert(testRunner.failed, 'task should reject the artifact name');
            assert(testRunner.invokedToolCount === 0, 'should not run robocopy');
            const events = getValidationTelemetry(testRunner.stdout);
            assert.strictEqual(events.length, 1, 'should report the invalid artifact name once');
            assert.strictEqual(events[0].InvalidCharacters, ' .');
            assert.strictEqual(events[0].EnforcementEnabled, 'True');
        });

        it('rejects dot-only artifact names when validation is enabled', async () => {
            const testPath: string = path.join(__dirname, 'L0RejectsDotOnlyArtifactName.js');
            const testRunner = new MockTestRunner(testPath);

            await testRunner.runAsync();

            assert(testRunner.failed, 'task should reject a dot-only artifact name');
            assert.strictEqual(getValidationTelemetry(testRunner.stdout).length, 0, 'should not report without the telemetry flag');
            assert(testRunner.stdout.indexOf('Invalid artifact name') >= 0, 'should report the invalid artifact name');
            assert(testRunner.stdout.indexOf('##vso[artifact.associate') < 0, 'should not associate an artifact');
            assert(testRunner.invokedToolCount === 0, 'should not run robocopy');
        });

        it('rejects path separators in artifact names when validation is enabled', async () => {
            const testPath: string = path.join(__dirname, 'L0RejectsPathSeparatorInArtifactName.js');
            const testRunner = new MockTestRunner(testPath);

            await testRunner.runAsync();

            assert(testRunner.failed, 'task should reject a path-like artifact name');
            assert(testRunner.stdout.indexOf('Invalid artifact name') >= 0, 'should report the invalid artifact name');
            assert(testRunner.stdout.indexOf('##vso[artifact.associate') < 0, 'should not associate an artifact');
            assert(testRunner.invokedToolCount === 0, 'should not run robocopy');
        });
    } else {
        it('fails to create filepath artifact', async () => {
            const testPath: string = path.join(__dirname, 'L0FailsToCreateFilepathArtifact.js');
            const testRunner = new MockTestRunner(testPath);

            await testRunner.runAsync();

            assert(testRunner.stdout.match(/loc_mock_ErrorFileShareLinux/), 'should have written error message');
            assert(testRunner.failed, 'task should have succeeded');
            assert(testRunner.stdout.indexOf('##vso[artifact.associate') < 0, 'should not associate artifact.');
        });
    }

    it('fails if PathtoPublish not set', async () => {
        const testPath: string = path.join(__dirname, 'L0FailsIfPathToPublishNotSet.js');
        const testRunner = new MockTestRunner(testPath);

        await testRunner.runAsync();

        assert(testRunner.stdOutContained('Input required: PathtoPublish'));
        assert(testRunner.failed, 'task should have failed');
        assert(testRunner.invokedToolCount === 0, 'should exit before running PublishBuildArtifacts');
    });

    it('fails if ArtifactName not set', async () => {
        const testPath: string = path.join(__dirname, 'L0FailsIfArtifactNameNotSet.js');
        const testRunner = new MockTestRunner(testPath);

        await testRunner.runAsync();

        assert(testRunner.stdOutContained('Input required: ArtifactName'));
        assert(testRunner.failed, 'task should have failed');
        assert(testRunner.invokedToolCount === 0, 'should exit before running PublishBuildArtifacts');
    });

    it('fails if ArtifactType not set', async () => {
        const testPath: string = path.join(__dirname, 'L0FailsIfArtifactTypeNotSet.js');
        const testRunner = new MockTestRunner(testPath);

        await testRunner.runAsync();

        assert(testRunner.stdOutContained('Input required: ArtifactType'));
        assert(testRunner.failed, 'task should have failed');
        assert(testRunner.invokedToolCount === 0, 'should exit before running PublishBuildArtifacts');
    });

    it('fails if PathtoPublish not found', async () => {
        const testPath: string = path.join(__dirname, 'L0FailsIfPathToPublishNotFound.js');
        const testRunner = new MockTestRunner(testPath);

        await testRunner.runAsync();

        assert(testRunner.failed, 'should have failed');
        const expectedErr = 'Not found /bin/notexist';
        assert(testRunner.stdOutContained(expectedErr), 'should have said: ' + expectedErr);
        assert(testRunner.invokedToolCount === 0, 'should exit before running PublishBuildArtifacts');
    });

    const containerValidationScenarios = [
        { title: 'rejects invalid names before creating tar', name: 'nested/drop', storeAsTar: true, validation: true, telemetry: false, plusWorkaround: false, rejected: true, events: 0 },
        { title: 'reports and rejects invalid names before creating tar', name: 'nested/drop', storeAsTar: true, validation: true, telemetry: true, plusWorkaround: false, rejected: true, events: 1 },
        { title: 'keeps tar creation enabled with telemetry only', name: 'nested/drop', storeAsTar: true, validation: false, telemetry: true, plusWorkaround: false, rejected: false, events: 1 },
        { title: 'keeps tar creation enabled with both flags disabled', name: 'nested/drop', storeAsTar: true, validation: false, telemetry: false, plusWorkaround: false, rejected: false, events: 0 },
        { title: 'validates the name after the plus-sign workaround', name: '+++', storeAsTar: true, validation: true, telemetry: true, plusWorkaround: true, rejected: true, events: 1 },
        { title: 'allows valid names with tar validation enabled', name: 'drop', storeAsTar: true, validation: true, telemetry: true, plusWorkaround: false, rejected: false, events: 0 },
        { title: 'does not apply task-side name validation to non-tar Container uploads', name: 'nested/drop', storeAsTar: false, validation: true, telemetry: true, plusWorkaround: false, rejected: false, events: 0 }
    ];

    for (const scenario of containerValidationScenarios) {
        it(scenario.title, async () => {
            const previousScenario = process.env['PUBLISH_ARTIFACT_VALIDATION_SCENARIO'];
            process.env['PUBLISH_ARTIFACT_VALIDATION_SCENARIO'] = JSON.stringify(scenario);
            const testRunner = new MockTestRunner(path.join(__dirname, 'L0ValidateContainerArtifactName.js'));
            try {
                await testRunner.runAsync();
            } finally {
                if (previousScenario === undefined) {
                    delete process.env['PUBLISH_ARTIFACT_VALIDATION_SCENARIO'];
                } else {
                    process.env['PUBLISH_ARTIFACT_VALIDATION_SCENARIO'] = previousScenario;
                }
            }

            assert.strictEqual(testRunner.stderr, '', testRunner.stderr);
            assert.strictEqual(testRunner.failed, scenario.rejected, testRunner.stdout);
            assert.strictEqual(testRunner.succeeded, !scenario.rejected, testRunner.stdout);
            assert.strictEqual(testRunner.invokedToolCount, scenario.storeAsTar && !scenario.rejected ? 1 : 0, 'tar must only run after validation permits it');
            assert.strictEqual(testRunner.stdOutContained('##vso[artifact.upload'), !scenario.rejected, 'only permitted artifacts should be uploaded');
            const events = getValidationTelemetry(testRunner.stdout);
            assert.strictEqual(events.length, scenario.events);
            if (scenario.rejected) {
                assert(testRunner.stdOutContained('Invalid artifact name'), 'should fail on name validation before invoking tar');
            }
            if (events.length) {
                assert.strictEqual(events[0].InvalidCharacters, scenario.plusWorkaround ? ' ' : '/');
                assert.strictEqual(events[0].EnforcementEnabled, scenario.validation ? 'True' : 'False');
            }
        });
    }

    it('Add a single file to tar before uploading', async () => {
        const testPath: string = path.join(__dirname, 'L0StoreFileAsTar.js');
        const testRunner = new MockTestRunner(testPath);

        await testRunner.runAsync();

        assert(testRunner.stderr.length === 0, 'should not have written to stderr. error: ' + testRunner.stderr);
        assert(testRunner.succeeded, 'task should have succeeded');
        assert(testRunner.stdOutContained('test stdout from tar: added file to archive'), 'should have run tar');
        const artifactPath: string = path.join(process.cwd(), 'drop.tar');
        assert(testRunner.stdOutContained(`##vso[artifact.upload artifacttype=container;artifactname=drop;containerfolder=drop;localpath=${artifactPath};]${artifactPath}`));
    });

    it('Add a folder to tar before uploading', async () => {
        const testPath: string = path.join(__dirname, 'L0StoreFolderAsTar.js');
        const testRunner = new MockTestRunner(testPath);

        await testRunner.runAsync();

        assert(testRunner.stderr.length === 0, 'should not have written to stderr. error: ' + testRunner.stderr);
        assert(testRunner.succeeded, 'task should have succeeded');
        assert(testRunner.stdOutContained('test stdout from tar: added folder to archive'), 'should have run tar');
        const artifactPath: string = path.join(process.cwd(), 'drop.tar');
        assert(testRunner.stdOutContained(`##vso[artifact.upload artifacttype=container;artifactname=drop;containerfolder=drop;localpath=${artifactPath};]${artifactPath}`));
    });
});
