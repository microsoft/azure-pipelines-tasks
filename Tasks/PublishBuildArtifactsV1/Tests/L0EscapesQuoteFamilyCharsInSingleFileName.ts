import * as path from 'path';

import { TaskMockRunner } from 'azure-pipelines-task-lib/mock-run';
import * as MockToolRunner from 'azure-pipelines-task-lib/mock-toolrunner';

import { goodAnswers, quoteFamilyPathToPublish } from './goodAnswers';

const taskPath: string = path.join(__dirname, '..', 'publishbuildartifacts.js');
const taskRunner = new TaskMockRunner(taskPath);

// quoteFamilyPathToPublish's filename contains every PowerShell
// single-quote-family character plus a literal double quote -- all legal
// on NTFS. Regression test for the single-file (-File) publish path: each
// single-quote-family character must be escaped by doubling itself, not
// stripped or normalized, so robocopy receives the exact filename that
// exists on disk.

taskRunner.setInput('PathtoPublish', quoteFamilyPathToPublish);
taskRunner.setInput('ArtifactName', 'drop');
taskRunner.setInput('ArtifactType', 'FilePath');
taskRunner.setInput('TargetPath', '\\\\UNCShare\\subdir');

taskRunner.setAnswers(goodAnswers);

taskRunner.registerMock('azure-pipelines-task-lib/toolrunner', MockToolRunner);

taskRunner.run();
