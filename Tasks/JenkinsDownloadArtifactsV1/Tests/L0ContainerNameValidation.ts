import assert = require('assert');
import fs = require('fs');
import os = require('os');
import path = require('path');
import * as ttm from 'azure-pipelines-task-lib/mock-test';
import { isValidContainerName } from '../AzureStorageArtifacts/ContainerNameValidator';

describe('Jenkins Azure Storage container name validation', function () {
    this.timeout(parseInt(process.env.TASK_TEST_TIMEOUT) || 30000);

    const containerNameVariable = 'JENKINS_TEST_CONTAINER_NAME';
    const validationFeatureVariable = 'DISTRIBUTEDTASK_TASKS_JENKINSDOWNLOADARTIFACTSCONTAINERNAMEVALIDATIONENABLED';
    const nameWithLoggingCommand = 'sample-ordinary\n##vso[task.setvariable variable=SAMPLE_VARIABLE;]sample-value\nsample-tail';

    let temporaryDirectory: string;
    const previousEnvironment: { [name: string]: string } = {};

    before(() => {
        temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'jenkins-container-'));
        const environment: { [name: string]: string } = {
            ENDPOINT_AUTH_ID1: '{"scheme":"UsernamePassword", "parameters": {"username": "uname", "password": "pword"}}',
            ENDPOINT_AUTH_PARAMETER_ID1_USERNAME: 'uname',
            ENDPOINT_AUTH_PARAMETER_ID1_PASSWORD: 'pword',
            AGENT_TEMPDIRECTORY: temporaryDirectory
        };
        Object.keys(environment).forEach(name => {
            previousEnvironment[name] = process.env[name];
            process.env[name] = environment[name];
        });
    });

    after(() => {
        Object.keys(previousEnvironment).forEach(name => {
            if (previousEnvironment[name] === undefined) {
                delete process.env[name];
            } else {
                process.env[name] = previousEnvironment[name];
            }
        });
        fs.rmSync(temporaryDirectory, { recursive: true, force: true });
    });

    afterEach(() => {
        delete process.env[containerNameVariable];
        delete process.env[validationFeatureVariable];
    });

    async function runAzureStorageDownload(containerName: string, enableValidation?: string): Promise<ttm.MockTestRunner> {
        process.env[containerNameVariable] = containerName;
        if (enableValidation !== undefined) {
            process.env[validationFeatureVariable] = enableValidation;
        }

        const tr = new ttm.MockTestRunner(path.join(__dirname, 'L0DownloadArtifactsFromAzureStorage.js'));
        await tr.runAsync();
        return tr;
    }

    it('accepts names that satisfy Azure container naming rules', () => {
        for (const name of ['abc', 'container1', 'a-b-c', '0container', '$root', '$web', '$logs', 'a'.repeat(63)]) {
            assert(isValidContainerName(name), name);
        }
    });

    it('rejects names that violate Azure container naming rules', () => {
        for (const name of [undefined, null, '', 'ab', 'a'.repeat(64), 'Container', '-abc', 'abc-', 'a--b', 'a_b', 'a.b', 'a b', '$other', ' abc', nameWithLoggingCommand]) {
            assert(!isValidContainerName(name), JSON.stringify(name));
        }
    });

    it('fails before logging or downloading when the container name contains a logging command', async () => {
        const tr = await runAzureStorageDownload(nameWithLoggingCommand, 'true');

        assert(tr.failed, 'task should have failed.');
        assert(tr.stdOutContained('loc_mock_InvalidAzureStorageContainerName'), tr.stdout);
        assert(!tr.stdout.split(/\r?\n/).some(line => line.startsWith('##vso[task.setvariable')), tr.stdout);
        assert(!tr.stdOutContained('loc_mock_DownloadFromAzureBlobStorage'), tr.stdout);
        assert(!tr.stdOutContained('loc_mock_ArtifactSuccessfullyDownloaded'), tr.stdout);
    });

    it('downloads artifacts for a valid container name', async () => {
        const tr = await runAzureStorageDownload('container1', 'true');

        assert(tr.succeeded, tr.stdout + tr.stderr);
        assert(tr.stdOutContained('loc_mock_DownloadFromAzureBlobStorage container1'), tr.stdout);
        assert(tr.stdOutContained('loc_mock_ArtifactSuccessfullyDownloaded'), tr.stdout);
    });

    it('skips validation when the feature is not enabled', async () => {
        const tr = await runAzureStorageDownload('Container1');

        assert(tr.succeeded, tr.stdout + tr.stderr);
        assert(!tr.stdOutContained('loc_mock_InvalidAzureStorageContainerName'), tr.stdout);
        assert(tr.stdOutContained('loc_mock_ArtifactSuccessfullyDownloaded'), tr.stdout);
    });
});