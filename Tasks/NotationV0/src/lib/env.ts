import * as fs from 'fs';
import * as path from 'path';

export const NOTATION_LIBEXEC = 'NOTATION_LIBEXEC';

// Creates a new, uniquely named directory owned by the task to hold Notation plugins.
export function createLibexecDir(tempDirectory: string): string {
    const libexecDir = fs.mkdtempSync(path.join(tempDirectory, '.notation-libexec-'));
    if (process.platform !== 'win32') {
        fs.chmodSync(libexecDir, 0o700);
    }
    return libexecDir;
}

export function removeLibexecDir(libexecDir: string): void {
    try {
        fs.rmSync(libexecDir, { recursive: true, force: true });
    } catch {
        // A cleanup failure must not hide the signing result.
    }
}

// Returns the environment for Notation processes with the plugin directory pinned to libexecDir.
// Notation resolves plugins from NOTATION_LIBEXEC, falling back to the config directory
// (NOTATION_CONFIG, XDG_CONFIG_HOME, HOME or APPDATA), all of which can be set through pipeline
// variables. Pinning NOTATION_LIBEXEC ensures only the plugin installed by the task is executed.
export function getPinnedNotationEnv(libexecDir: string): { [key: string]: string } {
    const env: { [key: string]: string } = {};
    for (const [key, value] of Object.entries(process.env)) {
        // Environment variable names are case-insensitive on Windows.
        if (value === undefined || key.toUpperCase() === NOTATION_LIBEXEC) {
            continue;
        }
        env[key] = value;
    }
    env[NOTATION_LIBEXEC] = libexecDir;
    return env;
}
