import * as assert from 'assert';
import * as ttm from 'azure-pipelines-task-lib/mock-test';
import path = require('path');

import { sanitizeForLoggingCommand } from '../operations/sanitize';

const featureFlagEnv = 'DISTRIBUTEDTASK_TASKS_AZUREFUNCTIONAPPDISABLESANITIZELOGOUTPUT';
const resourceNameEnv = 'APPINSIGHTS_TEST_RESOURCE_NAME';
const annotationFailEnv = 'APPINSIGHTS_TEST_ANNOTATION_FAIL';

async function runReleaseAnnotation(feature: string | undefined, resourceName: string, annotationFails: boolean = false): Promise<ttm.MockTestRunner> {
    const settings: { [name: string]: string | undefined } = {
        [featureFlagEnv]: feature,
        [resourceNameEnv]: resourceName,
        [annotationFailEnv]: annotationFails ? 'true' : undefined
    };
    const originalValues = Object.keys(settings).map(name => [name, process.env[name]]);
    try {
        for (const name of Object.keys(settings)) {
            if (settings[name] === undefined) {
                delete process.env[name];
            } else {
                process.env[name] = settings[name];
            }
        }
        const runner = new ttm.MockTestRunner(path.join(__dirname, 'ReleaseAnnotationTests.js'));
        await runner.runAsync();
        return runner;
    } finally {
        for (const [name, value] of originalValues) {
            if (value === undefined) {
                delete process.env[name];
            } else {
                process.env[name] = value;
            }
        }
    }
}

describe('Sanitize logging commands', function () {
    this.timeout(180000);

    it('neutralizes ##vso[ markers', () => {
        assert.strictEqual(sanitizeForLoggingCommand('ai##vso[task.setvariable variable=X]1'), 'ai#vso[task.setvariable variable=X]1');
    });

    it('neutralizes repeated # before vso[', () => {
        assert.strictEqual(sanitizeForLoggingCommand('ai####vso[task.complete]x'), 'ai#vso[task.complete]x');
    });

    it('neutralizes mixed-case vso markers', () => {
        assert.strictEqual(sanitizeForLoggingCommand('##VsO[task.setvariable variable=X]1'), '#vso[task.setvariable variable=X]1');
    });

    it('neutralizes formatting command markers', () => {
        assert.strictEqual(sanitizeForLoggingCommand('##[warning]a ##[section]b'), '#[warning]a #[section]b');
    });

    it('collapses newlines so a payload cannot start a new line', () => {
        assert.strictEqual(sanitizeForLoggingCommand('ai\r\n##vso[task.setvariable variable=X]1'), 'ai #vso[task.setvariable variable=X]1');
    });

    it('leaves ordinary resource names unchanged', () => {
        assert.strictEqual(sanitizeForLoggingCommand('my-app-insights'), 'my-app-insights');
        assert.strictEqual(sanitizeForLoggingCommand('ai.prod_01(eastus)#1'), 'ai.prod_01(eastus)#1');
    });

    describe('Release annotation resource name logging', () => {
        const malicious = 'ai\n##vso[task.setvariable variable=INJECTED]pwned';
        const liveCommand = /##vso\[task\.setvariable variable=INJECTED/i;

        for (const feature of [undefined, 'false']) {
            it(`sanitizes the Application Insights name with flag=${feature}`, async () => {
                const runner = await runReleaseAnnotation(feature, malicious);
                assert(runner.stdOutContained('loc_mock_SuccessfullyAddedReleaseAnnotation ai #vso[task.setvariable variable=INJECTED]pwned'),
                    `Expected sanitized name in output. STDOUT: ${runner.stdout}`);
                assert(!liveCommand.test(runner.stdout), 'Output must not contain a live logging command');
            });
        }

        it('logs the raw name when the rollback flag is true', async () => {
            const runner = await runReleaseAnnotation('true', malicious);
            assert(runner.stdOutContained(`loc_mock_SuccessfullyAddedReleaseAnnotation ${malicious}`),
                `Expected raw name in output. STDOUT: ${runner.stdout}`);
            assert(liveCommand.test(runner.stdout), 'Rollback flag should restore the pre-fix output');
        });

        it('preserves ordinary resource names by default', async () => {
            const runner = await runReleaseAnnotation(undefined, 'my-app-insights');
            assert(runner.stdOutContained('loc_mock_SuccessfullyAddedReleaseAnnotation my-app-insights'),
                `Expected unchanged name in output. STDOUT: ${runner.stdout}`);
        });

        for (const feature of [undefined, 'false']) {
            it(`sanitizes the annotation failure message with flag=${feature}`, async () => {
                const runner = await runReleaseAnnotation(feature, malicious, true);
                assert(runner.stdOutContained('loc_mock_FailedAddingReleaseAnnotation'),
                    `Expected failure message in output. STDOUT: ${runner.stdout}`);
                assert(runner.stdOutContained("resource 'ai #vso[task.setvariable variable=INJECTED]pwned'"),
                    `Expected sanitized name in failure message. STDOUT: ${runner.stdout}`);
                assert(!liveCommand.test(runner.stdout), 'Output must not contain a live logging command');
            });
        }

        it('logs the raw failure message when the rollback flag is true', async () => {
            const runner = await runReleaseAnnotation('true', malicious, true);
            assert(runner.stdOutContained('loc_mock_FailedAddingReleaseAnnotation'),
                `Expected failure message in output. STDOUT: ${runner.stdout}`);
            assert(liveCommand.test(runner.stdout), 'Rollback flag should restore the pre-fix output');
        });
    });
});