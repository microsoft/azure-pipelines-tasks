import * as assert from 'assert';
import * as path from 'path';
import * as mocker from 'azure-pipelines-task-lib/lib-mocker';
import * as tl from 'azure-pipelines-task-lib/task';
import { Writable } from 'stream';
import { format } from 'util';
import type { ExternalOutputOptions } from 'azure-pipelines-task-lib/task';

const mode = process.argv[2];
const marker = 'configuration-value-marker\nsecond-line';
const failure = new Error('Configuration patch failed');
const properties = {
    appCommandLine: { value: marker },
    linuxFxVersion: 'NODE|22-lts',
    alwaysOn: { value: false },
    numberOfWorkers: { value: 0 },
    defaultDocuments: { value: null }
};
const patches: object[] = [];
const diagnostics: string[] = [];
let externalOutput = '';
let externalOutputCount = 0;
const destination = new Writable({
    write(chunk, _encoding, callback) {
        externalOutput += chunk.toString();
        callback();
    }
});

tl.setResourcePath(path.join(__dirname, '..', 'task.json'));
mocker.enable({ warnOnUnregistered: false });
mocker.registerMock('azure-pipelines-task-lib/task', {
    ...tl,
    debug: (message: string) => diagnostics.push(message),
    writeExternalOutput: (message: string, options: ExternalOutputOptions) => {
        assert.deepStrictEqual(options, { source: 'remote', vsoCommandMode: 'blockOnly' });
        externalOutputCount++;
        tl.writeExternalOutput(message, { ...options, destination });
    }
});
mocker.registerMock('azure-pipelines-tasks-azure-arm-rest/azure-arm-app-service', {
    AzureAppService: class {
        async patchConfiguration(payload: object): Promise<void> {
            patches.push(payload);
            if (mode === 'failure') {
                throw failure;
            }
        }
        async getConfiguration(): Promise<object> {
            return { properties: { linuxFxVersion: 'NODE|22-lts', appCommandLine: 'existing-startup' } };
        }
    }
});
mocker.registerMock('azure-pipelines-tasks-azure-arm-rest/azureAppServiceUtility', {});
mocker.registerMock('azure-pipelines-tasks-azure-arm-rest/azure-arm-app-service-kudu', {});
mocker.registerMock('azure-pipelines-tasks-azure-arm-rest/webClient', {});

async function run(): Promise<void> {
    const { AzureAppServiceUtility } = await import('../operations/AzureAppServiceUtility');
    const { AzureAppService } = await import('azure-pipelines-tasks-azure-arm-rest/azure-arm-app-service');
    const utility = new AzureAppServiceUtility(new AzureAppService(null, 'resource-group', 'app'));
    const originalLog = console.log;
    console.log = (...args: unknown[]) => diagnostics.push(format(...args));
    try {
        if (mode === 'startup' || mode === 'no-op') {
            await utility.updateStartupCommandAndRuntimeStack('', mode === 'startup' ? marker : '');
        } else if (mode === 'failure') {
            await assert.rejects(utility.updateConfigurationSettings(properties), error => error === failure);
        } else {
            await utility.updateConfigurationSettings(properties);
        }
    } finally {
        console.log = originalLog;
    }

    if (mode === 'no-op') {
        assert.deepStrictEqual(patches, []);
        assert.strictEqual(externalOutputCount, 0);
        return;
    }

    assert.strictEqual(patches.length, 1);
    if (mode === 'startup') {
        assert.deepStrictEqual(patches[0], {
            properties: { linuxFxVersion: 'NODE|22-lts', appCommandLine: marker }
        });
    } else {
        assert.deepStrictEqual(patches[0], { properties: {
            appCommandLine: marker, linuxFxVersion: 'NODE|22-lts', alwaysOn: false,
            numberOfWorkers: 0, defaultDocuments: null
        } });
        assert.strictEqual(patches[0]['properties'], properties, 'The original configuration object must be patched');
    }
    assert.strictEqual(externalOutputCount, 1);
    assert.strictEqual(externalOutput, tl.loc('UpdatingAppServiceConfiguration') + '\n');
    assert.strictEqual((externalOutput + diagnostics.join('\n')).indexOf(marker), -1);
    assert.deepStrictEqual(diagnostics,
        mode === 'failure' ? [] : [tl.loc('UpdatedAppServiceConfigurationSettings')]);
}

run().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
