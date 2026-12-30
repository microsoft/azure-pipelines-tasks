import * as assert from 'assert';
import * as mocker from 'azure-pipelines-task-lib/lib-mocker';

// How many times the delete has to be tried before app_offline.htm is really gone
const succeedsOnAttempt = Number(process.argv[2]);
let deleteCount = 0;
let sleepCount = 0;

mocker.enable({ warnOnUnregistered: false });
mocker.registerMock('azure-pipelines-task-lib/task', {
    stats: () => ({ isDirectory: () => false }),
    loc: (key: string) => key,
    debug: () => {},
    error: () => {},
    writeFile: () => {},
    getVariable: () => '/tmp',
    getPipelineFeature: () => false,
    writeExternalOutput: () => {}
});
mocker.registerMock('azure-pipelines-tasks-azure-arm-rest/azure-arm-app-service-kudu', {
    Kudu: class {
        async uploadFile(): Promise<void> {}
        async extractZIP(): Promise<void> {}
        // Like the real client, a failed delete that Kudu answers with 404 does not throw
        async deleteFile(physicalPath: string, fileName: string): Promise<void> {
            assert.strictEqual(fileName, 'app_offline.htm');
            deleteCount++;
        }
        async getFileContent(): Promise<string> {
            return deleteCount >= succeedsOnAttempt ? null : '<h1>App Service is offline.</h1>';
        }
    }
});
mocker.registerMock('azure-pipelines-tasks-webdeployment-common/utility', {});
mocker.registerMock('azure-pipelines-tasks-webdeployment-common/utility.js', {});
mocker.registerMock('azure-pipelines-tasks-webdeployment-common/ziputility', {});
mocker.registerMock('azure-pipelines-tasks-webdeployment-common/ziputility.js', {});
mocker.registerMock('azure-pipelines-tasks-webdeployment-common/packageUtility', { PackageType: {} });
mocker.registerMock('azure-pipelines-tasks-azure-arm-rest/webClient', {
    sleepFor: async () => { sleepCount++; }
});

async function run(): Promise<void> {
    const { KuduServiceUtility } = await import('../operations/KuduServiceUtility');
    const { Kudu } = await import('azure-pipelines-tasks-azure-arm-rest/azure-arm-app-service-kudu');
    const utility = new KuduServiceUtility(new Kudu('https://example.invalid', 'unused'));
    let failure = '';
    try {
        await utility.deployWebPackage('/tmp/site.zip', '/site/wwwroot', '/', true);
    }
    catch (error) {
        failure = error.message;
    }
    // One of the sleeps is the wait for app_offline to take effect before the deployment
    console.log(JSON.stringify({ deleteCount, retryWaits: sleepCount - 1, failure }));
}

run().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
