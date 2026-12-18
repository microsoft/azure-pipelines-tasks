import * as path from 'path';

import { TaskMockRunner } from 'azure-pipelines-task-lib/mock-run';
import * as MockToolRunner from 'azure-pipelines-task-lib/mock-toolrunner';

import { goodAnswers, quoteFamilyArtifactName } from './goodAnswers';

const taskPath: string = path.join(__dirname, '..', 'publishbuildartifacts.js');
const taskRunner = new TaskMockRunner(taskPath);

// quoteFamilyArtifactName contains every PowerShell single-quote-family
// character ('\u2018', '\u2019', '\u201A', '\u201B', plus ASCII ') and an
// ASCII and curly double quote -- all legal Windows path characters. The
// single-quote-family characters must each be escaped by doubling
// themselves in place; the double-quote variants must pass through
// completely unchanged (no stripping/normalization, which would corrupt a
// real filename). See goodAnswers.ts for the expected escaped robocopy
// command this is matched against.
taskRunner.setInput('PathtoPublish', 'C:\\bin\\release');
taskRunner.setInput('ArtifactName', quoteFamilyArtifactName);
taskRunner.setInput('ArtifactType', 'FilePath');
taskRunner.setInput('TargetPath', '\\\\UNCShare\\subdir');

taskRunner.setAnswers(goodAnswers);

taskRunner.registerMock('azure-pipelines-task-lib/toolrunner', MockToolRunner);

taskRunner.run();
