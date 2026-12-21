import assert = require('assert');
import path = require('path');
import * as ttm from 'azure-pipelines-task-lib/mock-test';

type LoginAuthentication = 'secret' | 'certificate' | 'identity' | 'federation' | 'python' | 'fallback' | 'azureDevOps';

export interface LoginOutputScenario {
    authentication: LoginAuthentication;
    blocking?: boolean;
    visible: boolean;
    fail?: boolean;
}

async function runScenario(scenario: LoginOutputScenario): Promise<void> {
    const variable = 'AZURECLI_LOGIN_OUTPUT_TEST_SCENARIO';
    const previous = process.env[variable];
    process.env[variable] = JSON.stringify(scenario);
    try {
        const runner = new ttm.MockTestRunner(path.join(__dirname, 'L0LoginOutput_task.js'));
        await runner.runAsync();
        assert.strictEqual(runner.succeeded, !scenario.fail, runner.stdout + runner.stderr);
        assert(runner.stdout.includes('normal account name '), 'ordinary login output must remain visible');
        assert(runner.stderr.includes('normal login diagnostic '), 'stderr diagnostics must remain visible');
        const rawStdout = 'normal account name ##vso[task.debug]login-stdout-marker';
        const rawStderr = 'normal login diagnostic ##vso[task.debug]login-stderr-marker';
        assert.strictEqual(runner.stdout.split(/\r?\n/).includes(rawStdout), !scenario.blocking,
            'login stdout must follow the shared feature flag');
        assert.strictEqual(runner.stderr.includes(rawStderr), !scenario.blocking,
            'login stderr must follow the shared feature flag');
        assert(runner.stdout.includes('LOGIN_OUTPUT_OPTIONS_VERIFIED'), 'must exercise a filtered login invocation');
        assert.strictEqual(runner.stdout.includes('##vso[task.debug]user-script-marker'), !scenario.fail,
            'successful login must preserve user script logging commands');
        if (scenario.fail) {
            assert(runner.errorIssues.length > 0, 'login failures must remain task failures with diagnostics');
        }
    } finally {
        if (previous === undefined) {
            delete process.env[variable];
        } else {
            process.env[variable] = previous;
        }
    }
}

export function runLoginOutputTests(includeAzureDevOps = false): void {
    describe('Login output handling', () => {
        const authentications: LoginAuthentication[] = [
            'secret', 'certificate', 'identity', 'federation', 'python', 'fallback'
        ];
        if (includeAzureDevOps) {
            authentications.push('azureDevOps');
        }
        for (const authentication of authentications) {
            for (const blocking of [true, false, undefined]) {
                it(`handles ${authentication} login with blocking ${blocking === undefined ? 'unset' : blocking}`, async () => {
                    for (const visible of [true, false]) {
                        await runScenario({ authentication, blocking, visible });
                    }
                });
            }
        }
        it('preserves login failures when blocking is enabled or disabled', async () => {
            for (const blocking of [true, false]) {
                await runScenario({ authentication: 'secret', blocking, visible: true, fail: true });
                if (includeAzureDevOps) {
                    await runScenario({ authentication: 'azureDevOps', blocking, visible: true, fail: true });
                }
            }
        });
    });
}
