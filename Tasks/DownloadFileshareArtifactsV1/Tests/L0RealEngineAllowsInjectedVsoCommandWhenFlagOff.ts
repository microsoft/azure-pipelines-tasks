import tmrm = require('azure-pipelines-task-lib/mock-run');
import fs = require('fs');
import os = require('os');
import path = require('path');

// Companion to L0RealEngineBlocksInjectedVsoCommand: same real engine + real filesystem path,
// but with EnableVsoCommandBlockingRMTasks off (and EnableVsoCommandBlockingExtensions off).
// This proves the flag actually changes the real engine's effective output handling, not just
// the option value: the injected marker must pass through unneutralized.
process.env['DISTRIBUTEDTASK_TASKS_ENABLEARTIFACTENGINEEXTERNALOUTPUT'] = 'true';
delete process.env['DISTRIBUTEDTASK_TASKS_ENABLEVSOCOMMANDBLOCKINGRMTASKS'];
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
