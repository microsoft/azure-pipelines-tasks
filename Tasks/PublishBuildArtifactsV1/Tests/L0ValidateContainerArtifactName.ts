import * as path from 'path';
import { TaskMockRunner } from 'azure-pipelines-task-lib/mock-run';
import * as MockToolRunner from 'azure-pipelines-task-lib/mock-toolrunner';
import { goodAnswers } from './goodAnswers';

const scenario: {
    name: string;
    storeAsTar: boolean;
    validation: boolean;
    telemetry: boolean;
    plusWorkaround: boolean;
} = JSON.parse(process.env['PUBLISH_ARTIFACT_VALIDATION_SCENARIO']);

const taskRunner = new TaskMockRunner(path.join(__dirname, '..', 'publishbuildartifacts.js'));
taskRunner.setInput('PathtoPublish', '/bin/release');
taskRunner.setInput('ArtifactName', scenario.name);
taskRunner.setInput('ArtifactType', 'Container');
taskRunner.setInput('StoreAsTar', String(scenario.storeAsTar));

process.env['DISTRIBUTEDTASK_TASKS_ENABLEARTIFACTNAMEVALIDATION'] = String(scenario.validation);
process.env['DISTRIBUTEDTASK_TASKS_ENABLEARTIFACTNAMEVALIDATIONTELEMETRY'] = String(scenario.telemetry);
process.env['AZP_TASK_FF_ENABLE_BUILDARTIFACTS_PLUS_SIGN_WORKAROUND'] = String(scenario.plusWorkaround);
process.env['AGENT_TEMPDIRECTORY'] = process.cwd();
process.env['SYSTEM_HOSTTYPE'] = 'build';

const artifactName = scenario.plusWorkaround ? scenario.name.replace(/\+/g, ' ') : scenario.name;
const archivePath = path.join(process.cwd(), `${artifactName}.tar`);
goodAnswers.exec[`path/to/tar cf ${archivePath} --directory /bin/release .`] = {
    stdout: 'test stdout from tar: validation scenario',
    stderr: '',
    code: 0
};
taskRunner.setAnswers(goodAnswers);
taskRunner.registerMock('azure-pipelines-task-lib/toolrunner', MockToolRunner);
taskRunner.registerMock('os', { platform: () => 'linux' });
taskRunner.run();
