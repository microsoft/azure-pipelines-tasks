import * as assert from 'assert';
import * as ttm from 'azure-pipelines-task-lib/mock-test';
import path = require('path');

import { sanitizeForLoggingCommand } from '../sanitize';

const featureFlagEnv = 'DISTRIBUTEDTASK_TASKS_AZUREAPPSERVICESETTINGSDISABLESANITIZELOGOUTPUT';
const appNameEnv = 'APPSERVICESETTINGS_TEST_APP_NAME';

async function runWithAppName(feature: string | undefined, appName: string): Promise<ttm.MockTestRunner> {
    const settings: { [name: string]: string | undefined } = {
        [featureFlagEnv]: feature,
        [appNameEnv]: appName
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
        const runner = new ttm.MockTestRunner(path.join(__dirname, 'AppNameLoggingTest.js'));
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

describe('AzureAppServiceSettingsV1 Suite', function () {
    this.timeout(60000);

    describe('sanitizeForLoggingCommand', () => {
        it('neutralizes ##vso[ markers regardless of case or repeated #', () => {
            assert.strictEqual(sanitizeForLoggingCommand('app##vso[task.setvariable variable=X]1'), 'app#vso[task.setvariable variable=X]1');
            assert.strictEqual(sanitizeForLoggingCommand('app####VsO[task.complete]x'), 'app#vso[task.complete]x');
        });

        it('neutralizes formatting command markers', () => {
            assert.strictEqual(sanitizeForLoggingCommand('##[warning]a ##[section]b'), '#[warning]a #[section]b');
        });

        it('collapses newlines so a payload cannot start a new line', () => {
            assert.strictEqual(sanitizeForLoggingCommand('app\r\n##vso[task.setvariable variable=X]1'), 'app #vso[task.setvariable variable=X]1');
        });

        it('leaves ordinary app names unchanged', () => {
            assert.strictEqual(sanitizeForLoggingCommand('my-web-app-01'), 'my-web-app-01');
        });
    });

    describe('appName logging', () => {
        const malicious = 'app\n##vso[task.setvariable variable=INJECTED]pwned';
        const liveCommand = /^##vso\[task\.setvariable variable=INJECTED/im;

        for (const feature of [undefined, 'false']) {
            it(`sanitizes a queue-time appName with flag=${feature}`, async () => {
                const runner = await runWithAppName(feature, malicious);
                assert(runner.stdOutContained('loc_mock_GotconnectiondetailsforazureRMWebApp0 app #vso[task.setvariable variable=INJECTED]pwned'),
                    `Expected sanitized app name in output. STDOUT: ${runner.stdout}`);
                assert(!liveCommand.test(runner.stdout), `Output must not contain a live logging command. STDOUT: ${runner.stdout}`);
            });
        }

        it('logs the raw appName when the rollback flag is true', async () => {
            const runner = await runWithAppName('true', malicious);
            assert(liveCommand.test(runner.stdout), `Rollback flag should restore the pre-fix output. STDOUT: ${runner.stdout}`);
        });

        it('preserves ordinary app names by default', async () => {
            const runner = await runWithAppName(undefined, 'my-web-app-01');
            assert(runner.stdOutContained('loc_mock_GotconnectiondetailsforazureRMWebApp0 my-web-app-01'),
                `Expected unchanged app name in output. STDOUT: ${runner.stdout}`);
        });
    });
});