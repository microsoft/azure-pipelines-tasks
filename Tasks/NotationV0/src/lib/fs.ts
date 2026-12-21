import * as taskLib from 'azure-pipelines-task-lib/task';
import * as os from 'os';
import * as path from 'path';
import { NOTATION } from './constants';

export function getConfigHome(): string {
    const platform = os.platform();
    switch (platform) {
        case 'win32':
            if (!process.env.APPDATA) {
                throw new Error(taskLib.loc('APPDATANotSet'));
            }
            return process.env.APPDATA;
        case 'darwin':
            return path.join(os.homedir(), 'Library', 'Application Support');
        case 'linux':
            return process.env.XDG_CONFIG_HOME ? process.env.XDG_CONFIG_HOME : path.join(os.homedir(), '.config');
        default:
            throw new Error(`Unknown platform: ${platform}`);
    }
}

// getNotationConfigDir returns the config directory used by the Notation CLI, which honors
// NOTATION_CONFIG before falling back to the default user config directory.
export function getNotationConfigDir(): string {
    return process.env.NOTATION_CONFIG || path.join(getConfigHome(), NOTATION);
}
