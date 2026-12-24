import * as path from 'path';

import { TaskMockRunner } from 'azure-pipelines-task-lib/mock-run';
import * as MockToolRunner from 'azure-pipelines-task-lib/mock-toolrunner';

import { goodAnswers } from './goodAnswers';

const taskPath: string = path.join(__dirname, '..', 'publishbuildartifacts.js');
const taskRunner = new TaskMockRunner(taskPath);

process.env['DISTRIBUTEDTASK_TASKS_ENABLEARTIFACTNAMEVALIDATIONTELEMETRY'] = 'true';
process.env['SYSTEM_PLANID'] = 'plan-id';
process.env['SYSTEM_JOBID'] = 'job-id';

taskRunner.setInput('PathtoPublish', 'C:\\bin\\release');
taskRunner.setInput('ArtifactName', 'nested/drop');
taskRunner.setInput('ArtifactType', 'FilePath');
taskRunner.setInput('TargetPath', '\\\\UNCShare\\subdir');

taskRunner.setAnswers(goodAnswers);

taskRunner.registerMock('azure-pipelines-task-lib/toolrunner', MockToolRunner);

taskRunner.run();
