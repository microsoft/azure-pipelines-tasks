import * as constants from './constants';
import * as tl from 'azure-pipelines-task-lib/task';
import * as path from 'path';
import { FileIdentity, NpmrcBackupManager, NpmrcFileIdentityTaskVariable } from './npmrcBackupManager';
import { emitNpmConfigTelemetry, writeRepositoryOutput } from './npmauthutils';

async function run() {
    emitNpmConfigTelemetry(constants.NpmConfigTelemetryPhase.PostJob);
    tl.setResourcePath(path.join(__dirname, 'task.json'));
    // Temporary-mode steps leave the checkout untouched; the agent deletes Agent.TempDirectory after the job.
    if (tl.getBoolInput(constants.NpmAuthenticateTaskInput.UseTempUserConfig)
        || tl.getTaskVariable(constants.AutoEnabledTempUserConfigTaskVariable) === 'true') {
        return;
    }
    const npmrcPath = tl.getVariable("SAVE_NPMRC_PATH");
    const workingFilePath = tl.getInput(constants.NpmAuthenticateTaskInput.WorkingFile);
    const indexFile = npmrcPath && path.join(npmrcPath, 'index.json');
    if (indexFile && tl.exist(indexFile) && tl.exist(workingFilePath)) {
        const backupManager = NpmrcBackupManager.fromBackupDirectory(npmrcPath);
        const serializedIdentity = tl.getTaskVariable(NpmrcFileIdentityTaskVariable);
        let trustedIdentity: FileIdentity;
        try {
            trustedIdentity = serializedIdentity && JSON.parse(serializedIdentity);
        } catch {
            tl.warning(tl.loc('Warning_NpmrcIdentityUnavailable', workingFilePath));
            return;
        }
        if (!trustedIdentity
            || typeof trustedIdentity.device !== 'string'
            || typeof trustedIdentity.inode !== 'string') {
            tl.warning(tl.loc('Warning_NpmrcIdentityUnavailable', workingFilePath));
            return;
        }
        const restored = backupManager.restoreBackedUpFile(workingFilePath, trustedIdentity);
        if (restored) {
            writeRepositoryOutput(tl.loc("RevertedChangesToNpmrc", workingFilePath));
        }
        const tempDirectoryPath = tl.getVariable("NPM_AUTHENTICATE_TEMP_DIRECTORY");
        if (tl.exist(tempDirectoryPath) && backupManager.isOnlyIndexFileRemaining()) {
            tl.rmRF(tempDirectoryPath);
        }
    }
    else {
        writeRepositoryOutput(tl.loc("NoIndexJsonFile"));
    }
}
run().catch(error => {
    tl.setResult(tl.TaskResult.Failed, error.message);
});
