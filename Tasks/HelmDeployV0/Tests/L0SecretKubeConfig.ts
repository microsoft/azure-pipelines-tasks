import assert = require('assert');
import fs = require('fs');
import os = require('os');
import path = require('path');

import * as ttm from 'azure-pipelines-task-lib/mock-test';

import * as shared from './TestShared';

describe('HelmDeployV0 secret KUBECONFIG variable', function () {
    this.timeout(30000);

    const featureEnv = 'DISTRIBUTEDTASK_TASKS_KUBERNETES_DISABLESECRETKUBECONFIGCHECK';
    const secretEnv = 'SECRET_KUBECONFIG';
    const ignoredWarning = 'loc_mock_SecretKubeConfigVariableIgnored';
    const missingKubeConfigError = 'KUBECONFIG kube configuration file path must be set';
    const testEnv = [
        featureEnv,
        secretEnv,
        'KUBECONFIG',
        'HOME',
        shared.TestEnvVars.connectionType,
        shared.TestEnvVars.command,
        shared.TestEnvVars.chartType,
        shared.TestEnvVars.chartName,
        shared.TestEnvVars.releaseName,
        shared.TestEnvVars.publishPipelineMetadata,
        shared.isHelmV3orHigher
    ];
    let savedEnv: { [key: string]: string | undefined };
    let tempDir: string;
    let secretKubeConfigPath: string;

    beforeEach(() => {
        savedEnv = {};
        testEnv.forEach(key => {
            savedEnv[key] = process.env[key];
            delete process.env[key];
        });
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'helmdeployv0-'));
        secretKubeConfigPath = path.join(tempDir, 'secret-kubeconfig');
        fs.writeFileSync(secretKubeConfigPath, 'apiVersion: v1');
        // HOME has no .kube/config, so the task cannot fall back to a default kubeconfig file.
        process.env.HOME = tempDir;
        process.env[secretEnv] = secretKubeConfigPath;
    });

    afterEach(() => {
        testEnv.forEach(key => {
            if (savedEnv[key] === undefined) {
                delete process.env[key];
            } else {
                process.env[key] = savedEnv[key];
            }
        });
        fs.rmSync(tempDir, { recursive: true, force: true });
    });

    async function runTask(connectionType: string, command: string): Promise<ttm.MockTestRunner> {
        process.env[shared.TestEnvVars.connectionType] = connectionType;
        process.env[shared.TestEnvVars.command] = command;
        process.env[shared.TestEnvVars.chartType] = shared.ChartTypes.Name;
        process.env[shared.TestEnvVars.chartName] = shared.testChartName;
        process.env[shared.TestEnvVars.releaseName] = shared.testReleaseName;
        process.env[shared.TestEnvVars.publishPipelineMetadata] = 'false';
        process.env[shared.isHelmV3orHigher] = 'true';

        const tr = new ttm.MockTestRunner(path.join(__dirname, 'TestSetup.js'));
        await tr.runAsync();
        return tr;
    }

    it('ignores a secret KUBECONFIG variable for install without a service connection', async function () {
        const tr = await runTask(shared.ConnectionTypes.None, shared.Commands.install);

        assert.ok(tr.stdout.indexOf(ignoredWarning) !== -1, 'a warning about the ignored secret variable should be logged');
        assert.ok(tr.stdout.indexOf(missingKubeConfigError) !== -1, 'the secret variable value must not be used as the kubeconfig path');
        assert.ok(tr.stdout.indexOf('"secretKubeConfigVariable":true') !== -1, 'telemetry should report the secret variable');
    });

    it('uses a secret KUBECONFIG variable when Kubernetes.DisableSecretKubeConfigCheck is enabled', async function () {
        process.env[featureEnv] = 'true';

        const tr = await runTask(shared.ConnectionTypes.None, shared.Commands.install);

        assert.strictEqual(tr.stdout.indexOf(ignoredWarning), -1, 'no warning should be logged when the check is disabled');
        assert.strictEqual(tr.stdout.indexOf(missingKubeConfigError), -1, 'the secret variable value should be used as the kubeconfig path');
    });

    it('does not delete the file referenced by a secret KUBECONFIG variable on logout', async function () {
        const tr = await runTask(shared.ConnectionTypes.KubernetesServiceConnection, 'logout');

        assert.ok(tr.stdout.indexOf(ignoredWarning) !== -1, 'a warning about the ignored secret variable should be logged');
        assert.ok(fs.existsSync(secretKubeConfigPath), 'the file referenced by the secret variable must not be deleted');
    });
});
