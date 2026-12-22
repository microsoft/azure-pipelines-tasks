import * as constants from './constants';
import * as tl from 'azure-pipelines-task-lib/task';
import * as path from 'path';
import { isFileIdentity, NpmrcBackupManager, NpmrcFileIdentityTaskVariable } from './npmrcBackupManager';
import { emitNpmConfigTelemetry, writeRepositoryOutput } from './npmauthutils';

async function run(): Promise<void> {
    emitNpmConfigTelemetry(constants.NpmConfigTelemetryPhase.PostJob);
    tl.setResourcePath(path.join(__dirname, 'task.json'));
    // Temporary-mode steps leave the checkout untouched; the agent deletes Agent.TempDirectory after the job.
    if (tl.getBoolInput(constants.NpmAuthenticateTaskInput.UseTempUserConfig)
        || tl.getTaskVariable(constants.AutoEnabledTempUserConfigTaskVariable) === 'true') {
        return;
    }
    const backupDirectory = tl.getVariable('SAVE_NPMRC_PATH');
    const workingFilePath = tl.getInput(constants.NpmAuthenticateTaskInput.WorkingFile);
    const indexFile = backupDirectory && path.join(backupDirectory, 'index.json');
    if (indexFile && tl.exist(indexFile) && tl.exist(workingFilePath)) {
        const backupManager = NpmrcBackupManager.fromBackupDirectory(backupDirectory);
        const serializedIdentity = tl.getTaskVariable(NpmrcFileIdentityTaskVariable);
        let parsedIdentity: unknown;
        try {
            parsedIdentity = serializedIdentity ? JSON.parse(serializedIdentity) : undefined;
        } catch {
            tl.warning(tl.loc('Warning_NpmrcIdentityUnavailable', workingFilePath));
            return;
        }
        if (!isFileIdentity(parsedIdentity)) {
            tl.warning(tl.loc('Warning_NpmrcIdentityUnavailable', workingFilePath));
            return;
        }
        const restored = backupManager.restoreBackedUpFile(workingFilePath, parsedIdentity);
        if (restored) {
            writeRepositoryOutput(tl.loc('RevertedChangesToNpmrc', workingFilePath));
        }
        const tempDirectoryPath = tl.getVariable('NPM_AUTHENTICATE_TEMP_DIRECTORY');
        if (tl.exist(tempDirectoryPath) && backupManager.isOnlyIndexFileRemaining()) {
            tl.rmRF(tempDirectoryPath);
        }
    }
    else {
        writeRepositoryOutput(tl.loc("NoIndexJsonFile"));
    }
}
run().catch(error => {
    tl.setResult(tl.TaskResult.Failed, error instanceof Error ? error.message : String(error));
});
