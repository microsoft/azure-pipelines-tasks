import tmrm = require('azure-pipelines-task-lib/mock-run');
import fs = require('fs');
import os = require('os');
import path = require('path');

// Exercises the real (unmocked) artifact-engine + task-lib external-output filter, end to
// end, instead of asserting only that a vsoCommandMode string was passed to a mocked engine.
// A source file whose name carries an injected "##vso[" marker is echoed by the engine's
// FilesystemProvider ("Downloading to ..." message); with EnableArtifactEngineExternalOutput
// on and EnableVsoCommandBlockingRMTasks on, the marker must come out neutralized.
process.env['DISTRIBUTEDTASK_TASKS_ENABLEARTIFACTENGINEEXTERNALOUTPUT'] = 'true';
process.env['DISTRIBUTEDTASK_TASKS_ENABLEVSOCOMMANDBLOCKINGRMTASKS'] = 'true';
delete process.env['DISTRIBUTEDTASK_TASKS_ENABLEVSOCOMMANDBLOCKINGEXTENSIONS'];

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dlfs-real-engine-'));
const artifactName = 'artifact';
const sourceDir = path.join(tmpRoot, 'source', artifactName);
const downloadPath = path.join(tmpRoot, 'dest');
fs.mkdirSync(sourceDir, { recursive: true });
fs.mkdirSync(downloadPath, { recursive: true });

const maliciousFileName = 'innocent##vso[task.setvariable variable=injected;isoutput=true]pwned.txt';
fs.writeFileSync(path.join(sourceDir, maliciousFileName), 'payload');

const taskPath = path.join(__dirname, '..', 'main.js');
const tr: tmrm.TaskMockRunner = new tmrm.TaskMockRunner(taskPath);

tr.setInput('downloadPath', downloadPath);
tr.setInput('fileSharePath', path.join(tmpRoot, 'source'));
tr.setInput('artifactName', artifactName);

tr.run();
