import * as tmrm from 'azure-pipelines-task-lib/mock-run';
import * as ma from 'azure-pipelines-task-lib/mock-answer';
import * as path from 'path';
import { TestEnvVars } from './TestConstants';

delete process.env['SYSTEM_DEBUG'];

const taskPath = path.join(__dirname, '..', 'npmauthcleanup.js');
const tr: tmrm.TaskMockRunner = new tmrm.TaskMockRunner(taskPath);

const npmrcPath = process.env[TestEnvVars.cleanupNpmrcPath] || '';
if (npmrcPath) {
    tr.setInput('workingFile', npmrcPath);
}
if (process.env[TestEnvVars.useTempUserConfig] !== undefined) {
    tr.setInput('useTempUserConfig', process.env[TestEnvVars.useTempUserConfig]);
}
if (process.env[TestEnvVars.tempUserConfigTestRoot]) {
    process.env['AGENT_TEMPDIRECTORY'] = process.env[TestEnvVars.tempUserConfigTestRoot];
}

const saveNpmrcPath = process.env[TestEnvVars.cleanupSaveNpmrcPath] || '';
if (saveNpmrcPath) {
    process.env['SAVE_NPMRC_PATH'] = saveNpmrcPath;
}
const tempDirectory = process.env[TestEnvVars.cleanupTempDirectory] || '';
if (tempDirectory) {
    process.env['NPM_AUTHENTICATE_TEMP_DIRECTORY'] = tempDirectory;
}

const indexFilePath = saveNpmrcPath ? path.join(saveNpmrcPath, 'index.json') : '';
const indexShouldExist = process.env[TestEnvVars.cleanupIndexShouldExist] !== 'false';
const npmrcShouldExist = process.env[TestEnvVars.cleanupNpmrcShouldExist] !== 'false';
const tempDirExists   = process.env[TestEnvVars.cleanupTempDirExists] === 'true';

const existAnswers: { [key: string]: boolean } = {};
if (indexFilePath) { existAnswers[indexFilePath] = indexShouldExist; }
if (npmrcPath)     { existAnswers[npmrcPath]     = npmrcShouldExist; }
if (tempDirectory) { existAnswers[tempDirectory] = tempDirExists;    }

const answers: ma.TaskLibAnswers = {
    which: {},
    checkPath: {},
    exist: existAnswers,
    stats: {}
};
tr.setAnswers(answers);
tr.registerMockExport('rmRF', (directory: string) => console.log(`rmRF ${directory}`));

if (require.main === module) {
    tr.run();
}
