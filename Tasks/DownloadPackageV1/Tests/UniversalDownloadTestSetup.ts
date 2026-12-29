import * as assert from 'assert';
import * as mocker from 'azure-pipelines-task-lib/lib-mocker';
import { writeExternalOutput } from 'azure-pipelines-task-lib/externaloutput';
import type { ExternalOutputOptions } from 'azure-pipelines-task-lib';
import { Writable } from 'stream';
import { format } from 'util';

interface Scenario {
    version: string;
    packageName: string;
    feedId: string;
    projectId: string;
    downloadPath: string;
    filterPattern: string;
    verbosity: string;
    exitCode: number;
}

const scenario: Scenario = JSON.parse(process.argv[2]);
const serviceUri = 'https://example.invalid';
const accessToken = 'test-token';
const packageId = 'package-id';
const messages: { [key: string]: string } = {
    Info_Downloading: 'Downloading package: %s, version: %s using feed id: %s, project: %s',
    Error_UnexpectedErrorArtifactToolDownload: 'ArtifactTool exit %s: %s'
};
const results: { result: string; message: string }[] = [];
let output = '';
let diagnosticCount = 0;
let invocationCount = 0;
const destination = new Writable({
    write(chunk, _encoding, callback) {
        output += chunk.toString();
        callback();
    }
});

mocker.enable({ warnOnUnregistered: false });
mocker.registerMock('azure-pipelines-task-lib', {
    getEndpointUrl: () => serviceUri,
    getInput: () => 'false',
    getVariable: (name: string) => name === 'Packaging.ArtifactTool.Verbosity' ? scenario.verbosity : undefined,
    loc: (key: string, ...args: string[]) => messages[key] ? format(messages[key], ...args) : key,
    debug: () => {},
    TaskResult: { Failed: 'Failed' },
    setResult: (result: string, message: string) => results.push({ result, message }),
    writeExternalOutput: (message: string, options: ExternalOutputOptions) => {
        assert.deepStrictEqual(options, { source: 'repository', vsoCommandMode: 'blockOnly' });
        diagnosticCount++;
        writeExternalOutput(message, { ...options, destination });
    }
});
mocker.registerMock('azure-pipelines-tasks-packaging-common/locationUtilities', {
    getSystemAccessToken: () => accessToken,
    getBlobstoreUriFromBaseServiceUri: async () => serviceUri,
    getFeedUriFromBaseServiceUri: async () => serviceUri
});
mocker.registerMock('azure-pipelines-tasks-packaging-common/universal/ArtifactToolUtilities', {
    getArtifactToolFromService: async () => 'artifacttool',
    getPackageNameFromId: async (uri: string, token: string, project: string, feed: string, id: string) => {
        assert.strictEqual(uri, serviceUri);
        assert.strictEqual(token, accessToken);
        assert.strictEqual(project, scenario.projectId);
        assert.strictEqual(feed, scenario.feedId);
        assert.strictEqual(id, packageId);
        return scenario.packageName;
    }
});
mocker.registerMock('azure-pipelines-tasks-packaging-common/universal/ArtifactToolRunner', {
    getOptions: () => ({ env: {} }),
    runArtifactTool: (tool: string, command: string[], options: { env: { UNIVERSAL_DOWNLOAD_PAT: string } }) => {
        assert.strictEqual(tool, 'artifacttool');
        assert.strictEqual(options.env.UNIVERSAL_DOWNLOAD_PAT, accessToken);
        assert.strictEqual(diagnosticCount, 1);
        assert.strictEqual(output.includes('##vso['), false);
        const expectedCommand = [
            'universal', 'download', '--feed', scenario.feedId, '--service', serviceUri,
            '--package-name', scenario.packageName, '--package-version', scenario.version,
            '--path', scenario.downloadPath, '--patvar', 'UNIVERSAL_DOWNLOAD_PAT',
            '--verbosity', scenario.verbosity || 'Error', '--filter', scenario.filterPattern
        ];
        if (scenario.projectId) {
            expectedCommand.push('--project', scenario.projectId);
        }
        assert.deepStrictEqual(command, expectedCommand);
        invocationCount++;
        return { code: scenario.exitCode, stderr: 'controlled tool failure' };
    }
});
mocker.registerMock('azure-pipelines-tasks-utility-common/telemetry', {
    emitTelemetry: () => {},
    logResult: () => {}
});

async function run(): Promise<void> {
    const download = await import('../universal');
    await download.downloadUniversalPackage(
        scenario.downloadPath, scenario.projectId, scenario.feedId, packageId,
        scenario.version, scenario.filterPattern, operation => operation());
    assert.strictEqual(invocationCount, 1);
    assert.strictEqual(diagnosticCount, 1);
    const expectedOutput = format(messages.Info_Downloading + '\n',
        scenario.packageName, scenario.version, scenario.feedId, scenario.projectId)
        .split('##vso[').join('##_vso[');
    assert.strictEqual(output, expectedOutput);
    assert.deepStrictEqual(results, scenario.exitCode === 0 ? [] : [{
        result: 'Failed',
        message: 'ArtifactTool exit 1: controlled tool failure'
    }]);
}

run().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
