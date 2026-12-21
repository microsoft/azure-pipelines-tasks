import * as taskLib from 'azure-pipelines-task-lib/task';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { NOTATION } from './constants';
import { getConfigHome } from './fs';

export function createSigningRoot(tempDirectory: string): string {
    return fs.mkdtempSync(path.resolve(tempDirectory, '.notation-sign-'));
}

export function getPinnedNotationEnv(root: string, legacy: boolean, platform = os.platform()): { [key: string]: string } {
    const overrides: { [key: string]: string } = {
        NOTATION_LIBEXEC: path.join(root, NOTATION),
    };
    if (legacy) {
        // Notation 1.0.x looks up plugins under Go's os.UserConfigDir().
        if (platform === 'darwin') {
            overrides.HOME = root;
            overrides.NOTATION_LIBEXEC = path.join(root, 'Library', 'Application Support', NOTATION);
            // Keep Docker login available when redirecting the macOS home directory.
            overrides.DOCKER_CONFIG = process.env.DOCKER_CONFIG || path.join(os.homedir(), '.docker');
        } else if (platform === 'win32') {
            overrides.APPDATA = root;
        } else {
            overrides.XDG_CONFIG_HOME = root;
        }
        overrides.NOTATION_CONFIG = overrides.NOTATION_LIBEXEC;
        overrides.NOTATION_CACHE = path.join(root, 'cache');
    }

    const env: { [key: string]: string } = {};
    for (const [key, value] of Object.entries(process.env)) {
        // Environment variable names are case-insensitive on Windows.
        if (value === undefined || Object.prototype.hasOwnProperty.call(overrides, key.toUpperCase())) {
            continue;
        }
        env[key] = value;
    }
    return { ...env, ...overrides };
}

export function copyLegacyRegistryConfig(configDir: string): void {
    // 1.0.x ignores NOTATION_CONFIG, including during `notation login`.
    const source = path.join(getConfigHome(), NOTATION, 'config.json');
    const stat = fs.statSync(source, { throwIfNoEntry: false });
    if (!stat) {
        return;
    }
    if (!stat.isFile()) {
        throw new Error(taskLib.loc('InvalidNotationConfigFile'));
    }

    fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(configDir, 'config.json'), fs.readFileSync(source), { flag: 'wx', mode: 0o600 });
}
