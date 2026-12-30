import tmrm = require('azure-pipelines-task-lib/mock-run');
import path = require('path');

delete process.env['DISTRIBUTEDTASK_TASKS_ENABLEVSOCOMMANDBLOCKINGRMTASKS'];

const taskPath = path.join(__dirname, '..', 'main.js');
const tr: tmrm.TaskMockRunner = new tmrm.TaskMockRunner(taskPath);

tr.setInput('buildType', 'current');
tr.setInput('downloadType', 'single');
tr.setInput('artifactName', 'drop');
tr.setInput('downloadPath', path.join(__dirname, 'vso-mode-telemetry-out'));
tr.setInput('cleanDestinationFolder', 'false');
tr.setInput('checkDownloadedFiles', 'false');
tr.setInput('extractTars', 'false');

process.env['SYSTEM_TEAMPROJECTID'] = 'project-id';
process.env['BUILD_BUILDID'] = '42';
process.env['SYSTEM_TEAMFOUNDATIONCOLLECTIONURI'] = 'https://example.org/collection/';
process.env['ENDPOINT_AUTH_PARAMETER_SYSTEMVSSCONNECTION_ACCESSTOKEN'] = 'token';

class FakeBuildApi {
    getArtifact(): Promise<any> {
        return Promise.resolve({ name: 'drop', resource: { type: 'Container', data: '#/1/drop' } });
    }
}

class FakeWebApi {
    constructor(url: string, handler: any) { }
    getBuildApi(): Promise<any> {
        return Promise.resolve(new FakeBuildApi());
    }
}

tr.registerMock('azure-devops-node-api/WebApi', {
    WebApi: FakeWebApi,
    getHandlerFromToken: () => ({})
});

tr.registerMock('./DownloadHandlers/DownloadHandlerContainer', {
    DownloadHandlerContainer: class {
        config: any;
        constructor(config: any) {
            this.config = config;
        }
        downloadResources(): Promise<any> {
            console.log('CAPTURED_VSO_COMMAND_MODE=' + this.config.downloaderOptions.vsoCommandMode);
            return Promise.resolve([]);
        }
    }
});

tr.run();
