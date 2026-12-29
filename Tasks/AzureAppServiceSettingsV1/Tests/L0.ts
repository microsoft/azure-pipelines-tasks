import * as assert from 'assert';
import * as ttm from 'azure-pipelines-task-lib/mock-test';
import path = require('path');

const fallbackFlagEnv = 'DISTRIBUTEDTASK_TASKS_USEAZUREAPPSERVICESETTINGSOUTPUTSANITIZATIONFALLBACK';
const appNameEnv = 'APPSERVICESETTINGS_TEST_APP_NAME';

const marker = ['#', '#', 'vso['].join('');
const command = 'task.setvariable variable=SYNTHETIC_TEST_MARKER]synthetic-value';

async function runWithAppName(fallback: string | undefined, appName: string): Promise<ttm.MockTestRunner> {
    const settings: { [name: string]: string | undefined } = {
        [fallbackFlagEnv]: fallback,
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

    const appName = `app\n${marker}${command}`;
    const liveMarker = new RegExp(`^${marker.replace('[', '\\[')}task\\.setvariable variable=SYNTHETIC_TEST_MARKER`, 'm');

    for (const fallback of [undefined, 'false']) {
        it(`filters the app name in task output with fallback=${fallback}`, async () => {
            const runner = await runWithAppName(fallback, appName);
            assert(runner.stdOutContained(`#${'#'}_vso[${command}`), `Expected filtered output. STDOUT: ${runner.stdout}`);
            assert(!liveMarker.test(runner.stdout), `Unexpected unfiltered output. STDOUT: ${runner.stdout}`);
        });
    }

    it('writes the previous output when the fallback flag is on', async () => {
        const runner = await runWithAppName('true', appName);
        assert(liveMarker.test(runner.stdout), `Fallback should restore the previous output. STDOUT: ${runner.stdout}`);
    });

    it('keeps ordinary app names unchanged', async () => {
        const runner = await runWithAppName(undefined, 'my-web-app-01');
        assert(runner.stdOutContained('loc_mock_GotconnectiondetailsforazureRMWebApp0 my-web-app-01'),
            `Expected unchanged app name. STDOUT: ${runner.stdout}`);
    });
});
