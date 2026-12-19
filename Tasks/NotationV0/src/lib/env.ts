import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { NOTATION } from './constants';

export function createSigningRoot(tempDirectory: string): string {
    return fs.mkdtempSync(path.resolve(tempDirectory, '.notation-sign-'));
}

export function getPinnedNotationEnv(root: string, platform = os.platform()): { [key: string]: string } {
    // Notation 1.0.x only uses Go's os.UserConfigDir(). Newer releases
    // must resolve the same plugin directory via NOTATION_LIBEXEC.
    const configHome = platform === 'darwin' ? path.join(root, 'Library', 'Application Support') : root;
    const configDir = path.join(configHome, NOTATION);
    const overrides: { [key: string]: string } = {
        NOTATION_LIBEXEC: configDir,
        NOTATION_CONFIG: configDir,
        NOTATION_CACHE: path.join(root, 'cache'),
    };
    if (platform === 'darwin') {
        overrides.HOME = root;
        // Keep Docker login available when redirecting the macOS home directory.
        overrides.DOCKER_CONFIG = process.env.DOCKER_CONFIG || path.join(os.homedir(), '.docker');
    } else if (platform === 'win32') {
        overrides.APPDATA = root;
    } else {
        overrides.XDG_CONFIG_HOME = root;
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
